//! DMX lighting.
//!
//! Out: the page that renders the exhibit (src/engine/live/dmx.ts) works out every light's channels
//! from its picture and sends the universes here over `/ws/dmx/push`; they go out over Art-Net or
//! sACN (E1.31). The last frame is sent again every second, so receivers keep it while the page
//! reloads; an output that is switched off gets one dark frame.
//!
//! In: Art-Net or sACN from a lighting desk becomes control inputs `dmx:<universe>:<channel>`
//! (0–1), mapped like MIDI and OSC. Exhibit settings: `dmxInput` ("artnet", "sacn" or off) and
//! `dmxInputUniverses` (sACN universes to join, "1" or "1-4,7"; Art-Net takes them all unless set).

use crate::core::CoreRef;
use crate::hardware::protocols;
use crate::util;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const ARTNET_PORT: u16 = 6454;
pub const SACN_PORT: u16 = 5568;

pub struct Lighting {
    inner: Mutex<Inner>,
    /// This program's sACN source id (packets with it that come back in are ignored).
    cid: [u8; 16],
}

impl Default for Lighting {
    fn default() -> Self {
        let mut cid = [0u8; 16];
        let r = util::random_secret(16);
        for (i, b) in r.bytes().take(16).enumerate() {
            cid[i] = b;
        }
        Lighting { inner: Mutex::new(Inner::default()), cid }
    }
}

#[derive(Default)]
struct Inner {
    outs: HashMap<String, Out>,
    sock: Option<Arc<UdpSocket>>,
    input: InputState,
    /// Levels set by light cues (show control) and animatronics, per universe: merged highest-takes-precedence into
    /// every output that sends the universe; universes no page sends go out on their own ("cues" output).
    cue: HashMap<u16, [u8; 512]>,
    /// Each source's own levels (cues, motion), merged into `cue`.
    sources: HashMap<String, HashMap<u16, [u8; 512]>>,
}

/// The output light cues use for universes no page sends.
const CUE_OUT: &str = "cues";

struct Out {
    name: String,
    artnet: bool,
    /// Where packets go ("" host: broadcast for Art-Net, the universe's multicast group for sACN).
    host: String,
    target: Option<SocketAddr>,
    priority: u8,
    universes: BTreeMap<u16, [u8; 512]>,
    seq: HashMap<u16, u8>,
    last_frame: Instant,
    last_send: Instant,
    frames: u64,
    /// Frames in the second before `rate_at`.
    rate: (u64, Instant, f64),
    error: String,
}

#[derive(Default)]
struct InputState {
    mode: String,
    port: u16,
    universes: Vec<u16>,
    packets: u64,
    last: Option<Instant>,
    error: String,
    senders: HashSet<String>,
    /// The latest levels of each universe received (for pages that show them).
    levels: HashMap<u16, Vec<u8>>,
}

/// "1-4, 7" → [1, 2, 3, 4, 7] (at most 64 universes).
pub fn parse_universes(spec: &str) -> Vec<u16> {
    let mut out = Vec::new();
    for part in spec.split([',', ' ', ';']).map(str::trim).filter(|p| !p.is_empty()) {
        let (a, b) = match part.split_once('-') {
            Some((a, b)) => (a.trim().parse::<u16>(), b.trim().parse::<u16>()),
            None => (part.parse::<u16>(), part.parse::<u16>()),
        };
        if let (Ok(a), Ok(b)) = (a, b) {
            for u in a.min(b)..=a.max(b) {
                if out.len() >= 64 {
                    return out;
                }
                if !out.contains(&u) {
                    out.push(u);
                }
            }
        }
    }
    out
}

/// "host" or "host:port" → an address (port: Art-Net 6454, sACN 5568).
fn resolve(host: &str, artnet: bool) -> Result<Option<SocketAddr>, String> {
    let host = host.trim();
    if host.is_empty() {
        return Ok(None);
    }
    let port = if artnet { ARTNET_PORT } else { SACN_PORT };
    let with_port = if host.parse::<SocketAddr>().is_ok() || (host.contains(':') && !host.contains("::") && host.rsplit_once(':').map(|(_, p)| p.parse::<u16>().is_ok()).unwrap_or(false)) {
        host.to_string()
    } else {
        format!("{host}:{port}")
    };
    with_port.to_socket_addrs().map_err(|e| format!("{host}: {e}"))?.find(|a| a.is_ipv4()).map(Some).ok_or_else(|| format!("{host}: no IPv4 address"))
}

