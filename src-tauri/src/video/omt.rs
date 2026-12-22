//! OMT (Open Media Transport): open, royalty-free video over the local network, an alternative to
//! NDI. This is a port of the protocol of libomtnet (MIT, Open Media Transport Contributors) with
//! its VMX codec compiled in (native/vmx, MIT).
//!
//! A sender listens on a TCP port (6400–6600) and announces itself by DNS-SD as
//! "<HOST> (<name>)._omt._tcp". Receivers connect and send `<OMTSubscribe Video="true" />`.
//! Every frame is a 16-byte header (version 1, frame type, timestamp in 100 ns, metadata length,
//! data length; little endian), then for video a 32-byte header (codec, width, height, frame rate,
//! aspect, flags, colour space), the VMX data and the frame's metadata.

use super::{Backend, Frame, Receiver, Sender};
use anyhow::{anyhow, bail, Result};
use axum::body::Bytes;
use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const SERVICE: &str = "_omt._tcp.local.";
const FRAME_METADATA: u8 = 1;
const FRAME_VIDEO: u8 = 2;
const CODEC_VMX1: i32 = 0x3158_4D56;
const CODEC_BGRA: i32 = 0x4152_4742;
const SUBSCRIBE_VIDEO: &str = r#"<OMTSubscribe Video="true" />"#;
const TALLY_NONE: &str = r#"<OMTTally Preview="false" Program=="false" />"#;
const MAX_DATA: usize = 64 << 20;

// ---------------------------------------------------------------- VMX codec

#[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
mod vmx {
    use std::ffi::c_void;

    #[repr(C)]
    struct Size {
        width: i32,
        height: i32,
    }

    extern "C" {
        fn VMX_Create(dimensions: Size, profile: i32, color_space: i32) -> *mut c_void;
        fn VMX_Destroy(instance: *mut c_void);
        fn VMX_EncodeBGRA(instance: *mut c_void, src: *const u8, stride: i32, interlaced: i32) -> i32;
        fn VMX_SaveTo(instance: *mut c_void, dst: *mut u8, max_len: i32) -> i32;
        fn VMX_LoadFrom(instance: *mut c_void, src: *const u8, len: i32) -> i32;
        fn VMX_DecodeBGRA(instance: *mut c_void, dst: *mut u8, stride: i32) -> i32;
    }

    /// OMT's default quality profile and colour space.
    const PROFILE_OMT_SQ: i32 = 166;
    const BT709: i32 = 709;

    pub struct Codec {
        inst: *mut c_void,
        pub w: u32,
        pub h: u32,
    }

    // The instance is used by one thread at a time.
    unsafe impl Send for Codec {}

    impl Codec {
        pub fn new(w: u32, h: u32) -> anyhow::Result<Codec> {
            let inst = unsafe { VMX_Create(Size { width: w as i32, height: h as i32 }, PROFILE_OMT_SQ, BT709) };
            if inst.is_null() {
                anyhow::bail!("the VMX codec could not start for {w}×{h}");
            }
            Ok(Codec { inst, w, h })
        }

        /// BGRA pixels (rows top first) → VMX data.
        pub fn encode(&mut self, bgra: &[u8], out: &mut Vec<u8>) -> anyhow::Result<()> {
            if bgra.len() < (self.w * self.h * 4) as usize {
                anyhow::bail!("picture too small");
            }
            let hr = unsafe { VMX_EncodeBGRA(self.inst, bgra.as_ptr(), (self.w * 4) as i32, 0) };
            if hr != 0 {
                anyhow::bail!("VMX encoding failed ({hr})");
            }
            out.resize((self.w * self.h * 4) as usize + 65536, 0);
            let n = unsafe { VMX_SaveTo(self.inst, out.as_mut_ptr(), out.len() as i32) };
            if n <= 0 {
                anyhow::bail!("VMX produced no data");
            }
            out.truncate(n as usize);
            Ok(())
        }

