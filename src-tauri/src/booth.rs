//! Green-screen captures: the booth page uploads each photo or video, visitors download it by QR
//! code over the local network, and files are deleted after the exhibit's keep time.

use crate::core::CoreRef;
use crate::server::{ApiResult, Q};
use crate::session::Event;
use crate::util;
use axum::body::Bytes;
use axum::extract::{Path as AxPath, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

pub struct Booth {
    dir: PathBuf,
    items: Mutex<HashMap<String, Capture>>,
}

#[derive(Clone)]
struct Capture {
    file: PathBuf,
    mime: String,
    kind: String,
    expires: u64,
}

impl Booth {
    pub fn new(dir: PathBuf) -> Booth {
        // Files from an earlier run are not reachable any more (codes are kept in memory only).
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        Booth { dir, items: Mutex::new(HashMap::new()) }
    }

    fn sweep(&self) {
        let now = util::unix_ms();
        self.items.lock().retain(|_, c| {
            let keep = c.expires > now;
            if !keep {
                let _ = std::fs::remove_file(&c.file);
            }
            keep
        });
    }

    pub fn clear(&self) {
        for (_, c) in self.items.lock().drain() {
            let _ = std::fs::remove_file(c.file);
        }
    }
}

pub fn start(core: &CoreRef) {
    let core = core.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(20)).await;
            core.booth.sweep();
        }
    });
}

pub fn admin_routes() -> Router<CoreRef> {
    Router::new().route("/api/booth/capture", post(capture)).route("/api/booth/clear", post(clear)).route("/api/booth/list", get(list))
}

async fn list(State(core): State<CoreRef>) -> ApiResult {
    let base = public_base(&core);
    let now = util::unix_ms();
    let mut items: Vec<(String, Capture)> = core.booth.items.lock().iter().filter(|(_, c)| c.expires > now).map(|(k, c)| (k.clone(), c.clone())).collect();
    items.sort_by(|a, b| b.1.expires.cmp(&a.1.expires));
    Ok(Json(json!({ "items": items.iter().take(200).map(|(code, c)| json!({ "code": code, "kind": c.kind, "mime": c.mime, "expires": c.expires, "file": format!("/d/{code}/file"), "url": format!("{base}/d/{code}") })).collect::<Vec<_>>() })))
}

pub fn public_routes() -> Router<CoreRef> {
    Router::new().route("/api/booth/item/{code}", get(item)).route("/d/{code}/file", get(file))
}

/// The address phones should use to reach this computer.
pub fn public_base(core: &CoreRef) -> String {
    let ip = util::lan_addresses().first().cloned().unwrap_or_else(|| "127.0.0.1".into());
    format!("http://{}:{}", ip, core.port())
}

async fn capture(State(core): State<CoreRef>, q: Q, body: Bytes) -> ApiResult {
    if body.is_empty() || body.len() > 400 << 20 {
        fail!("capture is empty or too large");
    }
    let mime = q.get("type").cloned().unwrap_or_else(|| "image/jpeg".into());
    let ext = match mime.split(';').next().unwrap_or("") {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        _ => fail!("unsupported capture type {mime}"),
    };
    let kind = if mime.starts_with("video") { "video" } else { "photo" };
    let keep = core.exhibit.read().as_ref().and_then(|l| l.doc.get("booth").and_then(|b| b.get("keepMinutes")).and_then(Value::as_f64)).unwrap_or(30.0).clamp(1.0, 24.0 * 60.0);
    let code = util::random_id(12);
    let file = core.booth.dir.join(format!("{code}.{ext}"));
    tokio::fs::write(&file, &body).await?;
    let expires = util::unix_ms() + (keep * 60_000.0) as u64;
    core.booth.items.lock().insert(code.clone(), Capture { file, mime: mime.clone(), kind: kind.into(), expires });
    let url = format!("{}/d/{code}", public_base(&core));
    let local = format!("/d/{code}/file");
    core.broadcast(json!({ "t": "booth", "state": "qr", "url": url, "code": code, "kind": kind, "until": core.now() + 60_000.0 }));
    core.dispatch(Event::new("booth", kind, "", json!(local)));
    Ok(Json(json!({ "code": code, "url": url, "file": local, "expires": expires })))
}

async fn clear(State(core): State<CoreRef>) -> ApiResult {
    core.booth.clear();
    Ok(Json(json!({ "ok": true })))
}

async fn item(State(core): State<CoreRef>, AxPath(code): AxPath<String>) -> Response {
    match core.booth.items.lock().get(&code) {
        Some(c) if c.expires > util::unix_ms() => Json(json!({ "kind": c.kind, "mime": c.mime, "expires": c.expires, "file": format!("/d/{code}/file") })).into_response(),
        _ => (StatusCode::NOT_FOUND, Json(json!({ "error": "This photo has expired or does not exist." }))).into_response(),
    }
}

async fn file(State(core): State<CoreRef>, AxPath(code): AxPath<String>, req: Request) -> Response {
    let c = core.booth.items.lock().get(&code).cloned();
    match c {
        Some(c) if c.expires > util::unix_ms() => {
            let mut resp = crate::server::serve_path(c.file.clone(), req).await;
            let name = format!("exhibit-{}.{}", c.kind, c.file.extension().and_then(|e| e.to_str()).unwrap_or("bin"));
            if let Ok(v) = HeaderValue::from_str(&format!("inline; filename=\"{name}\"")) {
                resp.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            resp
        }
        _ => (StatusCode::NOT_FOUND, "expired").into_response(),
    }
}