impl Lighting {
    fn socket(&self) -> Option<Arc<UdpSocket>> {
        let mut i = self.inner.lock();
        if i.sock.is_none() {
            match UdpSocket::bind(("0.0.0.0", 0)) {
                Ok(s) => {
                    let _ = s.set_broadcast(true);
                    let _ = s.set_multicast_ttl_v4(4);
                    let _ = s.set_nonblocking(true);
                    i.sock = Some(Arc::new(s));
                }
                Err(e) => eprintln!("DMX: cannot open a UDP socket: {e}"),
            }
        }
        i.sock.clone()
    }

    /// An output's settings from the page (sent when it starts and when they change).
    fn configure(&self, id: &str, m: &Value) {
        let artnet = util::s(m, "protocol") != "sacn";
        let host = util::s(m, "host").to_string();
        let (target, error) = match resolve(&host, artnet) {
            Ok(t) => (t, String::new()),
            Err(e) => (None, e),
        };
        let priority = util::f(m, "priority", 100.0).clamp(0.0, 200.0) as u8;
        let name = util::s(m, "name").to_string();
        let mut i = self.inner.lock();
        let now = Instant::now();
        let o = i.outs.entry(id.to_string()).or_insert_with(|| Out {
            name: String::new(),
            artnet,
            host: String::new(),
            target: None,
            priority: 100,
            universes: BTreeMap::new(),
            seq: HashMap::new(),
            last_frame: now,
            last_send: now,
            frames: 0,
            rate: (0, now, 0.0),
            error: String::new(),
        });
        if o.artnet != artnet {
            o.universes.clear();
        }
        o.name = name;
        o.artnet = artnet;
        o.host = host;
        o.target = target;
        o.priority = priority;
        o.error = error;
    }

    /// Light cue levels (show control): every universe they touch, 0–255 per channel. `artnet`/`host` say where
    /// universes that no page sends go.
    pub fn cue_levels(&self, levels: HashMap<u16, [u8; 512]>, artnet: bool, host: &str) {
        self.source_levels("cues", levels, artnet, host);
    }

    /// Levels of one source of server-side DMX (light cues, animatronics), merged highest-takes-precedence with the
    /// others; `artnet`/`host` say where universes no page sends go.
    pub fn source_levels(&self, source: &str, levels: HashMap<u16, [u8; 512]>, artnet: bool, host: &str) {
        let sock = self.socket();
        let mut i = self.inner.lock();
        if levels.is_empty() {
            i.sources.remove(source);
        } else {
            i.sources.insert(source.to_string(), levels);
        }
        let mut merged: HashMap<u16, [u8; 512]> = HashMap::new();
        for src in i.sources.values() {
            for (u, d) in src {
                let m = merged.entry(*u).or_insert([0u8; 512]);
                for k in 0..512 {
                    m[k] = m[k].max(d[k]);
                }
            }
        }
        i.cue = merged;
        let now = Instant::now();
        // Universes pages already send get the cue levels merged in; the others go out on the cue output.
        let sent: HashSet<u16> = i.outs.iter().filter(|(id, o)| id.as_str() != CUE_OUT && now.duration_since(o.last_frame) < Duration::from_secs(10)).flat_map(|(_, o)| o.universes.keys().copied()).collect();
        let own: BTreeMap<u16, [u8; 512]> = i.cue.iter().filter(|(u, _)| !sent.contains(u)).map(|(u, d)| (*u, *d)).collect();
        let target = if host.is_empty() { None } else { resolve(host, artnet).ok().flatten() };
        let Inner { outs, cue, .. } = &mut *i;
        if own.is_empty() {
            if let Some(mut o) = outs.remove(CUE_OUT) {
                for d in o.universes.values_mut() {
                    *d = [0u8; 512];
                }
                if let Some(sock) = &sock {
                    send_all(sock, &mut o, &self.cid, &HashMap::new());
                }
            }
        } else {
            let o = outs.entry(CUE_OUT.to_string()).or_insert_with(|| Out {
                name: "Light cues".into(),
                artnet,
                host: host.to_string(),
                target,
                priority: 100,
                universes: BTreeMap::new(),
                seq: HashMap::new(),
                last_frame: now,
                last_send: now,
                frames: 0,
                rate: (0, now, 0.0),
                error: String::new(),
            });
            o.artnet = artnet;
            o.host = host.to_string();
            o.target = target;
            o.universes = own;
            o.last_frame = now;
            o.frames += 1;
        }
        if let Some(sock) = sock {
            for o in outs.values_mut() {
                if o.universes.keys().any(|u| cue.contains_key(u)) {
                    send_all(&sock, o, &self.cid, cue);
                }
            }
        }
    }

