//! Spout (Windows): shares pictures with other programs on this computer through DirectX 11
//! textures (Resolume, TouchDesigner, OBS with its Spout plug-in …). SpoutDX (BSD 2-Clause) is
//! built in (native/spout); pictures cross through it as pixels.

use super::{Backend, Frame, Receiver, Sender};
use anyhow::{bail, Result};
use axum::body::Bytes;
use std::ffi::{c_char, c_void, CString};
use std::time::{Duration, Instant};

extern "C" {
    fn oex_spout_sender(name: *const c_char) -> *mut c_void;
    fn oex_spout_send(p: *mut c_void, bgra: *const u8, w: u32, h: u32) -> i32;
    fn oex_spout_sender_free(p: *mut c_void);
    fn oex_spout_receiver(name: *const c_char) -> *mut c_void;
    fn oex_spout_receive(p: *mut c_void, buf: *mut u8, cap: u32, w: *mut u32, h: *mut u32, fmt: *mut u32) -> i32;
    fn oex_spout_receiver_free(p: *mut c_void);
    fn oex_spout_senders(out: *mut c_char, cap: i32) -> i32;
}

/// DXGI formats of 8-bit textures (others are not read).
const RGBA: u32 = 28;
const RGBA_SRGB: u32 = 29;
const BGRA: u32 = 87;
const BGRA_SRGB: u32 = 91;
const BGRX: u32 = 88;

#[derive(Default)]
pub struct Spout;

impl Backend for Spout {
    fn id(&self) -> &'static str {
        "spout"
    }
    fn label(&self) -> &'static str {
        "Spout"
    }
    fn problem(&self) -> String {
        String::new()
    }
    fn sources(&self) -> Vec<String> {
        let mut buf = vec![0u8; 64 * 1024];
        let n = unsafe { oex_spout_senders(buf.as_mut_ptr() as *mut c_char, buf.len() as i32) };
        if n <= 0 {
            return vec![];
        }
        String::from_utf8_lossy(&buf[..n as usize]).split('\n').filter(|s| !s.is_empty() && !s.starts_with("OpenExhibit")).map(str::to_string).collect()
    }
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>> {
        let c = CString::new(format!("OpenExhibit {}", name.replace('\0', "")))?;
        let p = unsafe { oex_spout_sender(c.as_ptr()) };
        if p.is_null() {
            bail!("DirectX 11 is not available for Spout");
        }
        Ok(Box::new(SpoutSender { p, bgra: vec![] }))
    }
    fn receiver(&self, source: &str) -> Result<Box<dyn Receiver>> {
        let c = CString::new(source.replace('\0', ""))?;
        let p = unsafe { oex_spout_receiver(c.as_ptr()) };
        if p.is_null() {
            bail!("DirectX 11 is not available for Spout");
        }
        Ok(Box::new(SpoutReceiver { p, buf: vec![], since: Instant::now() }))
    }
}

struct SpoutSender {
    p: *mut c_void,
    bgra: Vec<u8>,
}

// SpoutDX objects are used by one thread at a time.
unsafe impl Send for SpoutSender {}

impl Sender for SpoutSender {
    fn send(&mut self, f: &Frame) -> Result<()> {
        self.bgra.clear();
        self.bgra.reserve(f.rgba.len());
        for px in f.rgba.chunks_exact(4) {
            self.bgra.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
        }
        if unsafe { oex_spout_send(self.p, self.bgra.as_ptr(), f.w, f.h) } == 0 {
            bail!("Spout could not share the picture");
        }
        Ok(())
    }
}

impl Drop for SpoutSender {
    fn drop(&mut self) {
        unsafe { oex_spout_sender_free(self.p) };
    }
}

struct SpoutReceiver {
    p: *mut c_void,
    buf: Vec<u8>,
    since: Instant,
}

unsafe impl Send for SpoutReceiver {}

impl Receiver for SpoutReceiver {
    fn next(&mut self, timeout: Duration) -> Result<Option<Frame>> {
        let end = Instant::now() + timeout;
        loop {
            let (mut w, mut h, mut fmt) = (0u32, 0u32, 0u32);
            let r = unsafe { oex_spout_receive(self.p, self.buf.as_mut_ptr(), self.buf.len() as u32, &mut w, &mut h, &mut fmt) };
            match r {
                1 => {
                    self.since = Instant::now();
                    let n = (w * h * 4) as usize;
                    let px = &self.buf[..n];
                    let rgba: Vec<u8> = match fmt {
                        RGBA | RGBA_SRGB => px.to_vec(),
                        BGRA | BGRA_SRGB | BGRX => px.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], if fmt == BGRX { 255 } else { p[3] }]).collect(),
                        other => bail!("Spout sender uses texture format {other}, which is not read here (8-bit RGBA or BGRA are)"),
                    };
                    return Ok(Some(Frame { w, h, rgba: Bytes::from(rgba) }));
                }
                2 => {
                    self.buf = vec![0u8; (w * h * 4) as usize];
                    continue;
                }
                -1 if self.since.elapsed() > Duration::from_secs(10) => bail!("the Spout sender stopped"),
                _ => {}
            }
            if Instant::now() >= end {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(4));
        }
    }
}

impl Drop for SpoutReceiver {
    fn drop(&mut self) {
        unsafe { oex_spout_receiver_free(self.p) };
    }
}
