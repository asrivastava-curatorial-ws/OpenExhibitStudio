//! NDI, when the NDI runtime is installed on this computer (it is not part of OpenExhibit: NDI is
//! proprietary). The runtime is loaded at run time, as OBS's DistroAV does; nothing happens when
//! it is missing. Install "NDI Tools" or the "NDI Runtime" from ndi.video.

use super::{Backend, Frame, Receiver, Sender};
use anyhow::{anyhow, bail, Result};
use axum::body::Bytes;
use parking_lot::Mutex;
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

#[repr(C)]
#[derive(Clone, Copy)]
struct Source {
    name: *const c_char,
    url: *const c_char,
}

#[repr(C)]
struct SendCreate {
    name: *const c_char,
    groups: *const c_char,
    clock_video: bool,
    clock_audio: bool,
}

#[repr(C)]
struct FindCreate {
    show_local_sources: bool,
    groups: *const c_char,
    extra_ips: *const c_char,
}

#[repr(C)]
struct RecvCreateV3 {
    source: Source,
    color_format: i32,
    bandwidth: i32,
    allow_video_fields: bool,
    name: *const c_char,
}

#[repr(C)]
struct VideoFrameV2 {
    xres: i32,
    yres: i32,
    fourcc: u32,
    frame_rate_n: i32,
    frame_rate_d: i32,
    aspect: f32,
    frame_format: i32,
    timecode: i64,
    data: *mut u8,
    stride: i32,
    metadata: *const c_char,
    timestamp: i64,
}

const fn fourcc(a: u8, b: u8, c: u8, d: u8) -> u32 {
    a as u32 | (b as u32) << 8 | (c as u32) << 16 | (d as u32) << 24
}
const FOURCC_RGBA: u32 = fourcc(b'R', b'G', b'B', b'A');
const FOURCC_RGBX: u32 = fourcc(b'R', b'G', b'B', b'X');
const FOURCC_BGRA: u32 = fourcc(b'B', b'G', b'R', b'A');
const FOURCC_BGRX: u32 = fourcc(b'B', b'G', b'R', b'X');
const FORMAT_PROGRESSIVE: i32 = 1;
const COLOR_RGBX_RGBA: i32 = 2;
const BANDWIDTH_HIGHEST: i32 = 100;
const FRAME_VIDEO: i32 = 1;
const FRAME_ERROR: i32 = 4;
const TIMECODE_SYNTHESIZE: i64 = i64::MAX;

type Ptr = *mut c_void;

struct Lib {
    _lib: libloading::Library,
    send_create: unsafe extern "C" fn(*const SendCreate) -> Ptr,
    send_destroy: unsafe extern "C" fn(Ptr),
    send_video: unsafe extern "C" fn(Ptr, *const VideoFrameV2),
    find_create: unsafe extern "C" fn(*const FindCreate) -> Ptr,
    find_sources: unsafe extern "C" fn(Ptr, *mut u32) -> *const Source,
    recv_create: unsafe extern "C" fn(*const RecvCreateV3) -> Ptr,
    recv_destroy: unsafe extern "C" fn(Ptr),
    recv_capture: unsafe extern "C" fn(Ptr, *mut VideoFrameV2, *mut c_void, *mut c_void, u32) -> i32,
    recv_free_video: unsafe extern "C" fn(Ptr, *const VideoFrameV2),
}

// The runtime is thread safe for these calls.
unsafe impl Send for Lib {}
unsafe impl Sync for Lib {}