    /// One frame of an output: its universes.
    fn frame(&self, id: &str, universes: Vec<(u16, [u8; 512])>) {
        let sock = self.socket();
        let mut guard = self.inner.lock();
        let Inner { outs, cue, .. } = &mut *guard;
        let Some(o) = outs.get_mut(id) else { return };
        let now = Instant::now();
        let keep: HashSet<u16> = universes.iter().map(|(u, _)| *u).collect();
        o.universes.retain(|u, _| keep.contains(u));
        for (u, data) in universes {
            o.universes.insert(u, data);
        }
        o.last_frame = now;
        o.frames += 1;
        if now.duration_since(o.rate.1) >= Duration::from_secs(1) {
            o.rate.2 = (o.frames - o.rate.0) as f64 / now.duration_since(o.rate.1).as_secs_f64();
            o.rate = (o.frames, now, o.rate.2);
        }
        if let Some(sock) = sock {
            send_all(&sock, o, &self.cid, cue);
        }
    }

    /// Sends a dark frame and forgets the output.
    fn drop_output(&self, id: &str) {
        let sock = self.socket();
        let mut i = self.inner.lock();
        if let Some(mut o) = i.outs.remove(id) {
            for d in o.universes.values_mut() {
                *d = [0u8; 512];
            }
            if let Some(sock) = sock {
                send_all(&sock, &mut o, &self.cid, &HashMap::new());
            }
        }
    }

    /// Every quarter second: repeats outputs not sent for a second (for 10 s after their last
    /// frame) and forgets outputs silent for a minute.
    fn keep_alive(&self) {
        let sock = self.socket();
        let mut guard = self.inner.lock();
        let now = Instant::now();
        let Inner { outs, cue, .. } = &mut *guard;
        // The cue output lives as long as cues hold levels.
        outs.retain(|id, o| (id == CUE_OUT && !cue.is_empty()) || now.duration_since(o.last_frame) < Duration::from_secs(60));
        let Some(sock) = sock else { return };
        for (id, o) in outs.iter_mut() {
            let live = id == CUE_OUT || now.duration_since(o.last_frame) < Duration::from_secs(10);
            if now.duration_since(o.last_send) >= Duration::from_millis(900) && live {
                send_all(&sock, o, &self.cid, cue);
            }
        }
    }

    /// Universes this program sends with each protocol (true: Art-Net).
    fn sending(&self) -> HashSet<(bool, u16)> {
        let i = self.inner.lock();
        let now = Instant::now();
        i.outs.values().filter(|o| now.duration_since(o.last_frame) < Duration::from_secs(10)).flat_map(|o| o.universes.keys().map(move |u| (o.artnet, *u))).collect()
    }

    pub fn status(&self) -> Value {
        let i = self.inner.lock();
        let now = Instant::now();
        let outs: Vec<Value> = i
            .outs
            .iter()
            .map(|(id, o)| {
                let live = now.duration_since(o.last_frame) < Duration::from_secs(2);
                json!({
                    "id": id, "name": o.name, "protocol": if o.artnet { "artnet" } else { "sacn" },
                    "to": match o.target { Some(t) => t.to_string(), None => if o.artnet { format!("broadcast:{ARTNET_PORT}") } else { format!("multicast:{SACN_PORT}") } },
                    "universes": o.universes.keys().collect::<Vec<_>>(), "live": live,
                    "fps": if live { util::json_num((o.rate.2 * 10.0).round() / 10.0) } else { json!(0) },
                    "frames": o.frames, "error": o.error,
                })
            })
            .collect();
        let inp = &i.input;
        json!({
            "outputs": outs,
            "input": {
                "mode": inp.mode, "port": inp.port, "universes": inp.universes, "packets": inp.packets,
                "live": inp.last.map(|t| now.duration_since(t) < Duration::from_secs(3)).unwrap_or(false),
                "senders": inp.senders.iter().collect::<Vec<_>>(), "error": inp.error,
            }
        })
    }
}

