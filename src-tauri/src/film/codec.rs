//! Exact frames in, finished files out. A decode session streams the original frames of a file (at the
//! timeline's rate, from a point, at a speed) as raw RGBA for renders; an encode session takes the
//! rendered frames (raw RGBA, 8 or 16 bits) and the mixed sound (32-bit float) and writes the file
//! FFmpeg makes of them: H.264, H.265, AV1, VP9, ProRes, DNxHR, FFV1, HAP, picture sequences or sound.

use super::{exhibit_dir, media_path, need_tools, Tools};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, f, s};
use anyhow::{anyhow, bail, Context, Result};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

#[derive(Default)]
pub struct Sessions {
    decoders: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Decoder>>>>,
    encoders: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Encoder>>>>,
}

pub struct Decoder {
    child: Child,
    out: ChildStdout,
    frame: usize,
    used: std::time::Instant,
}

pub struct Encoder {
    tools: Arc<Tools>,
    settings: Value,
    width: u32,
    height: u32,
    fps: String,
    depth: u32,
    temp: PathBuf,
    audio: Option<(u32, u32)>,
    audio_file: PathBuf,
    subs_file: Option<PathBuf>,
    out: PathBuf,
    /// Sequences: the folder they go into.
    folder: Option<PathBuf>,
    into_media: bool,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    stderr: Option<tokio::task::JoinHandle<String>>,
    frames: u64,
    used: std::time::Instant,
}

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/film/decode/open", post(decode_open))
        .route("/api/film/decode/read", get(decode_read))
        .route("/api/film/decode/close", post(decode_close))
        .route("/api/film/encode/open", post(encode_open))
        .route("/api/film/encode/audio", post(encode_audio).layer(axum::extract::DefaultBodyLimit::max(512 << 20)))
        .route("/api/film/encode/frame", post(encode_frame).layer(axum::extract::DefaultBodyLimit::max(1 << 30)))
        .route("/api/film/encode/finish", post(encode_finish))
        .route("/api/film/encode/cancel", post(encode_cancel))
}

/// "24000/1001" for 23.976, "25/1" for 25 …
pub fn rational(fps: f64) -> String {
    let n = fps.round();
    if (fps - n).abs() > 0.001 && (fps - n * 1000.0 / 1001.0).abs() < 0.01 {
        format!("{}/1001", n as u64 * 1000)
    } else if (fps - n).abs() < 0.001 {
        format!("{}/1", n as u64)
    } else {
        format!("{}/1000", (fps * 1000.0).round() as u64)
    }
}

/// Hardware encoders FFmpeg was built with (whether this computer has the hardware is found when used).
pub fn hardware_encoders(encoders: &[String]) -> Vec<String> {
    let hw = ["nvenc", "qsv", "vaapi", "videotoolbox", "amf", "mf", "v4l2m2m"];
    encoders
        .iter()
        .filter(|e| (e.starts_with("h264_") || e.starts_with("hevc_") || e.starts_with("av1_") || e.starts_with("prores_")) && hw.iter().any(|h| e.ends_with(h)))
        .cloned()
        .collect()
}

fn quality_of(v: &Value) -> (String, Option<u64>) {
    match v.get("quality") {
        Some(Value::Number(n)) => ("bitrate".into(), n.as_f64().map(|x| x.max(100.0) as u64)),
        Some(Value::String(t)) => (t.clone(), None),
        _ => ("high".into(), None),
    }
}

/// The file extension for a render format.
pub fn extension(format: &str) -> &str {
    match format {
        "mp4" | "mov" | "mkv" | "webm" | "mxf" | "wav" | "mp3" | "flac" | "m4a" | "png" | "tiff" | "dpx" | "exr" => format,
        "jpeg" => "jpg",
        _ => "mp4",
    }
}

pub fn is_sequence(format: &str) -> bool {
    matches!(format, "png" | "tiff" | "jpeg" | "dpx" | "exr")
}

pub fn is_audio_only(format: &str) -> bool {
    matches!(format, "wav" | "mp3" | "flac" | "m4a")
}

