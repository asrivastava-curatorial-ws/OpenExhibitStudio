//! Films (the Film workspace): the media side, done with FFmpeg — what a file holds (probe), thumbnails and
//! film strips, decoded sound for playing and waveforms, optimised media for formats the viewer cannot
//! play, original frames for exact renders, and encoding renders (`codec.rs`). FFmpeg is the copy that
//! comes with OpenExhibit (beside the program), one named in the settings or `OEX_FFMPEG`, or one on the
//! PATH. Browsing this computer's folders for the Media page is in `browse.rs`. Everything here needs the
//! Studio's admin rights (the router is admin-only).

pub mod browse;
pub mod codec;

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, f, s};
use anyhow::{anyhow, bail, Context, Result};
use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};
use tokio::process::Command;

/// Sound is cached as 16-bit stereo at this rate (`.pcm`, no header).
pub const RATE: u32 = 48_000;
/// Waveform buckets per second.
pub const PEAKS_PER_SECOND: u32 = 200;

#[derive(Default)]
pub struct FilmState {
    tools: Mutex<Option<Arc<Tools>>>,
    jobs: Mutex<HashMap<String, Job>>,
    pub(crate) sessions: codec::Sessions,
    /// Caches being made (decoding sound): one at a time per file.
    making: tokio::sync::Mutex<()>,
}

#[derive(Clone, Debug)]
pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: Option<PathBuf>,
    pub version: String,
    pub encoders: Vec<String>,
    pub hwaccels: Vec<String>,
    /// Where it came from: "bundled", "settings", "environment" or "path".
    pub from: &'static str,
}

#[derive(Clone, Debug)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub path: String,
    pub progress: f64,
    pub status: String,
    pub error: String,
    pub result: Value,
    pub started: u64,
    cancel: Arc<std::sync::atomic::AtomicBool>,
}

impl Job {
    fn view(&self) -> Value {
        json!({ "id": self.id, "kind": self.kind, "path": self.path, "progress": self.progress, "status": self.status, "error": self.error, "result": self.result })
    }
}

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/film/tools", get(tools_get).post(tools_set))
        .route("/api/film/keys", get(keys_get).post(keys_set))
        .route("/api/film/probe", post(probe_route))
        .route("/api/film/thumb", get(thumb))
        .route("/api/film/strip", get(strip))
        .route("/api/film/audio", post(audio_cache))
        .route("/api/film/pcm", get(pcm))
        .route("/api/film/peaks", get(peaks))
        .route("/api/film/proxy", post(proxy))
        .route("/api/film/jobs", get(jobs))
        .route("/api/film/jobs/cancel", post(cancel_job))
        .merge(codec::routes())
        .merge(browse::routes())
}

// ---------------------------------------------------------------- finding FFmpeg

fn exe(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

fn on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe(name))).find(|p| p.is_file())
}

fn settings_file(core: &CoreRef) -> PathBuf {
    core.data_dir.join("film.json")
}

/// Candidates for FFmpeg, in order: the environment, the settings, beside the program, the PATH.
fn candidates(core: &CoreRef) -> Vec<(PathBuf, &'static str)> {
    let mut out = Vec::new();
    if let Some(p) = std::env::var_os("OEX_FFMPEG") {
        out.push((PathBuf::from(p), "environment"));
    }
    if let Ok(v) = util::read_json(&settings_file(core)) {
        let p = s(&v, "ffmpeg");
        if !p.is_empty() {
            out.push((PathBuf::from(p), "settings"));
        }
    }
    if let Ok(me) = std::env::current_exe() {
        if let Some(dir) = me.parent() {
            out.push((dir.join(exe("ffmpeg")), "bundled"));
            // macOS app bundles keep extra programs in Contents/MacOS or Contents/Resources.
            out.push((dir.join("../Resources").join(exe("ffmpeg")), "bundled"));
        }
    }
    if let Some(p) = on_path("ffmpeg") {
        out.push((p, "path"));
    }
    // Apps started from the desktop do not get the shell's PATH: the usual places of package managers.
    let usual: &[&str] = if cfg!(target_os = "macos") {
        &["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg"]
    } else if cfg!(windows) {
        &["C:\\ffmpeg\\bin\\ffmpeg.exe", "C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe"]
    } else {
        &["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/snap/bin/ffmpeg"]
    };
    for p in usual {
        out.push((PathBuf::from(p), "path"));
    }
    out
}