fn send_all(sock: &UdpSocket, o: &mut Out, cid: &[u8; 16], cue: &HashMap<u16, [u8; 512]>) {
    let mut err = String::new();
    for (u, own) in &o.universes {
        // Light cue levels merged in: highest takes precedence.
        let merged;
        let data = match cue.get(u) {
            Some(c) => {
                let mut m = *own;
                for (a, b) in m.iter_mut().zip(c.iter()) {
                    *a = (*a).max(*b);
                }
                merged = m;
                &merged
            }
            None => own,
        };
        let seq = o.seq.entry(*u).or_insert(0);
        *seq = if o.artnet { seq.wrapping_add(1).max(1) } else { seq.wrapping_add(1) };
        let (packet, to) = if o.artnet {
            (protocols::artnet_dmx(*u, *seq, data), o.target.unwrap_or_else(|| SocketAddr::from((Ipv4Addr::BROADCAST, ARTNET_PORT))))
        } else {
            (protocols::sacn_packet_priority(*u, *seq, cid, &format!("OpenExhibit {}", o.name), o.priority, data), o.target.unwrap_or_else(|| SocketAddr::from((protocols::sacn_multicast(*u), SACN_PORT))))
        };
        if let Err(e) = sock.send_to(&packet, to) {
            if e.kind() != std::io::ErrorKind::WouldBlock {
                err = format!("cannot send to {to}: {e}");
            }
        }
    }
    if !err.is_empty() || o.error.starts_with("cannot send") {
        o.error = err;
    }
    o.last_send = Instant::now();
}

// ---------------------------------------------------------------- routes

pub fn routes() -> Router<CoreRef> {
    Router::new().route("/ws/dmx/push", get(ws_push)).route("/api/dmx/status", get(status)).route("/api/dmx/levels", get(levels))
}

/// The latest levels received on a universe (`?universe=1`): 512 numbers 0–255, or none yet.
async fn levels(State(core): State<CoreRef>, axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>) -> Json<Value> {
    let u: u16 = q.get("universe").and_then(|x| x.parse().ok()).unwrap_or(0);
    let i = core.lighting.inner.lock();
    let mut lv = i.input.levels.get(&u).cloned().unwrap_or_default();
    lv.resize(if lv.is_empty() { 0 } else { 512 }, 0);
    Json(json!({ "universe": u, "levels": lv, "mode": i.input.mode }))
}

async fn status(State(core): State<CoreRef>) -> Json<Value> {
    Json(core.lighting.status())
}

async fn ws_push(State(core): State<CoreRef>, ws: WebSocketUpgrade) -> Response {
    ws.max_message_size(16 << 20).on_upgrade(move |socket| push(core, socket))
}

