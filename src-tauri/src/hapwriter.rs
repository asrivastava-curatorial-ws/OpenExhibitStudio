//! Writes HAP movies frame by frame for Studio's "Convert to HAP": the page decodes the source
//! video, encodes each frame (DXT1 or DXT5, Snappy) and sends it; the core appends it to the file
//! and writes the QuickTime index when the last frame is in.
//!
//! `POST /api/hap/start {name, width, height, fps, format}` → `{job}`,
//! `POST /api/hap/frame?job=` (body: one HAP frame), `POST /api/hap/finish {job}` → the new asset
//! (as `/api/project/upload` describes it), `POST /api/hap/cancel {job}`.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, f, s};
use anyhow::{anyhow, bail, Result};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::routing::post;
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct HapJobs {
    jobs: Mutex<HashMap<String, Writer>>,
}

/// A QuickTime file being written: header, frames, then the index.
pub struct Writer {
    file: std::fs::File,
    pub path: PathBuf,
    name: String,
    width: u16,
    height: u16,
    fps: f64,
    fourcc: [u8; 4],
    sizes: Vec<u32>,
    offsets: Vec<u64>,
    pos: u64,
    mdat: u64,
}

fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(body.len() + 8);
    v.extend_from_slice(&((body.len() + 8) as u32).to_be_bytes());
    v.extend_from_slice(kind);
    v.extend_from_slice(body);
    v
}

const MATRIX: [u32; 9] = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];

impl Writer {
    pub fn create(path: &Path, name: &str, width: u16, height: u16, fps: f64, alpha: bool) -> Result<Writer> {
        if width == 0 || height == 0 || width % 4 != 0 || height % 4 != 0 {
            bail!("HAP frames are made of 4×4 blocks: the size must be a multiple of 4 ({width}×{height})");
        }
        if !(fps > 0.5 && fps <= 240.0) {
            bail!("frame rate {fps} is out of range");
        }
        let mut file = std::fs::File::create(path)?;
        // ftyp 'qt  ', then mdat with a 64-bit size patched at the end.
        file.write_all(&bx(b"ftyp", &[b'q', b't', b' ', b' ', 0, 0, 2, 0, b'q', b't', b' ', b' ']))?;
        let mdat = 20;
        file.write_all(&[0, 0, 0, 1, b'm', b'd', b'a', b't', 0, 0, 0, 0, 0, 0, 0, 0])?;
        Ok(Writer { file, path: path.to_path_buf(), name: name.to_string(), width, height, fps, fourcc: if alpha { *b"Hap5" } else { *b"Hap1" }, sizes: vec![], offsets: vec![], pos: mdat + 16, mdat })
    }

    pub fn frame(&mut self, data: &[u8]) -> Result<()> {
        if data.len() < 4 {
            bail!("empty frame");
        }
        self.file.write_all(data)?;
        self.offsets.push(self.pos);
        self.sizes.push(data.len() as u32);
        self.pos += data.len() as u64;
        Ok(())
    }

    pub fn frames(&self) -> usize {
        self.sizes.len()
    }

    /// Patches the media size and writes the index; the file is complete afterwards.
    pub fn finish(mut self) -> Result<PathBuf> {
        if self.sizes.is_empty() {
            bail!("no frames were written");
        }
        let total = self.pos - self.mdat;
        self.file.seek(SeekFrom::Start(self.mdat + 8))?;
        self.file.write_all(&total.to_be_bytes())?;
        self.file.seek(SeekFrom::Start(self.pos))?;
        let moov = self.moov();
        self.file.write_all(&moov)?;
        self.file.flush()?;
        Ok(self.path)
    }

