//! A virtual camera on Linux: frames written to a v4l2loopback device show up as a webcam in
//! other programs (OBS, browsers, video calls). Needs the v4l2loopback module:
//! `sudo apt install v4l2loopback-dkms && sudo modprobe v4l2loopback exclusive_caps=1 card_label=OpenExhibit`.

use super::{Backend, Receiver, Sender};
use anyhow::{bail, Result};

#[derive(Default)]
pub struct VirtualCamera;

/// v4l2loopback devices (their sysfs name says "Dummy video device" or the card label given).
#[cfg(target_os = "linux")]
fn devices() -> Vec<(String, String)> {
    let mut out = vec![];
    let Ok(dir) = std::fs::read_dir("/sys/class/video4linux") else { return out };
    for e in dir.flatten() {
        let name = std::fs::read_to_string(e.path().join("name")).unwrap_or_default().trim().to_string();
        let driver = std::fs::read_link(e.path().join("device/driver")).ok().and_then(|p| p.file_name().map(|f| f.to_string_lossy().to_string())).unwrap_or_default();
        let loopback = driver.contains("v4l2loopback") || name.contains("Dummy video device") || e.path().join("max_openers").exists();
        if loopback {
            out.push((format!("/dev/{}", e.file_name().to_string_lossy()), name));
        }
    }
    out.sort();
    out
}

#[cfg(not(target_os = "linux"))]
fn devices() -> Vec<(String, String)> {
    vec![]
}

impl Backend for VirtualCamera {
    fn id(&self) -> &'static str {
        "v4l2"
    }
    fn label(&self) -> &'static str {
        "Virtual camera"
    }
    fn problem(&self) -> String {
        if !cfg!(target_os = "linux") {
            return "The virtual camera output is for Linux (use Spout on Windows, Syphon on macOS)".into();
        }
        if devices().is_empty() {
            return "No v4l2loopback device: sudo apt install v4l2loopback-dkms, then sudo modprobe v4l2loopback exclusive_caps=1 card_label=OpenExhibit".into();
        }
        String::new()
    }
    fn sources(&self) -> Vec<String> {
        // Cameras (virtual ones included) are already inputs of every page.
        vec![]
    }
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>> {
        let devs = devices();
        // A device whose label matches the stream, else the first free one.
        let pick = devs.iter().find(|(_, label)| label.eq_ignore_ascii_case(name)).or_else(|| devs.first());
        let Some((path, _)) = pick else { bail!("no v4l2loopback device") };
        imp::open(path)
    }
    fn receiver(&self, _source: &str) -> Result<Box<dyn Receiver>> {
        bail!("virtual cameras are read as cameras")
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::super::{Frame, Sender};
    use anyhow::{bail, Result};
    use std::fs::{File, OpenOptions};
    use std::io::Write;
    use std::os::fd::AsRawFd;

    const VIDIOC_S_FMT: libc::c_ulong = 0xC0D0_5605;
    const BUF_TYPE_VIDEO_OUTPUT: u32 = 2;
    const PIX_FMT_YUYV: u32 = u32::from_le_bytes(*b"YUYV");
    const FIELD_NONE: u32 = 1;
    const COLORSPACE_SRGB: u32 = 8;

    /// struct v4l2_format: type, then a 200-byte union aligned to 8 (v4l2_pix_format first).
    #[repr(C)]
    struct Format {
        kind: u32,
        _pad: u32,
        width: u32,
        height: u32,
        pixelformat: u32,
        field: u32,
        bytesperline: u32,
        sizeimage: u32,
        colorspace: u32,
        _priv: u32,
        flags: u32,
        enc: u32,
        quantization: u32,
        xfer: u32,
        _rest: [u8; 152],
    }

    pub struct Loopback {
        file: File,
        w: u32,
        h: u32,
        buf: Vec<u8>,
    }

    pub fn open(path: &str) -> Result<Box<dyn Sender>> {
        let file = OpenOptions::new().write(true).open(path)?;
        Ok(Box::new(Loopback { file, w: 0, h: 0, buf: vec![] }))
    }

    impl Loopback {
        fn configure(&mut self, w: u32, h: u32) -> Result<()> {
            let mut f: Format = unsafe { std::mem::zeroed() };
            f.kind = BUF_TYPE_VIDEO_OUTPUT;
            f.width = w;
            f.height = h;
            f.pixelformat = PIX_FMT_YUYV;
            f.field = FIELD_NONE;
            f.bytesperline = w * 2;
            f.sizeimage = w * h * 2;
            f.colorspace = COLORSPACE_SRGB;
            let r = unsafe { libc::ioctl(self.file.as_raw_fd(), VIDIOC_S_FMT, &mut f as *mut Format) };
            if r < 0 {
                bail!("the virtual camera refused {w}×{h}: {}", std::io::Error::last_os_error());
            }
            self.w = w;
            self.h = h;
            Ok(())
        }
    }

    impl Sender for Loopback {
        fn send(&mut self, f: &Frame) -> Result<()> {
            let (w, h) = (f.w & !1, f.h);
            if w != self.w || h != self.h {
                self.configure(w, h)?;
            }
            // RGBA → YUYV (BT.601 limited range, what webcams send).
            self.buf.clear();
            self.buf.reserve((w * h * 2) as usize);
            for row in 0..h as usize {
                let line = &f.rgba[row * f.w as usize * 4..];
                for x in (0..w as usize).step_by(2) {
                    let p0 = &line[x * 4..x * 4 + 3];
                    let p1 = &line[x * 4 + 4..x * 4 + 7];
                    let y = |p: &[u8]| (16.0 + 0.257 * p[0] as f32 + 0.504 * p[1] as f32 + 0.098 * p[2] as f32) as u8;
                    let (r, g, b) = ((p0[0] as f32 + p1[0] as f32) / 2.0, (p0[1] as f32 + p1[1] as f32) / 2.0, (p0[2] as f32 + p1[2] as f32) / 2.0);
                    let u = (128.0 - 0.148 * r - 0.291 * g + 0.439 * b).clamp(0.0, 255.0) as u8;
                    let v = (128.0 + 0.439 * r - 0.368 * g - 0.071 * b).clamp(0.0, 255.0) as u8;
                    self.buf.extend_from_slice(&[y(p0), u, y(p1), v]);
                }
            }
            self.file.write_all(&self.buf)?;
            Ok(())
        }
    }

    #[test]
    fn format_is_the_kernel_size() {
        assert_eq!(std::mem::size_of::<Format>(), 208);
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::super::Sender;
    use anyhow::{bail, Result};
    pub fn open(_path: &str) -> Result<Box<dyn Sender>> {
        bail!("virtual cameras are for Linux")
    }
}