fn candidates() -> Vec<String> {
    let mut v = vec![];
    for var in ["NDI_RUNTIME_DIR_V6", "NDI_RUNTIME_DIR_V5"] {
        if let Ok(dir) = std::env::var(var) {
            #[cfg(target_os = "windows")]
            v.push(format!("{dir}\\Processing.NDI.Lib.x64.dll"));
            #[cfg(target_os = "macos")]
            v.push(format!("{dir}/libndi.dylib"));
            #[cfg(target_os = "linux")]
            {
                v.push(format!("{dir}/libndi.so.6"));
                v.push(format!("{dir}/libndi.so.5"));
            }
        }
    }
    #[cfg(target_os = "windows")]
    v.push("Processing.NDI.Lib.x64.dll".into());
    #[cfg(target_os = "macos")]
    v.extend(["/Library/NDI SDK for Apple/lib/macOS/libndi.dylib".into(), "/usr/local/lib/libndi.dylib".into(), "libndi.dylib".into()]);
    #[cfg(target_os = "linux")]
    v.extend(["libndi.so.6".into(), "libndi.so.5".into(), "/usr/lib/libndi.so.6".into(), "/usr/local/lib/libndi.so.6".into(), "/usr/lib/x86_64-linux-gnu/libndi.so.6".into()]);
    v
}

fn load() -> Result<Lib, String> {
    let mut last = String::from("not found");
    for path in candidates() {
        let lib = match unsafe { libloading::Library::new(&path) } {
            Ok(l) => l,
            Err(e) => {
                last = e.to_string();
                continue;
            }
        };
        let get = |name: &[u8]| -> Result<*const c_void, String> {
            unsafe { lib.get::<*const c_void>(name).map(|s| *s).map_err(|e| e.to_string()) }
        };
        let init: unsafe extern "C" fn() -> bool = unsafe { std::mem::transmute(get(b"NDIlib_initialize\0")?) };
        if !unsafe { init() } {
            return Err("the NDI runtime does not support this processor".into());
        }
        unsafe {
            return Ok(Lib {
                send_create: std::mem::transmute(get(b"NDIlib_send_create\0")?),
                send_destroy: std::mem::transmute(get(b"NDIlib_send_destroy\0")?),
                send_video: std::mem::transmute(get(b"NDIlib_send_send_video_v2\0")?),
                find_create: std::mem::transmute(get(b"NDIlib_find_create_v2\0")?),
                find_sources: std::mem::transmute(get(b"NDIlib_find_get_current_sources\0")?),
                recv_create: std::mem::transmute(get(b"NDIlib_recv_create_v3\0")?),
                recv_destroy: std::mem::transmute(get(b"NDIlib_recv_destroy\0")?),
                recv_capture: std::mem::transmute(get(b"NDIlib_recv_capture_v2\0")?),
                recv_free_video: std::mem::transmute(get(b"NDIlib_recv_free_video_v2\0")?),
                _lib: lib,
            });
        }
    }
    Err(format!("the NDI runtime is not installed ({last})"))
}

fn lib() -> Result<&'static Lib, String> {
    static L: OnceLock<Result<Lib, String>> = OnceLock::new();
    L.get_or_init(load).as_ref().map_err(|e| e.clone())
}

#[derive(Default)]
pub struct Ndi {
    finder: Mutex<Option<usize>>,
}

impl Backend for Ndi {
    fn id(&self) -> &'static str {
        "ndi"
    }
    fn label(&self) -> &'static str {
        "NDI"
    }
    fn problem(&self) -> String {
        match lib() {
            Ok(_) => String::new(),
            Err(e) => format!("{e}. Install the NDI Runtime (NDI Tools) to use NDI."),
        }
    }
    fn sources(&self) -> Vec<String> {
        let Ok(l) = lib() else { return vec![] };
        let mut f = self.finder.lock();
        if f.is_none() {
            let fc = FindCreate { show_local_sources: true, groups: std::ptr::null(), extra_ips: std::ptr::null() };
            let p = unsafe { (l.find_create)(&fc) };
            if p.is_null() {
                return vec![];
            }
            *f = Some(p as usize);
        }
        let finder = f.unwrap() as Ptr;
        let mut n = 0u32;
        let list = unsafe { (l.find_sources)(finder, &mut n) };
        if list.is_null() {
            return vec![];
        }
        let mut out = vec![];
        for i in 0..n as usize {
            let s = unsafe { *list.add(i) };
            if !s.name.is_null() {
                out.push(unsafe { CStr::from_ptr(s.name) }.to_string_lossy().to_string());
            }
        }
        out
    }
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>> {
        let l = lib().map_err(|e| anyhow!(e))?;
        let cname = CString::new(name.replace('\0', ""))?;
        let sc = SendCreate { name: cname.as_ptr(), groups: std::ptr::null(), clock_video: false, clock_audio: false };
        let p = unsafe { (l.send_create)(&sc) };
        if p.is_null() {
            bail!("NDI could not create the sender {name}");
        }
        Ok(Box::new(NdiSender { l, p: p as usize, _name: cname }))
    }
    fn receiver(&self, source: &str) -> Result<Box<dyn Receiver>> {
        let l = lib().map_err(|e| anyhow!(e))?;
        let cname = CString::new(source.replace('\0', ""))?;
        let me = CString::new("OpenExhibit")?;
        let rc = RecvCreateV3 {
            source: Source { name: cname.as_ptr(), url: std::ptr::null() },
            color_format: COLOR_RGBX_RGBA,
            bandwidth: BANDWIDTH_HIGHEST,
            allow_video_fields: false,
            name: me.as_ptr(),
        };
        let p = unsafe { (l.recv_create)(&rc) };
        if p.is_null() {
            bail!("NDI could not connect to {source}");
        }
        Ok(Box::new(NdiReceiver { l, p: p as usize, _names: Arc::new((cname, me)) }))
    }
}