        /// VMX data → BGRA pixels.
        pub fn decode(&mut self, data: &[u8], out: &mut Vec<u8>) -> anyhow::Result<()> {
            let hr = unsafe { VMX_LoadFrom(self.inst, data.as_ptr(), data.len() as i32) };
            if hr != 0 {
                anyhow::bail!("VMX data not readable ({hr})");
            }
            out.resize((self.w * self.h * 4) as usize, 0);
            let hr = unsafe { VMX_DecodeBGRA(self.inst, out.as_mut_ptr(), (self.w * 4) as i32) };
            if hr != 0 {
                anyhow::bail!("VMX decoding failed ({hr})");
            }
            Ok(())
        }
    }

    impl Drop for Codec {
        fn drop(&mut self) {
            unsafe { VMX_Destroy(self.inst) };
        }
    }
}

#[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
mod vmx {
    pub struct Codec {
        pub w: u32,
        pub h: u32,
    }
    impl Codec {
        pub fn new(_w: u32, _h: u32) -> anyhow::Result<Codec> {
            anyhow::bail!("OMT needs a 64-bit Intel/AMD or ARM processor")
        }
        pub fn encode(&mut self, _: &[u8], _: &mut Vec<u8>) -> anyhow::Result<()> {
            unreachable!()
        }
        pub fn decode(&mut self, _: &[u8], _: &mut Vec<u8>) -> anyhow::Result<()> {
            unreachable!()
        }
    }
}

/// RGBA ↔ BGRA (the same swap both ways).
fn swap_rb(src: &[u8], dst: &mut Vec<u8>) {
    dst.clear();
    dst.reserve(src.len());
    for p in src.chunks_exact(4) {
        dst.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
    }
}

// ---------------------------------------------------------------- frames on the wire

fn header(kind: u8, timestamp: i64, meta_len: u16, data_len: i32) -> [u8; 16] {
    let mut h = [0u8; 16];
    h[0] = 1;
    h[1] = kind;
    h[2..10].copy_from_slice(&timestamp.to_le_bytes());
    h[10..12].copy_from_slice(&meta_len.to_le_bytes());
    h[12..16].copy_from_slice(&data_len.to_le_bytes());
    h
}

fn metadata_frame(xml: &str) -> Vec<u8> {
    let mut v = header(FRAME_METADATA, 0, 0, xml.len() as i32).to_vec();
    v.extend_from_slice(xml.as_bytes());
    v
}

struct WireFrame {
    kind: u8,
    meta_len: usize,
    data: Vec<u8>,
}

fn read_frame(s: &mut TcpStream) -> Result<WireFrame> {
    let mut h = [0u8; 16];
    s.read_exact(&mut h)?;
    if h[0] != 1 {
        bail!("unknown OMT version {}", h[0]);
    }
    let kind = h[1];
    let meta_len = u16::from_le_bytes([h[10], h[11]]) as usize;
    let len = i32::from_le_bytes([h[12], h[13], h[14], h[15]]);
    if len < 0 || len as usize > MAX_DATA {
        bail!("OMT frame of {len} bytes");
    }
    let mut data = vec![0u8; len as usize];
    s.read_exact(&mut data)?;
    Ok(WireFrame { kind, meta_len, data })
}

fn i32_at(b: &[u8], i: usize) -> i32 {
    i32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

// ---------------------------------------------------------------- discovery

struct Discovery {
    daemon: ServiceDaemon,
    found: Arc<Mutex<HashMap<String, (Vec<IpAddr>, u16)>>>,
    registered: Mutex<HashMap<String, String>>,
}

fn discovery() -> Option<&'static Discovery> {
    static D: OnceLock<Option<Discovery>> = OnceLock::new();
    D.get_or_init(|| {
        let daemon = ServiceDaemon::new().ok()?;
        let found: Arc<Mutex<HashMap<String, (Vec<IpAddr>, u16)>>> = Default::default();
        if let Ok(rx) = daemon.browse(SERVICE) {
            let f = found.clone();
            std::thread::Builder::new()
                .name("omt-discovery".into())
                .spawn(move || {
                    while let Ok(ev) = rx.recv() {
                        match ev {
                            ServiceEvent::ServiceResolved(info) => {
                                let name = unescape(info.get_fullname().trim_end_matches(SERVICE).trim_end_matches('.'));
                                let ips: Vec<IpAddr> = info.get_addresses().iter().copied().collect();
                                f.lock().insert(name, (ips, info.get_port()));
                            }
                            ServiceEvent::ServiceRemoved(_, fullname) => {
                                let name = unescape(fullname.trim_end_matches(SERVICE).trim_end_matches('.'));
                                f.lock().remove(&name);
                            }
                            _ => {}
                        }
                    }
                })
                .ok()?;
        }
        Some(Discovery { daemon, found, registered: Default::default() })
    })
    .as_ref()
}