/// Text: `{t:"out", id, name, protocol, host, priority}` and `{t:"drop", id}`. Binary: a frame,
/// "OXDM", the id (length byte, UTF-8), the number of universes (u16), then each universe: its
/// number (u16) and 512 channels.
async fn push(core: CoreRef, mut socket: WebSocket) {
    while let Some(Ok(msg)) = socket.recv().await {
        match msg {
            Message::Text(t) => {
                let Ok(m) = serde_json::from_str::<Value>(&t) else { continue };
                let id = util::s(&m, "id").to_string();
                if id.is_empty() {
                    continue;
                }
                match util::s(&m, "t") {
                    "out" => core.lighting.configure(&id, &m),
                    "drop" => core.lighting.drop_output(&id),
                    _ => {}
                }
            }
            Message::Binary(b) => {
                if let Some((id, universes)) = decode_frame(&b) {
                    core.lighting.frame(&id, universes);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
}

pub fn decode_frame(b: &[u8]) -> Option<(String, Vec<(u16, [u8; 512])>)> {
    if b.len() < 7 || &b[0..4] != b"OXDM" {
        return None;
    }
    let n = b[4] as usize;
    let id = std::str::from_utf8(b.get(5..5 + n)?).ok()?.to_string();
    let mut at = 5 + n;
    let count = u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as usize;
    at += 2;
    if count > 4096 || b.len() != at + count * 514 {
        return None;
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let u = u16::from_le_bytes([b[at], b[at + 1]]);
        let mut data = [0u8; 512];
        data.copy_from_slice(&b[at + 2..at + 514]);
        out.push((u, data));
        at += 514;
    }
    Some((id, out))
}

// ---------------------------------------------------------------- services

pub fn start(core: &CoreRef) {
    let c = core.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_millis(250));
        loop {
            t.tick().await;
            c.lighting.keep_alive();
        }
    });
    let c = core.clone();
    tokio::spawn(async move { input_service(c).await });
}

fn input_settings(core: &CoreRef) -> (String, Vec<u16>) {
    let mode = match core.live.setting("dmxInput") {
        Value::String(s) if s == "artnet" || s == "sacn" => s,
        _ => String::new(),
    };
    let spec = match core.live.setting("dmxInputUniverses") {
        Value::String(s) => s,
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };
    let mut universes = parse_universes(&spec);
    if mode == "sacn" && universes.is_empty() {
        universes.push(1);
    }
    (mode, universes)
}

/// A UDP socket on `port` that other programs on this computer can share (Art-Net nodes often
/// broadcast to everyone on the port).
fn shared_socket(port: u16) -> std::io::Result<std::net::UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(all(unix, not(target_os = "solaris"), not(target_os = "illumos")))]
    let _ = s.set_reuse_port(true);
    s.set_broadcast(true)?;
    s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)).into())?;
    s.set_nonblocking(true)?;
    Ok(s.into())
}