struct NdiSender {
    l: &'static Lib,
    p: usize,
    _name: CString,
}

impl Sender for NdiSender {
    fn send(&mut self, f: &Frame) -> Result<()> {
        let v = VideoFrameV2 {
            xres: f.w as i32,
            yres: f.h as i32,
            fourcc: FOURCC_RGBA,
            frame_rate_n: 60000,
            frame_rate_d: 1000,
            aspect: f.w as f32 / f.h.max(1) as f32,
            frame_format: FORMAT_PROGRESSIVE,
            timecode: TIMECODE_SYNTHESIZE,
            data: f.rgba.as_ptr() as *mut u8,
            stride: (f.w * 4) as i32,
            metadata: std::ptr::null(),
            timestamp: 0,
        };
        // Synchronous: the runtime has copied the picture when this returns.
        unsafe { (self.l.send_video)(self.p as Ptr, &v) };
        Ok(())
    }
}

impl Drop for NdiSender {
    fn drop(&mut self) {
        unsafe { (self.l.send_destroy)(self.p as Ptr) };
    }
}

struct NdiReceiver {
    l: &'static Lib,
    p: usize,
    _names: Arc<(CString, CString)>,
}

impl Receiver for NdiReceiver {
    fn next(&mut self, timeout: Duration) -> Result<Option<Frame>> {
        let mut v: VideoFrameV2 = unsafe { std::mem::zeroed() };
        let kind = unsafe { (self.l.recv_capture)(self.p as Ptr, &mut v, std::ptr::null_mut(), std::ptr::null_mut(), timeout.as_millis() as u32) };
        if kind == FRAME_ERROR {
            bail!("NDI connection lost");
        }
        if kind != FRAME_VIDEO || v.data.is_null() || v.xres <= 0 || v.yres <= 0 {
            return Ok(None);
        }
        let (w, h, stride) = (v.xres as u32, v.yres as u32, v.stride.max(v.xres * 4) as usize);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        let bgr = v.fourcc == FOURCC_BGRA || v.fourcc == FOURCC_BGRX;
        let opaque = v.fourcc == FOURCC_RGBX || v.fourcc == FOURCC_BGRX;
        for row in 0..h as usize {
            let line = unsafe { std::slice::from_raw_parts(v.data.add(row * stride), (w * 4) as usize) };
            for p in line.chunks_exact(4) {
                let (r, b) = if bgr { (p[2], p[0]) } else { (p[0], p[2]) };
                rgba.extend_from_slice(&[r, p[1], b, if opaque { 255 } else { p[3] }]);
            }
        }
        unsafe { (self.l.recv_free_video)(self.p as Ptr, &v) };
        Ok(Some(Frame { w, h, rgba: Bytes::from(rgba) }))
    }
}

impl Drop for NdiReceiver {
    fn drop(&mut self) {
        unsafe { (self.l.recv_destroy)(self.p as Ptr) };
    }
}