    fn moov(&self) -> Vec<u8> {
        let n = self.sizes.len() as u32;
        let timescale = (self.fps * 1000.0).round() as u32;
        let delta = 1000u32;
        let duration = n * delta;
        let be32 = |v: u32| v.to_be_bytes();
        let mut mvhd = vec![0u8; 4];
        for v in [0, 0, timescale, duration, 0x10000] {
            mvhd.extend_from_slice(&be32(v));
        }
        mvhd.extend_from_slice(&[1, 0]);
        mvhd.extend_from_slice(&[0; 10]);
        for m in MATRIX {
            mvhd.extend_from_slice(&be32(m));
        }
        mvhd.extend_from_slice(&[0; 24]);
        mvhd.extend_from_slice(&be32(2));
        let mut tkhd = vec![0, 0, 0, 3];
        for v in [0, 0, 1, 0, duration, 0, 0] {
            tkhd.extend_from_slice(&be32(v));
        }
        tkhd.extend_from_slice(&[0; 8]);
        for m in MATRIX {
            tkhd.extend_from_slice(&be32(m));
        }
        tkhd.extend_from_slice(&be32((self.width as u32) << 16));
        tkhd.extend_from_slice(&be32((self.height as u32) << 16));
        let mut mdhd = vec![0u8; 4];
        for v in [0, 0, timescale, duration] {
            mdhd.extend_from_slice(&be32(v));
        }
        mdhd.extend_from_slice(&[0, 0, 0, 0]);
        let hdlr = |kind: &[u8; 4], sub: &[u8; 4], name: &str| {
            let mut h = vec![0u8; 4];
            h.extend_from_slice(kind);
            h.extend_from_slice(sub);
            h.extend_from_slice(&[0; 12]);
            h.push(name.len() as u8);
            h.extend_from_slice(name.as_bytes());
            bx(b"hdlr", &h)
        };
        let vmhd = bx(b"vmhd", &[0, 0, 0, 1, 0, 0x40, 0x80, 0, 0x80, 0, 0x80, 0]);
        let dref = bx(b"dref", &[&[0, 0, 0, 0, 0, 0, 0, 1][..], &bx(b"alis", &[0, 0, 0, 1])].concat());
        let dinf = bx(b"dinf", &dref);
        // Sample description: the video entry with the HAP codec.
        let mut entry = vec![0u8; 6];
        entry.extend_from_slice(&[0, 1]);
        entry.extend_from_slice(&[0, 0, 0, 0]);
        entry.extend_from_slice(b"oexs");
        entry.extend_from_slice(&be32(0));
        entry.extend_from_slice(&be32(512));
        entry.extend_from_slice(&self.width.to_be_bytes());
        entry.extend_from_slice(&self.height.to_be_bytes());
        entry.extend_from_slice(&be32(72 << 16));
        entry.extend_from_slice(&be32(72 << 16));
        entry.extend_from_slice(&be32(0));
        entry.extend_from_slice(&[0, 1]);
        let mut cname = [0u8; 32];
        let label = if &self.fourcc == b"Hap5" { "Hap Alpha" } else { "Hap" };
        cname[0] = label.len() as u8;
        cname[1..1 + label.len()].copy_from_slice(label.as_bytes());
        entry.extend_from_slice(&cname);
        entry.extend_from_slice(&(if &self.fourcc == b"Hap5" { 32u16 } else { 24 }).to_be_bytes());
        entry.extend_from_slice(&[0xff, 0xff]);
        let mut stsd = vec![0, 0, 0, 0];
        stsd.extend_from_slice(&be32(1));
        stsd.extend_from_slice(&bx(&self.fourcc, &entry));
        let mut stts = vec![0, 0, 0, 0];
        for v in [1, n, delta] {
            stts.extend_from_slice(&be32(v));
        }
        let mut stsc = vec![0, 0, 0, 0];
        for v in [1, 1, 1, 1] {
            stsc.extend_from_slice(&be32(v));
        }
        let mut stsz = vec![0, 0, 0, 0];
        stsz.extend_from_slice(&be32(0));
        stsz.extend_from_slice(&be32(n));
        for sz in &self.sizes {
            stsz.extend_from_slice(&be32(*sz));
        }
        let mut co64 = vec![0, 0, 0, 0];
        co64.extend_from_slice(&be32(n));
        for o in &self.offsets {
            co64.extend_from_slice(&o.to_be_bytes());
        }
        let stbl = bx(b"stbl", &[bx(b"stsd", &stsd), bx(b"stts", &stts), bx(b"stsc", &stsc), bx(b"stsz", &stsz), bx(b"co64", &co64)].concat());
        let minf = bx(b"minf", &[vmhd, hdlr(b"dhlr", b"alis", "DataHandler"), dinf, stbl].concat());
        let mdia = bx(b"mdia", &[bx(b"mdhd", &mdhd), hdlr(b"mhlr", b"vide", "VideoHandler"), minf].concat());
        let trak = bx(b"trak", &[bx(b"tkhd", &tkhd), mdia].concat());
        bx(b"moov", &[bx(b"mvhd", &mvhd), trak].concat())
    }
}

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/hap/start", post(start))
        .route("/api/hap/frame", post(frame).layer(axum::extract::DefaultBodyLimit::max(256 << 20)))
        .route("/api/hap/finish", post(finish))
        .route("/api/hap/cancel", post(cancel))
}