/// DNS-SD instance names escape dots and backslashes, and may carry \DDD decimal escapes.
fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let digits: String = std::iter::from_fn(|| it.next_if(|d| d.is_ascii_digit())).take(3).collect();
        if digits.len() == 3 {
            if let Ok(n) = digits.parse::<u32>() {
                out.push(char::from_u32(n).unwrap_or('?'));
            }
        } else {
            out.push_str(&digits);
            if digits.is_empty() {
                if let Some(n) = it.next() {
                    out.push(n);
                }
            }
        }
    }
    out
}

fn host_name() -> String {
    let h = gethostname::gethostname().to_string_lossy().to_string();
    let h = h.split('.').next().unwrap_or("").to_string();
    if h.is_empty() { "OPENEXHIBIT".into() } else { h.to_uppercase() }
}

/// The name other programs list: "HOST (name)", at most 63 characters.
pub fn full_name(name: &str) -> String {
    // 63 bytes in all. The source's own name keeps up to 40 bytes; a long computer name
    // (build machines, some Macs) is shortened rather than the source's name lost.
    let mut cut = 0;
    for (i, c) in name.char_indices() {
        if i + c.len_utf8() > 40 {
            break;
        }
        cut = i + c.len_utf8();
    }
    let name = &name[..cut];
    let mut host = host_name();
    let room = 63usize.saturating_sub(name.len() + 3);
    while host.len() > room {
        host.pop();
    }
    format!("{host} ({name})")
}

// ---------------------------------------------------------------- backend

#[derive(Default)]
pub struct Omt;

impl Backend for Omt {
    fn id(&self) -> &'static str {
        "omt"
    }
    fn label(&self) -> &'static str {
        "OMT"
    }
    fn problem(&self) -> String {
        if cfg!(any(target_arch = "x86_64", target_arch = "aarch64")) {
            String::new()
        } else {
            "OMT needs a 64-bit Intel/AMD or ARM processor".into()
        }
    }
    fn sources(&self) -> Vec<String> {
        let Some(d) = discovery() else { return vec![] };
        let mine: Vec<String> = d.registered.lock().keys().cloned().collect();
        let mut v: Vec<String> = d.found.lock().keys().filter(|k| !mine.contains(k)).cloned().collect();
        v.sort();
        v
    }
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>> {
        Ok(Box::new(OmtSender::start(name)?))
    }
    fn receiver(&self, source: &str) -> Result<Box<dyn Receiver>> {
        Ok(Box::new(OmtReceiver::connect(source)?))
    }
}

// ---------------------------------------------------------------- sending

struct Client {
    stream: TcpStream,
    video: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
}

pub struct OmtSender {
    clients: Arc<Mutex<Vec<Client>>>,
    stop: Arc<AtomicBool>,
    codec: Option<vmx::Codec>,
    bgra: Vec<u8>,
    encoded: Vec<u8>,
    start: Instant,
    full: String,
    #[cfg_attr(not(test), allow(dead_code))]
    pub port: u16,
}

/// An IPv6 listener that also takes IPv4 connections. Windows makes IPv6 sockets IPv6-only by
/// default, so receivers connecting over IPv4 (127.0.0.1, most LANs) were refused there.
fn dual_stack(port: u16) -> std::io::Result<TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    s.set_only_v6(false)?;
    #[cfg(not(windows))]
    s.set_reuse_address(true)?;
    s.bind(&SocketAddr::from(([0u16; 8], port)).into())?;
    s.listen(16)?;
    Ok(s.into())
}