/// FFmpeg arguments for the picture of a render (after the inputs), from its settings and the encoders there are.
pub fn video_args(st: &Value, encoders: &[String]) -> Result<Vec<String>> {
    let has = |e: &str| encoders.iter().any(|x| x == e);
    let codec = s(st, "codec");
    let format = s(st, "format");
    let depth = f(st, "bitDepth", 8.0) as u32;
    let (q, rate) = quality_of(st);
    let encoder = s(st, "encoder");
    let a = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<String>>();
    let crf = |best: u32, high: u32, medium: u32, low: u32| match q.as_str() { "best" => best, "medium" => medium, "low" => low, _ => high };
    let rate_or_crf = |flag: &str, best: u32, high: u32, medium: u32, low: u32| -> Vec<String> {
        match rate {
            Some(k) => vec!["-b:v".into(), format!("{k}k"), "-maxrate".into(), format!("{}k", k * 3 / 2), "-bufsize".into(), format!("{}k", k * 2)],
            None => vec![flag.into(), crf(best, high, medium, low).to_string()],
        }
    };
    let tags709 = a(&["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]);
    // A hardware encoder when one is asked for by name (or 'auto' found one that works: the Studio passes its name).
    let hw = (!encoder.is_empty() && encoder != "auto" && encoder != "software" && has(encoder)).then(|| encoder.to_string());
    let mut v: Vec<String> = Vec::new();
    match codec {
        "h264" => {
            if let Some(e) = hw.filter(|e| e.starts_with("h264_")) {
                v.extend(a(&["-c:v", &e]));
                v.extend(match rate { Some(k) => a(&["-b:v", &format!("{k}k")]), None => a(&["-b:v", match q.as_str() { "best" => "40M", "medium" => "12M", "low" => "6M", _ => "24M" }]) });
                v.extend(a(&["-pix_fmt", if e.ends_with("vaapi") { "nv12" } else { "yuv420p" }]));
            } else {
                if !has("libx264") {
                    bail!("this FFmpeg has no H.264 encoder (libx264)");
                }
                let preset = match q.as_str() { "best" => "slow", "medium" => "fast", "low" => "veryfast", _ => "medium" };
                v.extend(a(&["-c:v", "libx264", "-preset", preset]));
                v.extend(rate_or_crf("-crf", 14, 18, 23, 28));
                v.extend(a(&["-pix_fmt", if depth >= 10 { "yuv420p10le" } else { "yuv420p" }]));
            }
        }
        "h265" => {
            if let Some(e) = hw.filter(|e| e.starts_with("hevc_")) {
                v.extend(a(&["-c:v", &e]));
                v.extend(match rate { Some(k) => a(&["-b:v", &format!("{k}k")]), None => a(&["-b:v", match q.as_str() { "best" => "30M", "medium" => "8M", "low" => "4M", _ => "16M" }]) });
                v.extend(a(&["-pix_fmt", if depth >= 10 { "p010le" } else if e.ends_with("vaapi") { "nv12" } else { "yuv420p" }]));
            } else {
                if !has("libx265") {
                    bail!("this FFmpeg has no H.265 encoder (libx265)");
                }
                let preset = match q.as_str() { "best" => "slow", "medium" => "fast", "low" => "veryfast", _ => "medium" };
                v.extend(a(&["-c:v", "libx265", "-preset", preset]));
                v.extend(rate_or_crf("-crf", 16, 20, 26, 30));
                v.extend(a(&["-pix_fmt", if depth >= 10 { "yuv420p10le" } else { "yuv420p" }]));
            }
            if matches!(format, "mp4" | "mov") {
                v.extend(a(&["-tag:v", "hvc1"]));
            }
        }
        "av1" => {
            if let Some(e) = hw.filter(|e| e.starts_with("av1_")) {
                v.extend(a(&["-c:v", &e]));
                v.extend(match rate { Some(k) => a(&["-b:v", &format!("{k}k")]), None => a(&["-b:v", match q.as_str() { "best" => "20M", "medium" => "6M", "low" => "3M", _ => "10M" }]) });
            } else if has("libsvtav1") {
                let preset = match q.as_str() { "best" => "4", "medium" => "8", "low" => "10", _ => "6" };
                v.extend(a(&["-c:v", "libsvtav1", "-preset", preset]));
                v.extend(rate_or_crf("-crf", 20, 28, 34, 40));
            } else if has("libaom-av1") {
                v.extend(a(&["-c:v", "libaom-av1", "-cpu-used", "6", "-row-mt", "1"]));
                v.extend(rate_or_crf("-crf", 20, 28, 34, 40));
                if rate.is_none() {
                    v.extend(a(&["-b:v", "0"]));
                }
            } else {
                bail!("this FFmpeg has no AV1 encoder");
            }
            v.extend(a(&["-pix_fmt", if depth >= 10 { "yuv420p10le" } else { "yuv420p" }]));
        }
        "vp9" => {
            if !has("libvpx-vp9") {
                bail!("this FFmpeg has no VP9 encoder (libvpx)");
            }
            v.extend(a(&["-c:v", "libvpx-vp9", "-row-mt", "1", "-deadline", "good", "-cpu-used", match q.as_str() { "best" => "1", "low" => "5", _ => "3" }]));
            v.extend(rate_or_crf("-crf", 15, 24, 32, 40));
            if rate.is_none() {
                v.extend(a(&["-b:v", "0"]));
            }
            v.extend(a(&["-pix_fmt", if depth >= 10 { "yuv420p10le" } else { "yuv420p" }]));
        }
        c if c.starts_with("prores") => {
            let (profile, pix) = match c {
                "prores-proxy" => ("0", "yuv422p10le"),
                "prores-lt" => ("1", "yuv422p10le"),
                "prores-422" => ("2", "yuv422p10le"),
                "prores-4444" => ("4", "yuva444p10le"),
                "prores-4444xq" => ("5", "yuva444p10le"),
                _ => ("3", "yuv422p10le"),
            };
            if let Some(e) = hw.filter(|e| e == "prores_videotoolbox") {
                v.extend(a(&["-c:v", &e, "-profile:v", profile]));
            } else {
                v.extend(a(&["-c:v", "prores_ks", "-profile:v", profile, "-vendor", "apl0"]));
            }
            v.extend(a(&["-pix_fmt", pix]));
        }
        c if c.starts_with("dnxhr") => {
            let (profile, pix) = match c {
                "dnxhr-lb" => ("dnxhr_lb", "yuv422p"),
                "dnxhr-sq" => ("dnxhr_sq", "yuv422p"),
                "dnxhr-hqx" => ("dnxhr_hqx", "yuv422p10le"),
                "dnxhr-444" => ("dnxhr_444", "yuv444p10le"),
                _ => ("dnxhr_hq", "yuv422p"),
            };
            v.extend(a(&["-c:v", "dnxhd", "-profile:v", profile, "-pix_fmt", pix]));
        }
        "ffv1" => v.extend(a(&["-c:v", "ffv1", "-level", "3", "-g", "1", "-slices", "16", "-slicecrc", "1", "-pix_fmt", if depth >= 10 { "yuva444p10le" } else { "yuva444p" }])),
        "hap" | "hap-alpha" | "hap-q" => {
            let fmt = match codec { "hap-alpha" => "hap_alpha", "hap-q" => "hap_q", _ => "hap" };
            v.extend(a(&["-c:v", "hap", "-format", fmt]));
        }
        "png" => v.extend(a(&["-c:v", "png", "-pix_fmt", if depth >= 16 { "rgba64be" } else { "rgba" }])),
        "tiff" => v.extend(a(&["-c:v", "tiff", "-pix_fmt", if depth >= 16 { "rgba64le" } else { "rgba" }, "-compression_algo", "deflate"])),
        "jpeg" => v.extend(a(&["-c:v", "mjpeg", "-q:v", match q.as_str() { "best" => "1", "medium" => "5", "low" => "8", _ => "2" }, "-pix_fmt", "yuvj444p"])),
        "dpx" => v.extend(a(&["-c:v", "dpx", "-pix_fmt", if depth >= 12 { "rgb48le" } else { "gbrp10le" }])),
        "exr" => v.extend(a(&["-c:v", "exr", "-pix_fmt", "gbrapf32le", "-compression", "3"])),
        other => bail!("unknown codec {other}"),
    }
    if !is_sequence(format) && !matches!(codec, "png" | "tiff" | "jpeg" | "dpx" | "exr") {
        v.extend(tags709);
    }
    Ok(v)
}

/// FFmpeg arguments for the sound of a render.
pub fn audio_args(st: &Value, format: &str) -> Vec<String> {
    let au = st.get("audio").cloned().unwrap_or(Value::Null);
    let rate = f(&au, "bitrate", 320.0) as u64;
    let codec = s(&au, "codec");
    let (c, extra): (&str, Vec<String>) = match (codec, format) {
        (_, "wav") => (if codec == "pcm24" { "pcm_s24le" } else { "pcm_s16le" }, vec![]),
        (_, "flac") => ("flac", vec![]),
        (_, "mp3") | ("mp3", _) => ("libmp3lame", vec!["-b:a".into(), format!("{}k", rate.min(320))]),
        ("opus", _) | (_, "webm") => ("libopus", vec!["-b:a".into(), format!("{rate}k")]),
        ("pcm16", _) => ("pcm_s16le", vec![]),
        ("pcm24", _) => ("pcm_s24le", vec![]),
        ("flac", _) => ("flac", vec![]),
        _ => ("aac", vec!["-b:a".into(), format!("{rate}k")]),
    };
    let mut v = vec!["-c:a".to_string(), c.to_string()];
    v.extend(extra);
    v.extend(["-ac".to_string(), (f(&au, "channels", 2.0) as u32).to_string()]);
    v
}

fn sweep(core: &CoreRef) {
    let idle = std::time::Duration::from_secs(180);
    core.films.sessions.decoders.lock().retain(|_, d| d.try_lock().map(|d| d.used.elapsed() < idle).unwrap_or(true));
    core.films.sessions.encoders.lock().retain(|_, e| e.try_lock().map(|e| e.used.elapsed() < idle).unwrap_or(true));
}

// ---------------------------------------------------------------- decoding originals

async fn decode_open(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    sweep(&core);
    let tools = need_tools(&core).await?;
    let p = media_path(&core, s(&b, "path"))?;
    let from = f(&b, "from", 0.0).max(0.0);
    let speed = f(&b, "speed", 1.0);
    if speed <= 0.0 {
        return Err(anyhow!("only forward speeds are decoded here").into());
    }
    let fps = rational(f(&b, "fps", 25.0));
    let (w, h) = (f(&b, "width", 0.0) as u32, f(&b, "height", 0.0) as u32);
    if w == 0 || h == 0 || w > 16384 || h > 16384 {
        return Err(anyhow!("give the size of the frames").into());
    }
    let deep = f(&b, "depth", 8.0) >= 16.0;
    let vf = format!("setpts=(PTS-STARTPTS)/{speed},fps={fps},scale={w}:{h}:flags=bicubic:out_range=full,format={}", if deep { "rgba64le" } else { "rgba" });
    let mut child = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-ss", &format!("{from:.6}"), "-i"]).arg(&p)
        .args(["-an", "-sn", "-vf", &vf, "-f", "rawvideo", "-"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
    let out = child.stdout.take().ok_or_else(|| anyhow!("no output"))?;
    let frame = (w * h * if deep { 8 } else { 4 }) as usize;
    let id = util::random_id(10);
    core.films.sessions.decoders.lock().insert(id.clone(), Arc::new(tokio::sync::Mutex::new(Decoder { child, out, frame, used: std::time::Instant::now() })));
    Ok(Json(json!({ "id": id, "frame": frame })))
}

type Q = Query<HashMap<String, String>>;

/// The next `n` frames (fewer at the end of the file: the header X-Frames says how many).
async fn decode_read(State(core): State<CoreRef>, q: Q) -> axum::response::Response {
    let id = q.get("id").cloned().unwrap_or_default();
    let n = q.get("n").and_then(|v| v.parse::<usize>().ok()).unwrap_or(1).clamp(1, 64);
    let Some(d) = core.films.sessions.decoders.lock().get(&id).cloned() else {
        return (axum::http::StatusCode::NOT_FOUND, "no such decoder").into_response();
    };
    let mut d = d.lock().await;
    d.used = std::time::Instant::now();
    let mut buf = vec![0u8; d.frame * n];
    let mut got = 0;
    while got < buf.len() {
        match d.out.read(&mut buf[got..]).await {
            Ok(0) | Err(_) => break,
            Ok(k) => got += k,
        }
    }
    let frames = got / d.frame;
    buf.truncate(frames * d.frame);
    ([(header::CONTENT_TYPE, "application/octet-stream".to_string()), (header::HeaderName::from_static("x-frames"), frames.to_string())], buf).into_response()
}

async fn decode_close(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let found = core.films.sessions.decoders.lock().remove(s(&b, "id"));
    if let Some(d) = found {
        let mut d = d.lock().await;
        let _ = d.child.kill().await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- encoding renders

/// Where a render goes: the exhibit's media (assets/renders/) or a folder chosen on this computer.
fn output_place(core: &CoreRef, st: &Value) -> Result<(PathBuf, Option<PathBuf>, bool)> {
    let format = s(st, "format");
    let name = util::safe_file_name(if s(st, "name").is_empty() { "Render" } else { s(st, "name") });
    let into_media = s(st, "where") != "folder";
    let base = if into_media {
        let d = exhibit_dir(core, true)?.join("assets").join("renders");
        std::fs::create_dir_all(&d)?;
        d
    } else {
        let d = PathBuf::from(s(st, "folder"));
        if !d.is_absolute() || !d.is_dir() {
            bail!("choose a folder for the render first");
        }
        d
    };
    if is_sequence(format) {
        let folder = crate::exhibit::unique(&base, &name);
        std::fs::create_dir_all(&folder)?;
        let out = folder.join(format!("{name}_%06d.{}", extension(format)));
        return Ok((out, Some(folder), into_media));
    }
    Ok((crate::exhibit::unique(&base, &format!("{name}.{}", extension(format))), None, into_media))
}

async fn encode_open(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    sweep(&core);
    let tools = need_tools(&core).await?;
    let st = b.get("settings").cloned().ok_or_else(|| anyhow!("no settings"))?;
    let format = s(&st, "format").to_string();
    let (w, h) = (f(&b, "width", 0.0) as u32, f(&b, "height", 0.0) as u32);
    if !is_audio_only(&format) {
        if w < 16 || h < 16 || w > 16384 || h > 16384 {
            return Err(anyhow!("bad frame size {w}×{h}").into());
        }
        // Check the settings before any frame is rendered.
        video_args(&st, &tools.encoders)?;
    }
    let (out, folder, into_media) = output_place(&core, &st)?;
    let temp = core.data_dir.join("film-renders").join(util::random_id(10));
    std::fs::create_dir_all(&temp)?;
    let audio = b.get("audio").filter(|a| !a.is_null()).map(|a| (f(a, "rate", 48000.0) as u32, f(a, "channels", 2.0) as u32));
    let subs_file = match s(&b, "subtitles") {
        "" => None,
        text => {
            let p = temp.join("subtitles.srt");
            std::fs::write(&p, text)?;
            Some(p)
        }
    };
    let id = util::random_id(10);
    let e = Encoder {
        tools, settings: st, width: w, height: h, fps: rational(f(&b, "fps", 25.0)), depth: if f(&b, "depth", 8.0) >= 16.0 { 16 } else { 8 },
        audio_file: temp.join("sound.f32"), temp, audio, subs_file, out: out.clone(), folder, into_media,
        child: None, stdin: None, stderr: None, frames: 0, used: std::time::Instant::now(),
    };
    core.films.sessions.encoders.lock().insert(id.clone(), Arc::new(tokio::sync::Mutex::new(e)));
    Ok(Json(json!({ "id": id, "out": out })))
}

fn encoder(core: &CoreRef, id: &str) -> Result<Arc<tokio::sync::Mutex<Encoder>>> {
    core.films.sessions.encoders.lock().get(id).cloned().ok_or_else(|| anyhow!("no such render"))
}

/// The mixed sound, 32-bit float interleaved; sent in parts (each appended), before the first frame.
async fn encode_audio(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    let e = encoder(&core, q.get("id").map(String::as_str).unwrap_or(""))?;
    let mut e = e.lock().await;
    e.used = std::time::Instant::now();
    if e.child.is_some() {
        return Err(anyhow!("send the sound before the frames").into());
    }
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&e.audio_file)?;
    file.write_all(&body)?;
    Ok(Json(json!({ "bytes": std::fs::metadata(&e.audio_file)?.len() })))
}

impl Encoder {
    fn args(&self) -> Result<Vec<String>> {
        let st = &self.settings;
        let format = s(st, "format");
        let audio_only = is_audio_only(format);
        let mut v: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y"].iter().map(|x| x.to_string()).collect();
        let mut inputs = 0;
        let mut maps: Vec<String> = Vec::new();
        if !audio_only {
            v.extend(["-f", "rawvideo", "-pix_fmt", if self.depth == 16 { "rgba64le" } else { "rgba" }].iter().map(|x| x.to_string()));
            v.extend(["-s".into(), format!("{}x{}", self.width, self.height), "-framerate".into(), self.fps.clone(), "-i".into(), "-".into()]);
            maps.extend(["-map".into(), format!("{inputs}:v")]);
            inputs += 1;
        }
        let with_audio = self.audio.is_some() && self.audio_file.exists() && !is_sequence(format);
        if with_audio {
            let (rate, ch) = self.audio.unwrap();
            v.extend(["-f".into(), "f32le".into(), "-ar".into(), rate.to_string(), "-ac".into(), ch.to_string(), "-i".into(), self.audio_file.to_string_lossy().to_string()]);
            maps.extend(["-map".into(), format!("{inputs}:a")]);
            inputs += 1;
        } else if audio_only {
            bail!("there is no sound to render");
        }
        let embed = s(st, "subtitles") == "embed" && matches!(format, "mp4" | "mov" | "mkv" | "webm");
        if let (true, Some(sf)) = (embed, &self.subs_file) {
            v.extend(["-i".into(), sf.to_string_lossy().to_string()]);
            maps.extend(["-map".into(), format!("{inputs}:s")]);
        }
        v.extend(maps);
        if !audio_only {
            // The renderer gives full-range RGB in the Rec. 709 colours; FFmpeg makes video-range YUV of it.
            let yuv = !is_sequence(format) && !matches!(s(st, "codec"), "png" | "tiff" | "exr" | "dpx");
            if yuv {
                v.extend(["-vf".into(), "scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=bicubic+accurate_rnd+full_chroma_int".into()]);
            }
            v.extend(video_args(st, &self.tools.encoders)?);
        }
        if with_audio {
            v.extend(audio_args(st, format));
        }
        if embed && self.subs_file.is_some() {
            v.extend(["-c:s".into(), match format { "mkv" => "srt", "webm" => "webvtt", _ => "mov_text" }.into()]);
            if let Some(l) = st.get("subtitleLang").and_then(Value::as_str) {
                v.extend(["-metadata:s:s:0".into(), format!("language={l}")]);
            }
        }
        if matches!(format, "mp4" | "mov" | "m4a") {
            v.extend(["-movflags".into(), "+faststart".into()]);
        }
        if !s(st, "name").is_empty() {
            v.extend(["-metadata".into(), format!("title={}", s(st, "name"))]);
        }
        v.push(self.out.to_string_lossy().to_string());
        Ok(v)
    }

    async fn start(&mut self) -> Result<()> {
        let args = self.args()?;
        let mut child = Command::new(&self.tools.ffmpeg).args(&args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true).spawn().context("could not start FFmpeg")?;
        self.stdin = child.stdin.take();
        let mut err = child.stderr.take().unwrap();
        self.stderr = Some(tokio::spawn(async move {
            let mut t = String::new();
            let _ = err.read_to_string(&mut t).await;
            t
        }));
        self.child = Some(child);
        Ok(())
    }

    async fn failure(&mut self) -> String {
        match self.stderr.take() {
            Some(h) => h.await.unwrap_or_default().lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("FFmpeg stopped").to_string(),
            None => "FFmpeg stopped".into(),
        }
    }
}

async fn encode_frame(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    let e = encoder(&core, q.get("id").map(String::as_str).unwrap_or(""))?;
    let mut e = e.lock().await;
    e.used = std::time::Instant::now();
    let size = (e.width * e.height * if e.depth == 16 { 8 } else { 4 }) as usize;
    if size == 0 || body.len() % size != 0 {
        return Err(anyhow!("frames must be {size} bytes each (got {})", body.len()).into());
    }
    if e.child.is_none() {
        e.start().await?;
    }
    let n = body.len() / size;
    let stdin = e.stdin.as_mut().ok_or_else(|| anyhow!("the render has finished"))?;
    if let Err(err) = stdin.write_all(&body).await {
        let msg = e.failure().await;
        return Err(anyhow!("FFmpeg stopped: {msg} ({err})").into());
    }
    e.frames += n as u64;
    Ok(Json(json!({ "frames": e.frames })))
}

async fn encode_finish(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id").to_string();
    let e = encoder(&core, &id)?;
    let mut e = e.lock().await;
    if e.child.is_none() {
        // Sound only: nothing was sent as frames.
        e.start().await?;
    }
    drop(e.stdin.take());
    let status = e.child.as_mut().unwrap().wait().await?;
    let errors = e.failure().await;
    core.films.sessions.encoders.lock().remove(&id);
    if !status.success() {
        let _ = std::fs::remove_dir_all(&e.temp);
        let _ = std::fs::remove_file(&e.out);
        return Err(anyhow!("the render failed: {errors}").into());
    }
    let mut result = json!({ "frames": e.frames });
    // Subtitles as a side file beside the render (the text came as SRT or WebVTT, as asked).
    let side = s(&e.settings, "subtitles");
    if matches!(side, "srt" | "vtt") && e.folder.is_none() {
        if let Some(sf) = &e.subs_file {
            if let Ok(text) = std::fs::read_to_string(sf) {
                result["subtitles"] = json!(side_file(&e.out, side, &text)?);
            }
        }
    }
    let _ = std::fs::remove_dir_all(&e.temp);
    if let Some(folder) = &e.folder {
        result["folder"] = json!(folder);
        return Ok(Json(result));
    }
    result["path"] = json!(e.out);
    if e.into_media {
        let dir = exhibit_dir(&core, false)?;
        let rel = e.out.strip_prefix(&dir)?.to_string_lossy().replace('\\', "/");
        let mut asset = json!({
            "name": e.out.file_name().map(|x| x.to_string_lossy().to_string()), "path": rel,
            "kind": if is_audio_only(s(&e.settings, "format")) { "audio" } else { "video" },
            "sha256": util::sha256_file(&e.out)?, "size": std::fs::metadata(&e.out)?.len(),
        });
        super::browse::describe_media(&core, &dir, &mut asset).await;
        result["asset"] = asset;
    }
    Ok(Json(result))
}

async fn encode_cancel(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let found = core.films.sessions.encoders.lock().remove(s(&b, "id"));
    if let Some(e) = found {
        let mut e = e.lock().await;
        drop(e.stdin.take());
        if let Some(c) = e.child.as_mut() {
            let _ = c.kill().await;
        }
        let _ = std::fs::remove_dir_all(&e.temp);
        if let Some(folder) = &e.folder {
            let _ = std::fs::remove_dir_all(folder);
        } else {
            let _ = std::fs::remove_file(&e.out);
        }
    }
    Ok(Json(json!({ "ok": true })))
}

/// Writes a side file (subtitles beside a render).
pub fn side_file(out: &Path, ext: &str, text: &str) -> Result<PathBuf> {
    let p = out.with_extension(ext);
    std::fs::write(&p, text)?;
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enc() -> Vec<String> {
        ["libx264", "libx265", "libsvtav1", "libvpx-vp9", "prores_ks", "dnxhd", "ffv1", "hap", "png", "tiff", "mjpeg", "dpx", "exr", "aac", "libopus", "h264_nvenc", "hevc_vaapi"].iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn makes_codec_arguments() {
        assert_eq!(rational(23.976), "24000/1001");
        assert_eq!(rational(29.97), "30000/1001");
        assert_eq!(rational(25.0), "25/1");
        let st = json!({ "codec": "h264", "format": "mp4", "quality": "high", "bitDepth": 8, "encoder": "auto" });
        let v = video_args(&st, &enc()).unwrap().join(" ");
        assert!(v.contains("-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p"), "{v}");
        let st = json!({ "codec": "h264", "format": "mp4", "quality": 8000, "encoder": "h264_nvenc" });
        assert!(video_args(&st, &enc()).unwrap().join(" ").contains("-c:v h264_nvenc -b:v 8000k"));
        let st = json!({ "codec": "prores-hq", "format": "mov" });
        assert!(video_args(&st, &enc()).unwrap().join(" ").contains("prores_ks -profile:v 3 -vendor apl0 -pix_fmt yuv422p10le"));
        let st = json!({ "codec": "dnxhr-hqx", "format": "mxf" });
        assert!(video_args(&st, &enc()).unwrap().join(" ").contains("-profile:v dnxhr_hqx -pix_fmt yuv422p10le"));
        let st = json!({ "codec": "h265", "format": "mov", "bitDepth": 10 });
        let v = video_args(&st, &enc()).unwrap().join(" ");
        assert!(v.contains("yuv420p10le") && v.contains("-tag:v hvc1"));
        assert!(video_args(&json!({ "codec": "av1" }), &["libx264".into()]).is_err());
        assert_eq!(audio_args(&json!({ "audio": { "codec": "aac", "bitrate": 256, "channels": 2 } }), "mp4").join(" "), "-c:a aac -b:a 256k -ac 2");
        assert_eq!(audio_args(&json!({ "audio": { "codec": "aac" } }), "wav")[1], "pcm_s16le");
        assert_eq!(hardware_encoders(&enc()), vec!["h264_nvenc", "hevc_vaapi"]);
    }
}
