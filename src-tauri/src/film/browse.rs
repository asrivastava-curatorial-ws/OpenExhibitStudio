//! The Media page's view of this computer: places (home, videos, pictures, drives), folders with
//! their media files (numbered pictures shown as one sequence), previews of files before they are
//! brought in, and bringing them in (copied into the exhibit's media, described by FFmpeg).

use super::{media_path, need_tools, probe_file, serve};
use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Query, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/film/fs/places", get(places))
        .route("/api/film/fs/list", get(list))
        .route("/api/film/fs/file", get(file))
        .route("/api/film/fs/import", post(import))
}

/// File kinds the Media page shows (and may preview): pictures, video, sound, subtitles, LUTs, timelines.
pub fn media_kind(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "bmp" | "tif" | "tiff" | "dpx" | "exr" | "tga" | "jxl" | "heic" | "heif" | "psd" | "dng" => "image",
        "mp4" | "m4v" | "webm" | "mov" | "mkv" | "ogv" | "mxf" | "avi" | "mts" | "m2ts" | "ts" | "mpg" | "mpeg" | "wmv" | "flv" | "3gp" | "dv" | "y4m" | "braw" | "r3d" => "video",
        "mp3" | "wav" | "ogg" | "oga" | "m4a" | "aac" | "flac" | "opus" | "aif" | "aiff" | "wma" | "ac3" | "eac3" | "caf" | "w64" => "audio",
        "srt" | "vtt" => "subtitles",
        "cube" | "3dl" => "lut",
        "edl" | "xml" | "fcpxml" | "otio" => "timeline",
        _ => return None,
    })
}

/// A file the Media page may read: an absolute path to an existing media file.
pub fn allowed_file(path: &str) -> Result<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || path.contains('\0') {
        bail!("not a full path: {path}");
    }
    if !p.is_file() {
        bail!("no such file: {path}");
    }
    if media_kind(&p.to_string_lossy()).is_none() {
        bail!("not a media file: {path}");
    }
    Ok(p)
}

fn place(name: &str, p: Option<PathBuf>, kind: &str) -> Option<Value> {
    let p = p?;
    p.is_dir().then(|| json!({ "name": name, "path": p, "kind": kind }))
}