impl OmtSender {
    pub fn start(name: &str) -> Result<OmtSender> {
        let mut listener = None;
        for port in 6400..=6600u16 {
            // Dual-stack where possible (other OMT programs listen on IPv6 with IPv4 mapped).
            if let Ok(l) = dual_stack(port).or_else(|_| TcpListener::bind(("0.0.0.0", port))) {
                listener = Some(l);
                break;
            }
        }
        let listener = listener.ok_or_else(|| anyhow!("no free port between 6400 and 6600"))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let clients: Arc<Mutex<Vec<Client>>> = Default::default();
        let stop = Arc::new(AtomicBool::new(false));
        let full = full_name(name);
        {
            let clients = clients.clone();
            let stop = stop.clone();
            std::thread::Builder::new().name(format!("omt-accept {port}")).spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_nodelay(true);
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                            let video = Arc::new(AtomicBool::new(false));
                            let alive = Arc::new(AtomicBool::new(true));
                            if let Ok(mut reader) = stream.try_clone() {
                                let (video, alive) = (video.clone(), alive.clone());
                                std::thread::spawn(move || {
                                    // What the receiver asks for (subscriptions, tally, quality).
                                    while let Ok(f) = read_frame(&mut reader) {
                                        if f.kind == FRAME_METADATA {
                                            let xml = String::from_utf8_lossy(&f.data);
                                            if xml.trim_end_matches('\0') == SUBSCRIBE_VIDEO {
                                                video.store(true, Ordering::Relaxed);
                                            }
                                        }
                                    }
                                    alive.store(false, Ordering::Relaxed);
                                });
                            }
                            let mut s = stream;
                            let info = format!(r#"<OMTInfo ProductName="OpenExhibit Studio" Manufacturer="OpenExhibit" Version="{}" />"#, env!("CARGO_PKG_VERSION"));
                            let _ = s.write_all(&metadata_frame(&info));
                            let _ = s.write_all(&metadata_frame(TALLY_NONE));
                            clients.lock().push(Client { stream: s, video, alive });
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
                        Err(_) => std::thread::sleep(Duration::from_millis(200)),
                    }
                }
            })?;
        }
        if let Some(d) = discovery() {
            let host = format!("{}.local.", host_name().to_lowercase());
            let instance = full.replace('\\', "\\\\").replace('.', "\\.");
            if let Ok(info) = ServiceInfo::new(SERVICE, &instance, &host, "", port, None::<HashMap<String, String>>) {
                let info = info.enable_addr_auto();
                let fullname = info.get_fullname().to_string();
                if d.daemon.register(info).is_ok() {
                    d.registered.lock().insert(full.clone(), fullname);
                }
            }
        }
        Ok(OmtSender { clients, stop, codec: None, bgra: vec![], encoded: vec![], start: Instant::now(), full, port })
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn connections(&self) -> usize {
        self.clients.lock().iter().filter(|c| c.alive.load(Ordering::Relaxed)).count()
    }
}

impl Sender for OmtSender {
    fn send(&mut self, f: &Frame) -> Result<()> {
        // Nothing to encode while no receiver wants video.
        let mut clients = self.clients.lock();
        clients.retain(|c| c.alive.load(Ordering::Relaxed));
        if !clients.iter().any(|c| c.video.load(Ordering::Relaxed)) {
            return Ok(());
        }
        drop(clients);
        // VMX works on 16-line slices: sizes are kept even.
        let (w, h) = (f.w & !1, f.h & !1);
        if w < 16 || h < 16 {
            return Ok(());
        }
        if self.codec.as_ref().map(|c| c.w != w || c.h != h).unwrap_or(true) {
            self.codec = Some(vmx::Codec::new(w, h)?);
        }
        if w == f.w && h == f.h {
            swap_rb(&f.rgba, &mut self.bgra);
        } else {
            let mut cropped = Vec::with_capacity((w * h * 4) as usize);
            for row in 0..h as usize {
                let a = row * f.w as usize * 4;
                cropped.extend_from_slice(&f.rgba[a..a + w as usize * 4]);
            }
            swap_rb(&cropped, &mut self.bgra);
        }
        let codec = self.codec.as_mut().unwrap();
        codec.encode(&self.bgra, &mut self.encoded)?;
        let ts = (self.start.elapsed().as_nanos() / 100) as i64;
        let data_len = 32 + self.encoded.len();
        let mut msg = Vec::with_capacity(16 + data_len);
        msg.extend_from_slice(&header(FRAME_VIDEO, ts, 0, data_len as i32));
        for v in [CODEC_VMX1, w as i32, h as i32, 60000, 1000] {
            msg.extend_from_slice(&v.to_le_bytes());
        }
        msg.extend_from_slice(&(w as f32 / h as f32).to_le_bytes());
        msg.extend_from_slice(&0i32.to_le_bytes());
        msg.extend_from_slice(&709i32.to_le_bytes());
        msg.extend_from_slice(&self.encoded);
        let mut clients = self.clients.lock();
        for c in clients.iter_mut() {
            if c.video.load(Ordering::Relaxed) && c.stream.write_all(&msg).is_err() {
                c.alive.store(false, Ordering::Relaxed);
            }
        }
        Ok(())
    }
}