async fn input_service(core: CoreRef) {
    loop {
        let (mode, universes) = input_settings(&core);
        {
            let mut i = core.lighting.inner.lock();
            i.input.mode = mode.clone();
            i.input.universes = universes.clone();
            i.input.port = 0;
        }
        if mode.is_empty() {
            // Reading the settings is cheap: notice an exhibit that turns input on quickly.
            tokio::time::sleep(Duration::from_millis(300)).await;
            continue;
        }
        let artnet = mode == "artnet";
        let port = if artnet { ARTNET_PORT } else { SACN_PORT };
        let sock = match shared_socket(port).and_then(tokio::net::UdpSocket::from_std) {
            Ok(s) => s,
            Err(e) => {
                core.lighting.inner.lock().input.error = format!("UDP port {port}: {e}");
                core.note("warn", format!("DMX input cannot use UDP port {port}: {e}"));
                tokio::time::sleep(Duration::from_secs(30)).await;
                continue;
            }
        };
        if !artnet {
            for u in &universes {
                if let Err(e) = sock.join_multicast_v4(protocols::sacn_multicast(*u), Ipv4Addr::UNSPECIFIED) {
                    core.lighting.inner.lock().input.error = format!("cannot join universe {u}: {e}");
                }
            }
        }
        {
            let mut i = core.lighting.inner.lock();
            i.input.port = port;
            i.input.error.clear();
        }
        let mine: HashSet<IpAddr> = if_addrs::get_if_addrs().unwrap_or_default().into_iter().map(|a| a.ip()).chain([IpAddr::V4(Ipv4Addr::LOCALHOST)]).collect();
        let mut last: HashMap<u16, Vec<u8>> = HashMap::new();
        let mut buf = vec![0u8; 2048];
        loop {
            tokio::select! {
                r = sock.recv_from(&mut buf) => {
                    let Ok((n, from)) = r else { break };
                    let p = &buf[..n];
                    let parsed = if artnet { protocols::parse_artnet(p) } else { protocols::parse_sacn(p) };
                    let Some((u, levels)) = parsed else { continue };
                    // Our own frames coming back: same source id (sACN), or a universe we send from here.
                    if !artnet && protocols::sacn_cid(p) == Some(core.lighting.cid) {
                        continue;
                    }
                    if mine.contains(&from.ip()) && core.lighting.sending().contains(&(artnet, u)) {
                        continue;
                    }
                    if artnet && !universes.is_empty() && !universes.contains(&u) {
                        continue;
                    }
                    {
                        let mut i = core.lighting.inner.lock();
                        i.input.packets += 1;
                        i.input.last = Some(Instant::now());
                        if i.input.senders.len() < 16 {
                            i.input.senders.insert(from.ip().to_string());
                        }
                        if i.input.levels.len() < 256 || i.input.levels.contains_key(&u) {
                            i.input.levels.insert(u, levels.to_vec());
                        }
                    }
                    for (id, v) in changes(&mut last, u, &levels) {
                        core.controls.feed(id, v);
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(2)) => {
                    if input_settings(&core) != (mode.clone(), universes.clone()) {
                        break;
                    }
                }
            }
        }
    }
}

/// Control inputs for the channels of a universe that changed since its last packet (the first
/// packet of a universe only records it: a desk sends every channel in every packet).
pub fn changes(last: &mut HashMap<u16, Vec<u8>>, u: u16, levels: &[u8]) -> Vec<(String, f64)> {
    let mut out = Vec::new();
    match last.get_mut(&u) {
        None => {
            last.insert(u, levels.to_vec());
        }
        Some(prev) => {
            for (k, v) in levels.iter().enumerate() {
                if prev.get(k) != Some(v) {
                    out.push((format!("dmx:{u}:{}", k + 1), *v as f64 / 255.0));
                }
            }
            *prev = levels.to_vec();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn universes_and_addresses() {
        assert_eq!(parse_universes("1-3, 7 ,3"), vec![1, 2, 3, 7]);
        assert_eq!(parse_universes(""), Vec::<u16>::new());
        assert_eq!(resolve("", true), Ok(None));
        assert_eq!(resolve("10.0.0.5", true), Ok(Some("10.0.0.5:6454".parse().unwrap())));
        assert_eq!(resolve("10.0.0.5:7000", false), Ok(Some("10.0.0.5:7000".parse().unwrap())));
        assert_eq!(resolve("10.0.0.5", false), Ok(Some("10.0.0.5:5568".parse().unwrap())));
    }

    #[test]
    fn frames_and_changes() {
        let mut b = b"OXDM\x01O\x02\x00".to_vec();
        for u in [1u16, 2] {
            b.extend_from_slice(&u.to_le_bytes());
            b.extend_from_slice(&[u as u8; 512]);
        }
        let (id, us) = decode_frame(&b).unwrap();
        assert_eq!(id, "O");
        assert_eq!(us.len(), 2);
        assert_eq!((us[1].0, us[1].1[511]), (2, 2));
        assert!(decode_frame(&b[..b.len() - 1]).is_none());
        let mut last = HashMap::new();
        assert!(changes(&mut last, 1, &[0, 10, 20]).is_empty());
        assert_eq!(changes(&mut last, 1, &[0, 255, 20]), vec![("dmx:1:2".to_string(), 1.0)]);
    }

    #[test]
    fn sends_artnet_to_a_host() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let port = rx.local_addr().unwrap().port();
        let l = Lighting::default();
        l.configure("O", &json!({ "name": "Test", "protocol": "artnet", "host": format!("127.0.0.1:{port}") }));
        let mut data = [0u8; 512];
        data[0] = 200;
        data[511] = 9;
        l.frame("O", vec![(3, data)]);
        let mut buf = [0u8; 1024];
        let (n, _) = rx.recv_from(&mut buf).unwrap();
        let (u, levels) = protocols::parse_artnet(&buf[..n]).unwrap();
        assert_eq!((u, levels[0], levels[511], levels.len()), (3, 200, 9, 512));
        assert_eq!(l.status()["outputs"][0]["universes"], json!([3]));
        // Switched off: a dark frame.
        l.drop_output("O");
        let (n, _) = rx.recv_from(&mut buf).unwrap();
        let (_, levels) = protocols::parse_artnet(&buf[..n]).unwrap();
        assert!(levels.iter().all(|v| *v == 0));
        assert_eq!(l.status()["outputs"], json!([]));
    }
}