async fn run_text(program: &Path, args: &[&str]) -> Result<String> {
    let out = Command::new(program).args(args).stdin(Stdio::null()).output().await.with_context(|| format!("could not run {}", program.display()))?;
    if !out.status.success() {
        bail!("{} failed: {}", program.display(), String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or(""));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Parses `ffmpeg -encoders` (lines like " V....D libx264  libx264 H.264 …").
pub fn parse_encoders(text: &str) -> Vec<String> {
    let mut past = false;
    let mut out = Vec::new();
    for line in text.lines() {
        if line.trim_start().starts_with("------") {
            past = true;
            continue;
        }
        if !past {
            continue;
        }
        let mut parts = line.split_whitespace();
        let (Some(flags), Some(name)) = (parts.next(), parts.next()) else { continue };
        if flags.len() == 6 {
            out.push(name.to_string());
        }
    }
    out
}

/// FFmpeg as found (looked for once; again after the settings change).
pub async fn tools(core: &CoreRef) -> Option<Arc<Tools>> {
    if let Some(t) = core.films.tools.lock().clone() {
        return Some(t);
    }
    for (p, from) in candidates(core) {
        if !p.is_file() {
            continue;
        }
        let Ok(v) = run_text(&p, &["-hide_banner", "-version"]).await else { continue };
        let version = v.lines().next().unwrap_or("").replace("ffmpeg version ", "").split(" Copyright").next().unwrap_or("").to_string();
        let encoders = run_text(&p, &["-hide_banner", "-encoders"]).await.map(|t| parse_encoders(&t)).unwrap_or_default();
        let hwaccels = run_text(&p, &["-hide_banner", "-hwaccels"]).await
            .map(|t| t.lines().skip(1).map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
            .unwrap_or_default();
        let probe = p.parent().map(|d| d.join(exe("ffprobe"))).filter(|x| x.is_file()).or_else(|| on_path("ffprobe"));
        let t = Arc::new(Tools { ffmpeg: p, ffprobe: probe, version, encoders, hwaccels, from });
        *core.films.tools.lock() = Some(t.clone());
        return Some(t);
    }
    None
}

pub async fn need_tools(core: &CoreRef) -> Result<Arc<Tools>> {
    tools(core).await.ok_or_else(|| anyhow!("FFmpeg was not found: it comes with OpenExhibit's installers, or choose it in Film → Settings"))
}

async fn tools_get(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(match tools(&core).await {
        Some(t) => json!({
            "ffmpeg": t.ffmpeg, "ffprobe": t.ffprobe, "version": t.version, "from": t.from,
            "encoders": t.encoders, "hwaccels": t.hwaccels,
            "hardware": codec::hardware_encoders(&t.encoders),
        }),
        None => json!({ "ffmpeg": Value::Null }),
    }))
}

/// Chooses another FFmpeg (or "" for the usual search).
async fn tools_set(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = s(&b, "ffmpeg").trim().to_string();
    if !path.is_empty() && !Path::new(&path).is_file() {
        return Err(anyhow!("{path} is not a file").into());
    }
    let file = settings_file(&core);
    let mut v = util::read_json(&file).unwrap_or_else(|_| json!({}));
    v["ffmpeg"] = json!(path);
    util::write_json(&file, &v, false)?;
    *core.films.tools.lock() = None;
    tools_get(State(core)).await
}

/// Keyboard shortcuts chosen on this computer: action id → keys (only those changed from the defaults).
async fn keys_get(State(core): State<CoreRef>) -> ApiResult {
    let v = util::read_json(&settings_file(&core)).unwrap_or_else(|_| json!({}));
    let keys = v.get("keys").filter(|k| k.is_object()).cloned().unwrap_or_else(|| json!({}));
    Ok(Json(json!({ "keys": keys })))
}

async fn keys_set(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let keys = b.get("keys").and_then(|k| k.as_object()).ok_or_else(|| anyhow!("keys must be an object"))?;
    let clean = clean_keys(keys);
    let file = settings_file(&core);
    let mut v = util::read_json(&file).unwrap_or_else(|_| json!({}));
    if !v.is_object() {
        v = json!({});
    }
    v["keys"] = Value::Object(clean.clone());
    util::write_json(&file, &v, false)?;
    Ok(Json(json!({ "keys": clean })))
}

/// Short action ids, each with a few short key names.
fn clean_keys(keys: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    for (id, list) in keys.iter().take(500) {
        let Some(arr) = list.as_array() else { continue };
        if id.is_empty() || id.len() > 64 {
            continue;
        }
        let ks: Vec<Value> = arr.iter().filter_map(|x| x.as_str()).filter(|x| !x.is_empty() && x.len() <= 40).take(8).map(|x| json!(x)).collect();
        out.insert(id.clone(), Value::Array(ks));
    }
    out
}

// ---------------------------------------------------------------- media files

/// The exhibit's folder, and whether it can be written.
pub(crate) fn exhibit_dir(core: &CoreRef, writable: bool) -> Result<PathBuf> {
    let ex = core.exhibit.read();
    let l = ex.as_ref().ok_or_else(|| anyhow!("no exhibit is open"))?;
    if writable && l.read_only {
        bail!("this exhibit is read-only: save your own copy first");
    }
    Ok(l.dir.clone())
}

/// A media file of the exhibit from its path ("assets/…").
pub(crate) fn media_path(core: &CoreRef, rel: &str) -> Result<PathBuf> {
    if !rel.starts_with("assets/") {
        bail!("not a media file of the exhibit: {rel}");
    }
    let dir = exhibit_dir(core, false)?;
    let p = util::safe_join(&dir, rel).ok_or_else(|| anyhow!("bad path {rel}"))?;
    if !p.is_file() {
        bail!("missing media file {rel}");
    }
    Ok(p)
}

/// The cache folder of the exhibit (not packed into packages).
fn cache_dir(core: &CoreRef, what: &str) -> Result<PathBuf> {
    let (dir, read_only) = {
        let ex = core.exhibit.read();
        let l = ex.as_ref().ok_or_else(|| anyhow!("no exhibit is open"))?;
        (l.dir.clone(), l.read_only)
    };
    // Read-only exhibits (examples, packages being served) keep their cache in the app's data instead.
    let d = if read_only {
        core.data_dir.join("film-cache").join(&util::sha256_bytes(dir.to_string_lossy().as_bytes())[..16]).join(what)
    } else {
        dir.join("cache").join("film").join(what)
    };
    std::fs::create_dir_all(&d)?;
    Ok(d)
}

/// A key for cached results of a file: its path, size and modification time.
fn cache_key(p: &Path) -> Result<String> {
    let m = std::fs::metadata(p)?;
    let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
    Ok(util::sha256_bytes(format!("{}|{}|{}", p.display(), m.len(), t).as_bytes())[..24].to_string())
}

type Q = Query<HashMap<String, String>>;

fn q<'a>(q: &'a HashMap<String, String>, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or("")
}

fn qf(q: &HashMap<String, String>, k: &str, d: f64) -> f64 {
    q.get(k).and_then(|v| v.parse::<f64>().ok()).filter(|v| v.is_finite()).unwrap_or(d)
}

// ---------------------------------------------------------------- probe

fn ratio(text: &str) -> f64 {
    let mut it = text.split('/');
    let a: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(0.0);
    let b: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(1.0);
    if b == 0.0 { 0.0 } else { a / b }
}

fn num_field(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(|x| x.as_str().and_then(|t| t.parse().ok()).or_else(|| x.as_f64())).unwrap_or(0.0)
}

/// What ffprobe says about a file, in the shape the Studio uses.
pub fn summarise_probe(p: &Value) -> Value {
    let streams = p.get("streams").and_then(Value::as_array).cloned().unwrap_or_default();
    let fmt = p.get("format").cloned().unwrap_or(Value::Null);
    let tag = |v: &Value, k: &str| v.get("tags").and_then(|t| t.get(k)).and_then(Value::as_str).map(str::to_string);
    let mut out = json!({
        "container": s(&fmt, "format_name"), "duration": num_field(&fmt, "duration"),
        "size": num_field(&fmt, "size"), "bitrate": num_field(&fmt, "bit_rate"),
    });
    let mut timecode = tag(&fmt, "timecode");
    let video = streams.iter().find(|x| s(x, "codec_type") == "video" && x.get("disposition").and_then(|d| d.get("attached_pic")).and_then(Value::as_i64) != Some(1));
    if let Some(v) = video {
        let fps = { let r = ratio(s(v, "avg_frame_rate")); if r > 0.0 { r } else { ratio(s(v, "r_frame_rate")) } };
        let pix = s(v, "pix_fmt");
        let depth = if pix.contains("p10") || pix.contains("10le") || pix.contains("10be") { 10 } else if pix.contains("p12") || pix.contains("12le") { 12 } else if pix.contains("16") || pix.contains("48") || pix.contains("64") { 16 } else { 8 };
        let rotation = v.get("side_data_list").and_then(Value::as_array).and_then(|l| l.iter().find_map(|d| d.get("rotation").and_then(Value::as_f64))).or_else(|| tag(v, "rotate").and_then(|t| t.parse().ok())).unwrap_or(0.0);
        timecode = timecode.or_else(|| tag(v, "timecode"));
        let still = matches!(s(v, "codec_name"), "png" | "mjpeg" | "tiff" | "dpx" | "exr" | "bmp" | "webp" | "jpegxl" | "targa" | "psd") && num_field(&fmt, "duration") < 0.05;
        out["video"] = json!({
            "codec": s(v, "codec_name"), "profile": s(v, "profile"), "width": v.get("width"), "height": v.get("height"),
            "fps": fps, "frames": num_field(v, "nb_frames"), "pixfmt": pix, "depth": depth,
            "alpha": pix.contains('a') && (pix.starts_with("yuva") || pix.starts_with("rgba") || pix.starts_with("bgra") || pix.starts_with("argb") || pix.starts_with("gbra") || pix.contains("ya")),
            "primaries": s(v, "color_primaries"), "transfer": s(v, "color_transfer"), "space": s(v, "color_space"), "range": s(v, "color_range"),
            "rotation": rotation, "sar": s(v, "sample_aspect_ratio"), "still": still,
        });
    }
    let audio: Vec<&Value> = streams.iter().filter(|x| s(x, "codec_type") == "audio").collect();
    if let Some(a) = audio.first() {
        out["audio"] = json!({
            "codec": s(a, "codec_name"), "channels": a.get("channels"), "layout": s(a, "channel_layout"),
            "rate": num_field(a, "sample_rate"), "bits": a.get("bits_per_raw_sample").or_else(|| a.get("bits_per_sample")),
            "streams": audio.len(),
        });
    }
    // QuickTime keeps the start timecode in a data track.
    if timecode.is_none() {
        timecode = streams.iter().find_map(|x| tag(x, "timecode"));
    }
    if let Some(tc) = timecode {
        out["timecode"] = json!(tc);
    }
    if let Some(c) = tag(&fmt, "creation_time") {
        out["created"] = json!(c);
    }
    out
}

pub async fn probe_file(core: &CoreRef, path: &Path) -> Result<Value> {
    let t = need_tools(core).await?;
    let probe = t.ffprobe.clone().ok_or_else(|| anyhow!("ffprobe was not found beside FFmpeg"))?;
    let text = run_text(&probe, &["-v", "error", "-print_format", "json", "-show_format", "-show_streams", &path.to_string_lossy()]).await?;
    let v: Value = serde_json::from_str(&text)?;
    Ok(summarise_probe(&v))
}

async fn probe_route(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let p = if !s(&b, "path").is_empty() { media_path(&core, s(&b, "path"))? } else { browse::allowed_file(s(&b, "file"))? };
    Ok(Json(probe_file(&core, &p).await?))
}

// ---------------------------------------------------------------- pictures of frames

fn jpeg(bytes: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=3600")], bytes).into_response()
}

fn err(status: StatusCode, e: impl std::fmt::Display) -> Response {
    (status, Json(json!({ "error": e.to_string() }))).into_response()
}

/// A frame of a video (or a picture) as a JPEG `w` pixels wide, at `t` seconds. Cached.
async fn thumb(State(core): State<CoreRef>, q: Q) -> Response {
    match thumb_bytes(&core, &q).await {
        Ok(b) => jpeg(b),
        Err(e) => err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

async fn thumb_bytes(core: &CoreRef, qq: &HashMap<String, String>) -> Result<Vec<u8>> {
    let p = if !q(qq, "path").is_empty() { media_path(core, q(qq, "path"))? } else { browse::allowed_file(q(qq, "file"))? };
    let t = qf(qq, "t", 0.0).max(0.0);
    let w = (qf(qq, "w", 160.0) as u32).clamp(16, 1920);
    let file = cache_dir(core, "thumbs")?.join(format!("{}-{}-{w}.jpg", cache_key(&p)?, (t * 1000.0).round() as u64));
    if let Ok(b) = std::fs::read(&file) {
        return Ok(b);
    }
    let tools = need_tools(core).await?;
    let ts = format!("{t:.3}");
    let vf = format!("scale={w}:-2:flags=bicubic");
    let out = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-ss", &ts, "-i"]).arg(&p)
        .args(["-frames:v", "1", "-vf", &vf, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "-"])
        .stdin(Stdio::null()).output().await?;
    let mut bytes = out.stdout;
    if bytes.is_empty() && t > 0.0 {
        // Past the end: the last frame.
        let out = Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-sseof", "-0.5", "-i"]).arg(&p)
            .args(["-frames:v", "1", "-vf", &vf, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "-"])
            .stdin(Stdio::null()).output().await?;
        bytes = out.stdout;
    }
    if bytes.is_empty() {
        bail!("no picture at {t:.2} s");
    }
    let _ = std::fs::write(&file, &bytes);
    Ok(bytes)
}

/// `n` frames from `from` to `to` seconds side by side (one JPEG), each `w`×`h`: a film strip.
async fn strip(State(core): State<CoreRef>, q: Q) -> Response {
    match strip_bytes(&core, &q).await {
        Ok(b) => jpeg(b),
        Err(e) => err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

async fn strip_bytes(core: &CoreRef, qq: &HashMap<String, String>) -> Result<Vec<u8>> {
    let p = media_path(core, q(qq, "path"))?;
    let n = (qf(qq, "n", 10.0) as u32).clamp(1, 60);
    let h = (qf(qq, "h", 54.0) as u32).clamp(16, 360);
    let w = (qf(qq, "w", 96.0) as u32).clamp(16, 640);
    let from = qf(qq, "from", 0.0).max(0.0);
    let to = qf(qq, "to", from + 10.0).max(from + 0.04);
    let file = cache_dir(core, "strips")?.join(format!("{}-{n}-{w}x{h}-{}-{}.jpg", cache_key(&p)?, (from * 1000.0) as u64, (to * 1000.0) as u64));
    if let Ok(b) = std::fs::read(&file) {
        return Ok(b);
    }
    let tools = need_tools(core).await?;
    // Seek to each frame (fast) rather than decoding everything between them.
    let mut tiles = Vec::new();
    for i in 0..n {
        let t = from + (to - from) * (i as f64 + 0.5) / n as f64;
        let out = Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-ss", &format!("{t:.3}"), "-i"]).arg(&p)
            .args(["-frames:v", "1", "-vf", &format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .stdin(Stdio::null()).output().await?;
        let mut frame = out.stdout;
        frame.resize((w * h * 3) as usize, 0);
        tiles.push(frame);
    }
    // Join the tiles and encode once.
    let row = (w * n * 3) as usize;
    let mut raw = vec![0u8; row * h as usize];
    for (i, t) in tiles.iter().enumerate() {
        for y in 0..h as usize {
            let src = &t[y * (w as usize) * 3..(y + 1) * (w as usize) * 3];
            let at = y * row + i * (w as usize) * 3;
            raw[at..at + src.len()].copy_from_slice(src);
        }
    }
    let mut child = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", &format!("{}x{h}", w * n), "-i", "-", "-frames:v", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "-"])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let writer = tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(&raw).await;
    });
    let out = child.wait_with_output().await?;
    let _ = writer.await;
    if out.stdout.is_empty() {
        bail!("could not make the film strip");
    }
    let _ = std::fs::write(&file, &out.stdout);
    Ok(out.stdout)
}

// ---------------------------------------------------------------- sound

/// Decodes a file's sound once into the cache (16-bit stereo at 48 kHz). Returns the cache file and its seconds.
pub async fn sound_cache(core: &CoreRef, p: &Path) -> Result<(PathBuf, f64)> {
    let file = cache_dir(core, "audio")?.join(format!("{}.pcm", cache_key(p)?));
    let _one = core.films.making.lock().await;
    if !file.exists() {
        let tools = need_tools(core).await?;
        let tmp = file.with_extension("part");
        let out = Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(p)
            .args(["-vn", "-ac", "2", "-ar", &RATE.to_string(), "-f", "s16le", "-c:a", "pcm_s16le"]).arg(&tmp)
            .stdin(Stdio::null()).output().await?;
        if !out.status.success() {
            let _ = std::fs::remove_file(&tmp);
            bail!("no sound could be read: {}", String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or(""));
        }
        std::fs::rename(&tmp, &file)?;
        make_peaks(&file)?;
    }
    let len = std::fs::metadata(&file)?.len() as f64 / (4.0 * RATE as f64);
    Ok((file, len))
}

/// Waveform of a sound cache: per bucket and channel, the lowest and highest sample (i8 each).
fn make_peaks(pcm: &Path) -> Result<()> {
    let data = std::fs::read(pcm)?;
    let per = (RATE / PEAKS_PER_SECOND) as usize;
    let frames = data.len() / 4;
    let buckets = frames.div_ceil(per);
    let mut out = Vec::with_capacity(buckets * 4);
    for b in 0..buckets {
        let (mut lo, mut hi) = ([i16::MAX; 2], [i16::MIN; 2]);
        for i in b * per..((b + 1) * per).min(frames) {
            for c in 0..2 {
                let o = i * 4 + c * 2;
                let v = i16::from_le_bytes([data[o], data[o + 1]]);
                lo[c] = lo[c].min(v);
                hi[c] = hi[c].max(v);
            }
        }
        for c in 0..2 {
            out.push((lo[c] >> 8) as i8 as u8);
            out.push((hi[c] >> 8) as i8 as u8);
        }
    }
    std::fs::write(pcm.with_extension("peaks"), out)?;
    Ok(())
}

/// Makes sure a file's sound is decoded; returns its length (seconds) and whether it has sound.
async fn audio_cache(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let p = media_path(&core, s(&b, "path"))?;
    if tools(&core).await.is_none() {
        // The viewer decodes the sound itself.
        return Ok(Json(json!({ "seconds": 0, "tools": false })));
    }
    match sound_cache(&core, &p).await {
        Ok((_, len)) => Ok(Json(json!({ "seconds": len, "rate": RATE, "channels": 2 }))),
        Err(e) => Ok(Json(json!({ "seconds": 0, "none": true, "error": format!("{e:#}") }))),
    }
}

/// Decoded sound from `from` to `to` seconds (or `n` samples from sample `a`): 16-bit stereo at
/// 48 kHz, little-endian, interleaved.
async fn pcm(State(core): State<CoreRef>, qq: Q) -> Response {
    let run = async {
        let p = media_path(&core, q(&qq, "path"))?;
        let (file, len) = sound_cache(&core, &p).await?;
        let total = (len * RATE as f64).round() as u64;
        let (a, n) = if qq.contains_key("a") {
            let a = (qf(&qq, "a", 0.0).max(0.0) as u64).min(total);
            (a * 4, ((qf(&qq, "n", 0.0).max(0.0) as u64).min(total - a) as usize) * 4)
        } else {
            let from = qf(&qq, "from", 0.0).clamp(0.0, len);
            let to = qf(&qq, "to", len).clamp(from, len);
            ((from * RATE as f64).round() as u64 * 4, ((to - from) * RATE as f64).round() as usize * 4)
        };
        let mut f = tokio::fs::File::open(&file).await?;
        use tokio::io::AsyncSeekExt;
        f.seek(std::io::SeekFrom::Start(a)).await?;
        let mut buf = vec![0u8; n];
        let mut got = 0;
        while got < n {
            let k = f.read(&mut buf[got..]).await?;
            if k == 0 {
                break;
            }
            got += k;
        }
        buf.truncate(got);
        anyhow::Ok(buf)
    };
    match run.await {
        Ok(b) => ([(header::CONTENT_TYPE, "application/octet-stream")], b).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

/// The waveform: buckets of [left min, left max, right min, right max] (i8), PEAKS_PER_SECOND buckets a second.
async fn peaks(State(core): State<CoreRef>, qq: Q) -> Response {
    let run = async {
        let p = media_path(&core, q(&qq, "path"))?;
        let (file, _) = sound_cache(&core, &p).await?;
        let pk = file.with_extension("peaks");
        if !pk.exists() {
            make_peaks(&file)?;
        }
        anyhow::Ok(std::fs::read(pk)?)
    };
    match run.await {
        Ok(b) => ([(header::CONTENT_TYPE, "application/octet-stream".to_string()), (header::HeaderName::from_static("x-per-second"), PEAKS_PER_SECOND.to_string())], b).into_response(),
        Err(e) => err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

// ---------------------------------------------------------------- optimised media

/// Starts making optimised media of a file the viewer cannot play: H.264 (or HAP) in MP4/MOV under assets/proxies/.
async fn proxy(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let rel = s(&b, "path").to_string();
    let src = media_path(&core, &rel)?;
    let dir = exhibit_dir(&core, true)?;
    let tools = need_tools(&core).await?;
    let height = f(&b, "height", 1080.0).clamp(0.0, 4320.0) as u32;
    let stem = src.file_stem().and_then(|x| x.to_str()).unwrap_or("media").to_string();
    let out_dir = dir.join("assets").join("proxies");
    std::fs::create_dir_all(&out_dir)?;
    let out = crate::exhibit::unique(&out_dir, &format!("{}-optimised.mp4", util::safe_file_name(&stem)));
    let probe = probe_file(&core, &src).await.unwrap_or(Value::Null);
    let duration = probe.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
    let alpha = probe.pointer("/video/alpha").and_then(Value::as_bool).unwrap_or(false);
    let has_audio = probe.get("audio").is_some();
    let still = probe.pointer("/video/still").and_then(Value::as_bool).unwrap_or(false);
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into(), "-y".into(), "-i".into(), src.to_string_lossy().into(), "-progress".into(), "pipe:1".into(), "-nostats".into()];
    let scale = if height > 0 { format!("scale=-2:'min({height},ih)':flags=bicubic") } else { "scale=trunc(iw/2)*2:trunc(ih/2)*2".into() };
    let out = if still {
        // Pictures the viewer cannot show (TIFF, DPX, EXR, PSD …) become PNG.
        let png = out.with_extension("png");
        args.extend(["-frames:v".into(), "1".into(), "-vf".into(), if height > 0 { format!("scale=-2:'min({height},ih)'") } else { "null".into() }, png.to_string_lossy().into()]);
        png
    } else if alpha {
        // Transparency survives as HAP Alpha (the viewer plays HAP itself).
        let mov = out.with_extension("mov");
        args.extend(["-vf".into(), format!("{scale},scale=trunc(iw/4)*4:trunc(ih/4)*4"), "-c:v".into(), "hap".into(), "-format".into(), "hap_alpha".into()]);
        if has_audio {
            args.extend(["-c:a".into(), "pcm_s16le".into()]);
        }
        args.push(mov.to_string_lossy().into());
        mov
    } else {
        args.extend(["-map".into(), "0:v:0".into(), "-map".into(), "0:a?".into(), "-vf".into(), format!("{scale},format=yuv420p"), "-c:v".into(), "libx264".into(), "-preset".into(), "veryfast".into(), "-crf".into(), "18".into(), "-g".into(), "12".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-ac".into(), "2".into(), "-movflags".into(), "+faststart".into(), out.to_string_lossy().into()]);
        out
    };
    let job = start_job(&core, "proxy", &rel, tools.ffmpeg.clone(), args, duration, out.clone(), dir.clone());
    Ok(Json(json!({ "job": job, "out": out.strip_prefix(&dir)?.to_string_lossy().replace('\\', "/") })))
}

/// Runs FFmpeg in the background, following its progress (`-progress pipe:1`).
fn start_job(core: &CoreRef, kind: &str, path: &str, ffmpeg: PathBuf, args: Vec<String>, duration: f64, out: PathBuf, dir: PathBuf) -> String {
    let id = util::random_id(10);
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    core.films.jobs.lock().insert(id.clone(), Job {
        id: id.clone(), kind: kind.into(), path: path.into(), progress: 0.0, status: "running".into(), error: String::new(),
        result: Value::Null, started: util::unix_ms(), cancel: cancel.clone(),
    });
    let core2 = core.clone();
    let id2 = id.clone();
    tokio::spawn(async move {
        let set = |f: &dyn Fn(&mut Job)| {
            if let Some(j) = core2.films.jobs.lock().get_mut(&id2) {
                f(j);
            }
        };
        let child = Command::new(&ffmpeg).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true).spawn();
        let mut child = match child {
            Ok(c) => c,
            Err(e) => return set(&|j| { j.status = "failed".into(); j.error = e.to_string(); }),
        };
        let mut lines = tokio::io::BufReader::new(child.stdout.take().unwrap()).lines();
        let mut stderr = child.stderr.take().unwrap();
        let errs = tokio::spawn(async move {
            let mut t = String::new();
            let _ = stderr.read_to_string(&mut t).await;
            t
        });
        while let Ok(Some(line)) = lines.next_line().await {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = child.kill().await;
                break;
            }
            if let Some(v) = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms=")) {
                if let Ok(us) = v.trim().parse::<f64>() {
                    if duration > 0.0 {
                        let p = (us / 1e6 / duration).clamp(0.0, 1.0);
                        set(&|j| j.progress = p);
                    }
                }
            }
        }
        let status = child.wait().await;
        let text = errs.await.unwrap_or_default();
        if cancel.load(std::sync::atomic::Ordering::Relaxed) {
            let _ = std::fs::remove_file(&out);
            return set(&|j| j.status = "cancelled".into());
        }
        match status {
            Ok(s) if s.success() && out.exists() => {
                let rel = out.strip_prefix(&dir).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                let sha = util::sha256_file(&out).unwrap_or_default();
                set(&|j| { j.status = "done".into(); j.progress = 1.0; j.result = json!({ "path": rel, "size": size, "sha256": sha }); });
            }
            _ => {
                let _ = std::fs::remove_file(&out);
                let msg = text.lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("FFmpeg stopped").to_string();
                set(&|j| { j.status = "failed".into(); j.error = msg.clone(); });
            }
        }
    });
    id
}

async fn jobs(State(core): State<CoreRef>) -> ApiResult {
    let mut list: Vec<Value> = core.films.jobs.lock().values().map(Job::view).collect();
    list.sort_by_key(|j| j["id"].as_str().unwrap_or("").to_string());
    Ok(Json(json!({ "jobs": list })))
}

async fn cancel_job(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    if let Some(j) = core.films.jobs.lock().get(s(&b, "job")) {
        j.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    Ok(Json(json!({ "ok": true })))
}

/// Serves a file with range support (previews of files on this computer, cached files).
pub(crate) async fn serve(file: PathBuf, req: Request) -> Response {
    if !file.is_file() {
        return (StatusCode::NOT_FOUND, Body::from("not found")).into_response();
    }
    crate::server::serve_path(file, req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_sensible_key_settings() {
        let v = json!({ "play": ["Space", "Ctrl+P"], "": ["X"], "odd": "Space", "long": ["a".repeat(41), "B"] });
        let k = clean_keys(v.as_object().unwrap());
        assert_eq!(k.get("play").unwrap(), &json!(["Space", "Ctrl+P"]));
        assert!(!k.contains_key("") && !k.contains_key("odd"));
        assert_eq!(k.get("long").unwrap(), &json!(["B"]));
    }

    #[test]
    fn reads_encoder_lists_and_probes() {
        let text = "Encoders:\n V..... = Video\n ------\n V....D libx264              libx264 H.264\n A....D aac                  AAC (Advanced Audio Coding)\n VFS... prores_ks            Apple ProRes\n";
        assert_eq!(parse_encoders(text), vec!["libx264", "aac", "prores_ks"]);
        let p: Value = serde_json::from_str(r#"{
          "streams": [
            {"codec_type":"video","codec_name":"prores","profile":"HQ","width":1920,"height":1080,"avg_frame_rate":"24000/1001","pix_fmt":"yuv422p10le","color_transfer":"bt709","tags":{"timecode":"01:00:00:00"}},
            {"codec_type":"audio","codec_name":"pcm_s24le","channels":2,"channel_layout":"stereo","sample_rate":"48000","bits_per_raw_sample":"24"},
            {"codec_type":"data","tags":{"timecode":"01:00:00:00"}}
          ],
          "format": {"format_name":"mov,mp4,m4a,3gp,3g2,mj2","duration":"12.512","size":"1000","bit_rate":"640"}
        }"#).unwrap();
        let m = summarise_probe(&p);
        assert_eq!(m["video"]["codec"], "prores");
        assert!((m["video"]["fps"].as_f64().unwrap() - 23.976).abs() < 0.001);
        assert_eq!(m["video"]["depth"], 10);
        assert_eq!(m["audio"]["channels"], 2);
        assert_eq!(m["timecode"], "01:00:00:00");
        assert_eq!(m["duration"], 12.512);
    }
}