impl Drop for OmtSender {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for c in self.clients.lock().iter() {
            let _ = c.stream.shutdown(std::net::Shutdown::Both);
        }
        if let Some(d) = discovery() {
            if let Some(fullname) = d.registered.lock().remove(&self.full) {
                let _ = d.daemon.unregister(&fullname);
            }
        }
    }
}

// ---------------------------------------------------------------- receiving

pub struct OmtReceiver {
    rx: mpsc::Receiver<Result<Frame>>,
    stop: Arc<AtomicBool>,
    stream: TcpStream,
}

fn resolve(source: &str) -> Result<Vec<SocketAddr>> {
    if let Some(rest) = source.strip_prefix("omt://") {
        return Ok(rest.to_socket_addrs()?.collect());
    }
    let d = discovery().ok_or_else(|| anyhow!("network discovery is not available"))?;
    // Discovery may still be resolving: wait a little.
    for _ in 0..30 {
        if let Some((ips, port)) = d.found.lock().get(source).cloned() {
            let mut v: Vec<SocketAddr> = ips.iter().map(|ip| SocketAddr::new(*ip, port)).collect();
            // IPv4 first: link-local IPv6 needs scope ids.
            v.sort_by_key(|a| a.is_ipv6());
            return Ok(v);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    bail!("no OMT source called {source} on the network")
}

impl OmtReceiver {
    pub fn connect(source: &str) -> Result<OmtReceiver> {
        let addrs = resolve(source)?;
        let mut stream = None;
        let mut last = anyhow!("no address");
        for a in &addrs {
            match TcpStream::connect_timeout(a, Duration::from_secs(2)) {
                Ok(s) => {
                    stream = Some(s);
                    break;
                }
                Err(e) => last = e.into(),
            }
        }
        let mut stream = stream.ok_or(last)?;
        stream.set_nodelay(true)?;
        stream.write_all(&metadata_frame(SUBSCRIBE_VIDEO))?;
        let (tx, rx) = mpsc::sync_channel::<Result<Frame>>(2);
        let stop = Arc::new(AtomicBool::new(false));
        let mut reader = stream.try_clone()?;
        let s2 = stop.clone();
        std::thread::Builder::new().name(format!("omt-in {source}")).spawn(move || {
            let mut codec: Option<vmx::Codec> = None;
            let mut bgra = vec![];
            while !s2.load(Ordering::Relaxed) {
                let f = match read_frame(&mut reader) {
                    Ok(f) => f,
                    Err(e) => {
                        let _ = tx.send(Err(e));
                        return;
                    }
                };
                if f.kind != FRAME_VIDEO || f.data.len() < 32 {
                    continue;
                }
                let d = &f.data;
                let (codec_id, w, h) = (i32_at(d, 0), i32_at(d, 4).max(0) as u32, i32_at(d, 8).max(0) as u32);
                if w == 0 || h == 0 || w > 8192 || h > 8192 {
                    continue;
                }
                let end = d.len().saturating_sub(f.meta_len).max(32);
                let payload = &d[32..end];
                let res = (|| -> Result<Frame> {
                    match codec_id {
                        CODEC_VMX1 => {
                            if codec.as_ref().map(|c| c.w != w || c.h != h).unwrap_or(true) {
                                codec = Some(vmx::Codec::new(w, h)?);
                            }
                            codec.as_mut().unwrap().decode(payload, &mut bgra)?;
                        }
                        CODEC_BGRA => {
                            if payload.len() < (w * h * 4) as usize {
                                bail!("short BGRA frame");
                            }
                            bgra.clear();
                            bgra.extend_from_slice(&payload[..(w * h * 4) as usize]);
                        }
                        other => bail!("unsupported OMT video format {other:#x}"),
                    }
                    let mut rgba = vec![];
                    swap_rb(&bgra, &mut rgba);
                    // Senders mark alpha with a flag: without it the picture is opaque.
                    if i32_at(d, 24) & 2 == 0 {
                        for p in rgba.chunks_exact_mut(4) {
                            p[3] = 255;
                        }
                    }
                    Ok(Frame { w, h, rgba: Bytes::from(rgba) })
                })();
                // Keep only the newest frame when the reader is slower.
                match tx.try_send(res) {
                    Ok(()) | Err(mpsc::TrySendError::Full(_)) => {}
                    Err(mpsc::TrySendError::Disconnected(_)) => return,
                }
            }
        })?;
        Ok(OmtReceiver { rx, stop, stream })
    }
}

impl Receiver for OmtReceiver {
    fn next(&mut self, timeout: Duration) -> Result<Option<Frame>> {
        match self.rx.recv_timeout(timeout) {
            Ok(Ok(f)) => {
                // Drop frames that queued up meanwhile: the newest is what matters.
                let mut latest = f;
                while let Ok(Ok(n)) = self.rx.try_recv() {
                    latest = n;
                }
                Ok(Some(latest))
            }
            Ok(Err(e)) => Err(e),
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(anyhow!("the sender closed the connection")),
        }
    }
}

impl Drop for OmtReceiver {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(w: u32, h: u32) -> Frame {
        let mut v = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                v.extend_from_slice(&[(x * 255 / w) as u8, (y * 255 / h) as u8, 128, 255]);
            }
        }
        Frame { w, h, rgba: Bytes::from(v) }
    }

    #[test]
    fn names_and_escapes() {
        assert_eq!(unescape(r"PC1 (Main\.out)"), "PC1 (Main.out)");
        assert_eq!(unescape(r"PC1\032(x)"), "PC1 (x)");
        assert!(full_name("Main").ends_with(" (Main)"));
        assert!(full_name(&"x".repeat(200)).len() <= 63);
        assert!(full_name("Main output of the lobby").ends_with(" (Main output of the lobby)"));
    }

    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    #[test]
    fn codec_round_trip() {
        let f = picture(320, 192);
        let mut c = vmx::Codec::new(320, 192).unwrap();
        let mut bgra = vec![];
        swap_rb(&f.rgba, &mut bgra);
        let mut enc = vec![];
        c.encode(&bgra, &mut enc).unwrap();
        assert!(enc.len() > 100 && enc.len() < bgra.len(), "{} bytes", enc.len());
        let mut d = vmx::Codec::new(320, 192).unwrap();
        let mut out = vec![];
        d.decode(&enc, &mut out).unwrap();
        // Lossy but close: compare a few pixels.
        for (x, y) in [(10u32, 10u32), (160, 96), (300, 180)] {
            let i = ((y * 320 + x) * 4) as usize;
            for k in 0..3 {
                let diff = (out[i + k] as i32 - bgra[i + k] as i32).abs();
                assert!(diff < 12, "pixel {x},{y} channel {k}: {} vs {}", out[i + k], bgra[i + k]);
            }
        }
    }

    /// A sender and a receiver on this computer, connected by address (no discovery needed).
    #[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
    #[test]
    fn send_and_receive_over_tcp() {
        let mut s = OmtSender::start("Test pattern").unwrap();
        let mut r = OmtReceiver::connect(&format!("omt://127.0.0.1:{}", s.port)).unwrap();
        let f = picture(256, 144);
        let mut got = None;
        for _ in 0..50 {
            s.send(&f).unwrap();
            if let Some(g) = r.next(Duration::from_millis(100)).unwrap() {
                got = Some(g);
                break;
            }
        }
        let g = got.expect("a frame arrived");
        assert_eq!((g.w, g.h), (256, 144));
        let i = ((72 * 256 + 128) * 4) as usize;
        assert!((g.rgba[i] as i32 - 127).abs() < 12 && (g.rgba[i + 1] as i32 - 127).abs() < 12, "{:?}", &g.rgba[i..i + 4]);
        assert_eq!(g.rgba[i + 3], 255);
        assert!(s.connections() >= 1);
    }
}