fn exhibit_dir(core: &CoreRef) -> Result<PathBuf> {
    let ex = core.exhibit.read();
    let l = ex.as_ref().ok_or_else(|| anyhow!("no exhibit is open"))?;
    if l.read_only {
        bail!("this exhibit is read-only: save your own copy first");
    }
    Ok(l.dir.clone())
}

async fn start(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = exhibit_dir(&core)?;
    let assets = dir.join("assets");
    std::fs::create_dir_all(&assets)?;
    let base = util::safe_file_name(s(&b, "name"));
    let stem = Path::new(&base).file_stem().and_then(|x| x.to_str()).unwrap_or("movie").to_string();
    let name = format!("{stem}-hap.mov");
    let mut path = assets.join(&name);
    let mut i = 2;
    while path.exists() {
        path = assets.join(format!("{stem}-hap-{i}.mov"));
        i += 1;
    }
    let job = util::random_id(8);
    let tmp = path.with_extension("mov.part");
    let w = Writer::create(&tmp, &name, f(&b, "width", 0.0) as u16, f(&b, "height", 0.0) as u16, f(&b, "fps", 30.0), s(&b, "format") == "alpha")?;
    core.haps.jobs.lock().insert(job.clone(), w);
    Ok(Json(json!({ "job": job, "path": path })))
}

type Q = Query<HashMap<String, String>>;

async fn frame(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    let job = q.get("job").cloned().unwrap_or_default();
    let mut jobs = core.haps.jobs.lock();
    let w = jobs.get_mut(&job).ok_or_else(|| anyhow!("no such conversion"))?;
    w.frame(&body)?;
    Ok(Json(json!({ "frames": w.frames() })))
}

async fn finish(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let w = core.haps.jobs.lock().remove(s(&b, "job")).ok_or_else(|| anyhow!("no such conversion"))?;
    let dir = exhibit_dir(&core)?;
    let name = w.name.clone();
    let tmp = w.finish()?;
    let path = tmp.with_extension("");
    std::fs::rename(&tmp, &path)?;
    let rel = path.strip_prefix(&dir)?.to_string_lossy().replace('\\', "/");
    Ok(Json(json!({
        "name": name, "path": rel, "kind": "video",
        "sha256": util::sha256_file(&path)?, "size": std::fs::metadata(&path)?.len(),
    })))
}

async fn cancel(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    if let Some(w) = core.haps.jobs.lock().remove(s(&b, "job")) {
        let p = w.path.clone();
        drop(w);
        let _ = std::fs::remove_file(p);
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_quicktime_hap_movie() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("a.mov");
        let mut w = Writer::create(&p, "a.mov", 8, 4, 25.0, false).unwrap();
        // Two uncompressed DXT1 frames of 2 blocks (section type 0xAB).
        for c in [0x1234u16, 0xf800] {
            let mut fr = vec![16, 0, 0, 0xab];
            for _ in 0..2 {
                fr.extend_from_slice(&c.to_le_bytes());
                fr.extend_from_slice(&c.to_le_bytes());
                fr.extend_from_slice(&[0; 4]);
            }
            w.frame(&fr).unwrap();
        }
        let p = w.finish().unwrap();
        let b = std::fs::read(&p).unwrap();
        assert_eq!(&b[4..8], b"ftyp");
        assert_eq!(&b[24..28], b"mdat");
        let mdat = u64::from_be_bytes(b[28..36].try_into().unwrap());
        assert_eq!(mdat, 16 + 40);
        assert_eq!(&b[20 + mdat as usize + 4..20 + mdat as usize + 8], b"moov");
        let text = String::from_utf8_lossy(&b);
        assert!(text.contains("Hap1") && text.contains("co64") && text.contains("vide"));
        // Where ffprobe is installed, it reads the file as two HAP frames of 8×4 at 25 fps.
        if let Ok(out) = std::process::Command::new("ffprobe").args(["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=codec_name,width,height,nb_read_frames,r_frame_rate", "-of", "csv=p=0"]).arg(&p).output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                assert_eq!(s.trim(), "hap,8,4,25/1,2", "{s}");
            }
        }
        assert!(Writer::create(&t.path().join("b.mov"), "b", 10, 4, 25.0, false).is_err());
    }
}