async fn places(State(core): State<CoreRef>) -> ApiResult {
    let mut out: Vec<Value> = [
        place("Home", dirs::home_dir(), "home"),
        place("Desktop", dirs::desktop_dir(), "folder"),
        place("Videos", dirs::video_dir(), "folder"),
        place("Pictures", dirs::picture_dir(), "folder"),
        place("Music", dirs::audio_dir(), "folder"),
        place("Documents", dirs::document_dir(), "folder"),
        place("Downloads", dirs::download_dir(), "folder"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if let Ok(d) = super::exhibit_dir(&core, false) {
        out.insert(0, json!({ "name": "This exhibit's media", "path": d.join("assets"), "kind": "exhibit" }));
    }
    // Drives: lettered drives on Windows, mounted volumes elsewhere.
    if cfg!(windows) {
        for c in b'A'..=b'Z' {
            let p = PathBuf::from(format!("{}:\\", c as char));
            if p.exists() {
                out.push(json!({ "name": format!("{}:", c as char), "path": p, "kind": "drive" }));
            }
        }
    } else {
        let user = std::env::var("USER").unwrap_or_default();
        let mut roots = vec![PathBuf::from("/Volumes"), PathBuf::from("/mnt")];
        if !user.is_empty() {
            roots.push(PathBuf::from("/media").join(&user));
            roots.push(PathBuf::from("/run/media").join(&user));
        }
        for r in roots {
            if let Ok(rd) = std::fs::read_dir(&r) {
                for e in rd.flatten() {
                    if e.path().is_dir() {
                        out.push(json!({ "name": e.file_name().to_string_lossy(), "path": e.path(), "kind": "drive" }));
                    }
                }
            }
        }
        out.push(json!({ "name": "Computer", "path": "/", "kind": "drive" }));
    }
    Ok(Json(json!({ "places": out })))
}

/// Splits "shot_0012.dpx" into ("shot_", 12, digits 4, ".dpx").
pub fn numbered(name: &str) -> Option<(String, u64, usize, String)> {
    let (stem, ext) = match name.rfind('.') {
        Some(i) => (&name[..i], &name[i..]),
        None => (name, ""),
    };
    let digits = stem.chars().rev().take_while(|c| c.is_ascii_digit()).count();
    if digits < 2 {
        return None;
    }
    let (head, num) = stem.split_at(stem.len() - digits);
    Some((head.to_string(), num.parse().ok()?, digits, ext.to_string()))
}

/// Folder listing: folders, then media files; numbered pictures of one kind become one sequence entry.
pub fn list_folder(dir: &Path, hidden: bool) -> Result<Value> {
    let rd = std::fs::read_dir(dir).map_err(|e| anyhow!("{}: {e}", dir.display()))?;
    let mut folders = Vec::new();
    let mut files = Vec::new();
    let mut seqs: BTreeMap<(String, usize, String), Vec<(u64, PathBuf, u64)>> = BTreeMap::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !hidden && name.starts_with('.') {
            continue;
        }
        let p = e.path();
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() {
            folders.push(json!({ "name": name, "path": p, "dir": true }));
            continue;
        }
        let Some(kind) = media_kind(&name) else { continue };
        if kind == "image" {
            if let Some((head, n, digits, ext)) = numbered(&name) {
                seqs.entry((head, digits, ext)).or_default().push((n, p, m.len()));
                continue;
            }
        }
        let modified = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        files.push(json!({ "name": name, "path": p, "kind": kind, "size": m.len(), "modified": modified }));
    }
    for ((head, digits, ext), mut frames) in seqs {
        frames.sort_by_key(|x| x.0);
        if frames.len() < 3 {
            // Two numbered pictures are just pictures.
            for (_, p, size) in frames {
                files.push(json!({ "name": p.file_name().map(|x| x.to_string_lossy().to_string()), "path": p, "kind": "image", "size": size }));
            }
            continue;
        }
        let first = frames[0].0;
        let last = frames[frames.len() - 1].0;
        let size: u64 = frames.iter().map(|x| x.2).sum();
        let pattern = dir.join(format!("{head}%0{digits}d{ext}"));
        files.push(json!({
            "name": format!("{head}[{first:0digits$}-{last:0digits$}]{ext}"), "path": frames[0].1, "kind": "sequence",
            "pattern": pattern, "first": first, "count": frames.len(), "gaps": (last - first + 1) as usize != frames.len(), "size": size,
        }));
    }
    folders.sort_by_key(|v| s(v, "name").to_lowercase());
    files.sort_by_key(|v| s(v, "name").to_lowercase());
    Ok(json!({ "path": dir, "parent": dir.parent(), "folders": folders, "files": files }))
}

type Q = Query<HashMap<String, String>>;

async fn list(q: Q) -> ApiResult {
    let path = q.get("path").cloned().unwrap_or_default();
    let p = PathBuf::from(&path);
    if !p.is_absolute() {
        return Err(anyhow!("not a full path: {path}").into());
    }
    Ok(Json(list_folder(&p, q.get("hidden").map(|v| v == "1").unwrap_or(false))?))
}

async fn file(q: Q, req: Request) -> Response {
    match allowed_file(q.get("path").map(String::as_str).unwrap_or("")) {
        Ok(p) => serve(p, req).await,
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

/// Brings files in: each is copied into the exhibit's media and described (size, length, rate, codec …).
/// A picture sequence becomes one movie (ProRes 4444, keeping transparency) at the given rate.
async fn import(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let dir = super::exhibit_dir(&core, true)?;
    let mut out = Vec::new();
    for item in util::arr(&b, "items") {
        let res = async {
            if s(item, "kind") == "sequence" {
                return import_sequence(&core, &dir, item, util::f(&b, "fps", 25.0)).await;
            }
            let src = allowed_file(s(item, "path"))?;
            let mut a = crate::exhibit::import_asset(&dir, &src)?;
            describe_media(&core, &dir, &mut a).await;
            anyhow::Ok(a)
        }
        .await;
        out.push(res.unwrap_or_else(|e| json!({ "error": format!("{}: {e:#}", s(item, "path")) })));
    }
    Ok(Json(json!({ "assets": out })))
}

/// Adds what FFmpeg finds to an imported asset (size, length, rate, codec, timecode).
pub async fn describe_media(core: &CoreRef, dir: &Path, a: &mut Value) {
    let kind = s(a, "kind").to_string();
    if !matches!(kind.as_str(), "video" | "audio" | "image") {
        return;
    }
    let Some(p) = util::safe_join(dir, s(a, "path")) else { return };
    let Ok(m) = probe_file(core, &p).await else { return };
    if let Some(v) = m.get("video") {
        a["width"] = v["width"].clone();
        a["height"] = v["height"].clone();
        if kind == "video" {
            a["fps"] = v["fps"].clone();
        }
    }
    if kind != "image" {
        if let Some(d) = m.get("duration").and_then(Value::as_f64).filter(|d| *d > 0.0) {
            a["duration"] = json!(d);
        }
    }
    a["media"] = m;
}

async fn import_sequence(core: &CoreRef, dir: &Path, item: &Value, fps: f64) -> Result<Value> {
    let tools = need_tools(core).await?;
    let pattern = s(item, "pattern");
    let first = util::f(item, "first", 0.0) as u64;
    let parent = Path::new(pattern).parent().ok_or_else(|| anyhow!("bad sequence"))?;
    if !parent.is_dir() {
        bail!("no such folder: {}", parent.display());
    }
    let stem = Path::new(s(item, "name")).file_stem().and_then(|x| x.to_str()).unwrap_or("sequence").split('[').next().unwrap_or("sequence").trim_end_matches(['_', '-', '.', ' ']).to_string();
    let assets = dir.join("assets");
    std::fs::create_dir_all(&assets)?;
    let out = crate::exhibit::unique(&assets, &format!("{}.mov", util::safe_file_name(if stem.is_empty() { "sequence" } else { &stem })));
    let rate = super::codec::rational(fps);
    let status = Command::new(&tools.ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-framerate", &rate, "-start_number", &first.to_string(), "-i", pattern])
        .args(["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"]).arg(&out)
        .stdin(Stdio::null()).output().await?;
    if !status.status.success() {
        let _ = std::fs::remove_file(&out);
        bail!("{}", String::from_utf8_lossy(&status.stderr).lines().last().unwrap_or("could not join the pictures"));
    }
    let rel = out.strip_prefix(dir)?.to_string_lossy().replace('\\', "/");
    let mut a = json!({
        "name": out.file_name().map(|x| x.to_string_lossy().to_string()), "path": rel, "kind": "video",
        "sha256": util::sha256_file(&out)?, "size": std::fs::metadata(&out)?.len(),
    });
    describe_media(core, dir, &mut a).await;
    Ok(a)
}

/// The media file of the exhibit for a path (re-exported for other modules).
#[allow(dead_code)]
pub fn exhibit_media(core: &CoreRef, rel: &str) -> Result<PathBuf> {
    media_path(core, rel)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_folders_with_sequences() {
        let t = tempfile::tempdir().unwrap();
        for i in 1..=4 {
            std::fs::write(t.path().join(format!("shot_{i:04}.dpx")), b"x").unwrap();
        }
        std::fs::write(t.path().join("a_01.png"), b"x").unwrap();
        std::fs::write(t.path().join("a_02.png"), b"x").unwrap();
        std::fs::write(t.path().join("talk.mov"), b"x").unwrap();
        std::fs::write(t.path().join("notes.txt"), b"x").unwrap();
        std::fs::write(t.path().join(".hidden.mov"), b"x").unwrap();
        std::fs::create_dir(t.path().join("Day 2")).unwrap();
        let v = list_folder(t.path(), false).unwrap();
        let names: Vec<&str> = v["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["a_01.png", "a_02.png", "shot_[0001-0004].dpx", "talk.mov"]);
        let seq = v["files"].as_array().unwrap().iter().find(|f| f["kind"] == "sequence").unwrap();
        assert_eq!(seq["count"], 4);
        assert!(seq["pattern"].as_str().unwrap().ends_with("shot_%04d.dpx"));
        assert_eq!(v["folders"][0]["name"], "Day 2");
        assert_eq!(numbered("clip.0100.exr"), Some(("clip.".into(), 100, 4, ".exr".into())));
        assert!(allowed_file(&t.path().join("notes.txt").to_string_lossy()).is_err());
        assert!(allowed_file("relative.mov").is_err());
        assert!(allowed_file(&t.path().join("talk.mov").to_string_lossy()).is_ok());
    }
}
