//! Syphon (macOS): shares pictures with other programs on this Mac through IOSurfaces (Resolume,
//! MadMapper, VDMX, TouchDesigner, OBS …). The Syphon core (BSD licence) is built in
//! (native/syphon); pictures cross through it as pixels.

use super::{Backend, Frame, Receiver, Sender};
use anyhow::{bail, Result};
use axum::body::Bytes;
use std::ffi::{c_char, c_void, CString};
use std::time::{Duration, Instant};

extern "C" {
    fn oex_syphon_server(name: *const c_char) -> *mut c_void;
    fn oex_syphon_send(p: *mut c_void, rgba: *const u8, w: u32, h: u32) -> i32;
    fn oex_syphon_server_free(p: *mut c_void);
    fn oex_syphon_sources(out: *mut c_char, cap: i32) -> i32;
    fn oex_syphon_client(label: *const c_char) -> *mut c_void;
    fn oex_syphon_receive(p: *mut c_void, buf: *mut u8, cap: u32, w: *mut u32, h: *mut u32) -> i32;
    fn oex_syphon_client_free(p: *mut c_void);
}

/// Servers other programs run. Syphon's directory starts with the program (on the main thread,
/// whose event loop receives the servers' announcements), so this is a lookup.
fn list() -> Vec<String> {
    let mut buf = vec![0u8; 64 * 1024];
    let n = unsafe { oex_syphon_sources(buf.as_mut_ptr() as *mut c_char, buf.len() as i32) };
    if n <= 0 {
        return vec![];
    }
    String::from_utf8_lossy(&buf[..n as usize]).split('\n').filter(|s| !s.is_empty()).map(str::to_string).collect()
}

#[derive(Default)]
pub struct Syphon;

impl Backend for Syphon {
    fn id(&self) -> &'static str {
        "syphon"
    }
    fn label(&self) -> &'static str {
        "Syphon"
    }
    fn problem(&self) -> String {
        String::new()
    }
    fn sources(&self) -> Vec<String> {
        list()
    }
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>> {
        let c = CString::new(name.replace('\0', ""))?;
        let p = unsafe { oex_syphon_server(c.as_ptr()) };
        if p.is_null() {
            bail!("Syphon could not start a server");
        }
        Ok(Box::new(SyphonSender { p }))
    }
    fn receiver(&self, source: &str) -> Result<Box<dyn Receiver>> {
        let c = CString::new(source.replace('\0', ""))?;
        let p = unsafe { oex_syphon_client(c.as_ptr()) };
        if p.is_null() {
            bail!("no Syphon server called “{source}” is running");
        }
        Ok(Box::new(SyphonReceiver { p, buf: vec![] }))
    }
}

struct SyphonSender {
    p: *mut c_void,
}

// The Syphon objects are used by one thread at a time.
unsafe impl Send for SyphonSender {}

impl Sender for SyphonSender {
    fn send(&mut self, f: &Frame) -> Result<()> {
        if unsafe { oex_syphon_send(self.p, f.rgba.as_ptr(), f.w, f.h) } == 0 {
            bail!("Syphon could not share the picture");
        }
        Ok(())
    }
}

impl Drop for SyphonSender {
    fn drop(&mut self) {
        unsafe { oex_syphon_server_free(self.p) };
    }
}

struct SyphonReceiver {
    p: *mut c_void,
    buf: Vec<u8>,
}

unsafe impl Send for SyphonReceiver {}

impl Receiver for SyphonReceiver {
    fn next(&mut self, timeout: Duration) -> Result<Option<Frame>> {
        let end = Instant::now() + timeout;
        loop {
            let (mut w, mut h) = (0u32, 0u32);
            match unsafe { oex_syphon_receive(self.p, self.buf.as_mut_ptr(), self.buf.len() as u32, &mut w, &mut h) } {
                1 => {
                    let n = (w as usize) * (h as usize) * 4;
                    return Ok(Some(Frame { w, h, rgba: Bytes::copy_from_slice(&self.buf[..n]) }));
                }
                2 => {
                    self.buf = vec![0u8; (w as usize) * (h as usize) * 4];
                    continue;
                }
                -1 => bail!("the Syphon server stopped"),
                _ => {}
            }
            if Instant::now() >= end {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(4));
        }
    }
}

impl Drop for SyphonReceiver {
    fn drop(&mut self) {
        unsafe { oex_syphon_client_free(self.p) };
    }
}
