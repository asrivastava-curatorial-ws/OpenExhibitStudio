//! Live video between OpenExhibit and other programs and computers.
//!
//! Every picture travels through one hub of named streams holding their latest frame (RGBA, rows
//! top first): pages push the outputs they render (`/ws/video/push`) and pull what they show
//! (`/ws/video/pull`). Native protocols publish and receive through the same hub: OMT (open,
//! LAN), NDI (when its runtime is installed), Spout (Windows), Syphon (macOS) and a virtual
//! camera (Linux). WebRTC (WHIP in, WHEP out) is answered by the streams page, which owns the
//! browser's WebRTC; the core only passes the session descriptions.
//!
//! Stream ids: `out:<stream id>` (outputs of the exhibit), `webrtc:<name>` (WHIP publishers),
//! `capture:<name>` (a screen or window a Studio page captures),
//! `<backend>:<source name>` (native inputs).

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util;
use anyhow::Result;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};

mod ndi;
mod omt;
mod v4l2;
#[cfg(target_os = "windows")]
mod spout;
#[cfg(target_os = "macos")]
mod syphon;

/// One picture: RGBA, 8 bits per channel, rows top first.
pub struct Frame {
    pub w: u32,
    pub h: u32,
    pub rgba: Bytes,
}

/// Frames on the websocket: "OXVF", width, height, format (0 = RGBA), then the pixels.
const MAGIC: &[u8; 4] = b"OXVF";

pub fn encode_frame(f: &Frame) -> Bytes {
    let mut v = Vec::with_capacity(16 + f.rgba.len());
    v.extend_from_slice(MAGIC);
    v.extend_from_slice(&f.w.to_le_bytes());
    v.extend_from_slice(&f.h.to_le_bytes());
    v.extend_from_slice(&0u32.to_le_bytes());
    v.extend_from_slice(&f.rgba);
    Bytes::from(v)
}

pub fn decode_frame(b: &Bytes) -> Option<Frame> {
    if b.len() < 16 || &b[0..4] != MAGIC {
        return None;
    }
    let w = u32::from_le_bytes(b[4..8].try_into().ok()?);
    let h = u32::from_le_bytes(b[8..12].try_into().ok()?);
    let fmt = u32::from_le_bytes(b[12..16].try_into().ok()?);
    if fmt != 0 || w == 0 || h == 0 || w > 8192 || h > 8192 || b.len() != 16 + (w * h * 4) as usize {
        return None;
    }
    Some(Frame { w, h, rgba: b.slice(16..) })
}

// ---------------------------------------------------------------- backends

/// A native video protocol.
pub trait Backend: Send + Sync {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// Why it cannot be used on this computer ("" when it can).
    fn problem(&self) -> String;
    /// Pictures other programs offer right now.
    fn sources(&self) -> Vec<String>;
    fn sender(&self, name: &str) -> Result<Box<dyn Sender>>;
    fn receiver(&self, source: &str) -> Result<Box<dyn Receiver>>;
}

pub trait Sender: Send {
    fn send(&mut self, f: &Frame) -> Result<()>;
}

pub trait Receiver: Send {
    /// Waits up to `timeout` for the next picture.
    fn next(&mut self, timeout: Duration) -> Result<Option<Frame>>;
}

fn backends() -> Vec<Arc<dyn Backend>> {
    let mut v: Vec<Arc<dyn Backend>> = vec![Arc::new(omt::Omt::default()), Arc::new(ndi::Ndi::default())];
    #[cfg(target_os = "windows")]
    v.push(Arc::new(spout::Spout::default()));
    #[cfg(target_os = "macos")]
    v.push(Arc::new(syphon::Syphon::default()));
    v.push(Arc::new(v4l2::VirtualCamera::default()));
    v
}

// ---------------------------------------------------------------- hub

struct Slot {
    tx: watch::Sender<Option<Arc<Frame>>>,
    frames: AtomicU64,
    last: Mutex<Option<Instant>>,
    pullers: AtomicUsize,
    /// Shown name (outputs: the name other programs see).
    name: Mutex<String>,
}

pub struct Video {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    /// Native inputs being received (they stop a while after nobody watches).
    inputs: Mutex<std::collections::HashSet<String>>,
    /// The page answering WebRTC and sending outputs: (priority, connection id, its messages).
    gateway: Mutex<Option<(u8, u64, mpsc::UnboundedSender<String>)>>,
    answers: Mutex<HashMap<String, oneshot::Sender<std::result::Result<String, String>>>>,
    /// WebRTC sessions by id: (kind "whip"/"whep", stream name).
    sessions: Mutex<HashMap<String, (String, String)>>,
    backends: Vec<Arc<dyn Backend>>,
    /// When each repeated problem was last written to the log (a missing source is retried often).
    noted: Mutex<HashMap<String, Instant>>,
}

impl Default for Video {
    fn default() -> Self {
        Video { slots: Default::default(), inputs: Default::default(), gateway: Default::default(), answers: Default::default(), sessions: Default::default(), backends: backends(), noted: Default::default() }
    }
}

impl Video {
    /// Writes a warning to the log, at most once a minute for the same subject.
    fn warn(&self, core: &CoreRef, subject: &str, text: String) {
        let now = Instant::now();
        let mut m = self.noted.lock();
        if m.get(subject).is_some_and(|t| now.duration_since(*t) < Duration::from_secs(60)) {
            return;
        }
        m.insert(subject.to_string(), now);
        drop(m);
        core.note("warn", text);
    }

    fn slot(&self, id: &str) -> Arc<Slot> {
        let mut m = self.slots.lock();
        m.entry(id.to_string())
            .or_insert_with(|| {
                let (tx, _) = watch::channel(None);
                Arc::new(Slot { tx, frames: AtomicU64::new(0), last: Mutex::new(None), pullers: AtomicUsize::new(0), name: Mutex::new(String::new()) })
            })
            .clone()
    }

    /// Puts a frame into a stream (pages, receivers).
    pub fn publish(&self, id: &str, f: Frame) {
        let s = self.slot(id);
        s.frames.fetch_add(1, Ordering::Relaxed);
        *s.last.lock() = Some(Instant::now());
        // Kept even while nobody watches (the next page to pull gets it at once).
        s.tx.send_replace(Some(Arc::new(f)));
    }

    pub fn subscribe(&self, id: &str) -> watch::Receiver<Option<Arc<Frame>>> {
        self.slot(id).tx.subscribe()
    }

    fn backend(&self, id: &str) -> Option<Arc<dyn Backend>> {
        self.backends.iter().find(|b| b.id() == id).cloned()
    }

    /// Starts receiving a native source into the hub while pages pull it.
    fn ensure_input(self: &Arc<Self>, core: &CoreRef, id: &str) {
        let Some((kind, source)) = id.split_once(':') else { return };
        if kind == "out" || kind == "webrtc" || kind == "capture" {
            return;
        }
        let Some(b) = self.backend(kind) else { return };
        if !self.inputs.lock().insert(id.to_string()) {
            return;
        }
        let me = self.clone();
        let core = core.clone();
        let id = id.to_string();
        let source = source.to_string();
        std::thread::Builder::new()
            .name(format!("video-in {id}"))
            .spawn(move || {
                let mut idle_since: Option<Instant> = None;
                let mut rx = match b.receiver(&source) {
                    Ok(r) => r,
                    Err(e) => {
                        me.warn(&core, &id, format!("Cannot receive {id}: {e}"));
                        me.inputs.lock().remove(&id);
                        return;
                    }
                };
                loop {
                    match rx.next(Duration::from_millis(200)) {
                        Ok(Some(f)) => me.publish(&id, f),
                        Ok(None) => {}
                        Err(e) => {
                            me.warn(&core, &id, format!("{id} stopped: {e}"));
                            break;
                        }
                    }
                    // Stop a while after the last page stopped watching.
                    if me.slot(&id).pullers.load(Ordering::Relaxed) == 0 {
                        let t = *idle_since.get_or_insert_with(Instant::now);
                        if t.elapsed() > Duration::from_secs(5) {
                            break;
                        }
                    } else {
                        idle_since = None;
                    }
                }
                me.inputs.lock().remove(&id);
            })
            .ok();
    }

    /// Sends a JSON message to the streams page (WebRTC).
    fn to_gateway(&self, msg: Value) -> bool {
        self.gateway.lock().as_ref().map(|g| g.2.send(msg.to_string()).is_ok()).unwrap_or(false)
    }

    fn status(&self) -> Value {
        let now = Instant::now();
        let slots = self.slots.lock();
        let mut streams: Vec<Value> = slots
            .iter()
            .filter(|(_, s)| s.last.lock().is_some())
            .map(|(id, s)| {
                let age = s.last.lock().map(|t| now.duration_since(t).as_secs_f64()).unwrap_or(f64::MAX);
                let size = s.tx.borrow().as_ref().map(|f| json!([f.w, f.h])).unwrap_or(Value::Null);
                json!({ "id": id, "name": s.name.lock().clone(), "frames": s.frames.load(Ordering::Relaxed), "age": age, "live": age < 2.0, "size": size, "watching": s.pullers.load(Ordering::Relaxed) })
            })
            .collect();
        streams.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        let backends: Vec<Value> = self.backends.iter().map(|b| json!({ "id": b.id(), "label": b.label(), "problem": b.problem() })).collect();
        json!({ "streams": streams, "backends": backends, "gateway": self.gateway.lock().is_some() })
    }
}

// ---------------------------------------------------------------- keys

/// Key that WHIP/WHEP clients send as a bearer token (per computer, made on first use).
pub fn stream_key(core: &CoreRef) -> String {
    static LOCK: Mutex<()> = Mutex::new(());
    let _g = LOCK.lock();
    let mut c = crate::data::connections(core);
    if let Some(k) = c.get("streamKey").and_then(Value::as_str).filter(|k| !k.is_empty()) {
        return k.to_string();
    }
    let key = util::random_secret(12);
    c["streamKey"] = json!(key);
    if let Err(e) = crate::data::save_connections(core, &c) {
        core.note("warn", format!("Could not save the stream key: {e}"));
    }
    key
}

fn key_ok(core: &CoreRef, headers: &HeaderMap, q: &HashMap<String, String>) -> bool {
    let key = stream_key(core);
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .map(str::trim)
        .map(str::to_string)
        .or_else(|| q.get("key").cloned());
    given.map(|g| util::same_secret(&g, &key)).unwrap_or(false)
}

// ---------------------------------------------------------------- routes

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/ws/video/push", get(ws_push))
        .route("/ws/video/pull", get(ws_pull))
        .route("/ws/video/gateway", get(ws_gateway))
        .route("/api/video/status", get(status))
        .route("/api/video/sources", get(sources))
        .route("/api/video/key", get(key_info).post(new_key))
}

/// WHIP and WHEP: other programs connect with the stream key as a bearer token.
pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/whip/{name}", post(whip).options(preflight))
        .route("/whip/{name}/{id}", delete(end_session).patch(patch_session).options(preflight))
        .route("/whep/{name}", post(whep).options(preflight))
        .route("/whep/{name}/{id}", delete(end_session).patch(patch_session).options(preflight))
}

async fn status(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.video.status()))
}

async fn sources(State(core): State<CoreRef>) -> ApiResult {
    let v = core.video.clone();
    let list = tokio::task::spawn_blocking(move || {
        let mut out: Vec<Value> = vec![];
        for (id, s) in v.slots.lock().iter() {
            let live = s.last.lock().map(|t| t.elapsed() < Duration::from_secs(3)).unwrap_or(false);
            if live && (id.starts_with("out:") || id.starts_with("webrtc:") || id.starts_with("capture:")) {
                let name = s.name.lock().clone();
                out.push(json!({ "id": id, "label": if name.is_empty() { id.clone() } else { name }, "kind": id.split(':').next().unwrap_or("") }));
            }
        }
        for (id, (kind, name)) in v.sessions.lock().iter() {
            if kind == "whip" && !out.iter().any(|o| o["id"] == json!(format!("webrtc:{name}"))) {
                let _ = id;
                out.push(json!({ "id": format!("webrtc:{name}"), "label": name, "kind": "webrtc" }));
            }
        }
        for b in &v.backends {
            if !b.problem().is_empty() {
                continue;
            }
            for s in b.sources() {
                out.push(json!({ "id": format!("{}:{}", b.id(), s), "label": s, "kind": b.id() }));
            }
        }
        out
    })
    .await
    .unwrap_or_default();
    Ok(Json(json!({ "sources": list })))
}

async fn key_info(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "key": stream_key(&core) })))
}

async fn new_key(State(core): State<CoreRef>) -> ApiResult {
    let mut c = crate::data::connections(&core);
    c["streamKey"] = json!(util::random_secret(12));
    crate::data::save_connections(&core, &c)?;
    Ok(Json(json!({ "key": stream_key(&core) })))
}

/// A page pushes the frames of one output: `?stream=out:<id>&name=<shown name>&send=omt,ndi,spout`.
async fn ws_push(State(core): State<CoreRef>, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let id = q.get("stream").cloned().unwrap_or_default();
    if !id.starts_with("out:") && !id.starts_with("webrtc:") && !id.starts_with("capture:") {
        return (StatusCode::BAD_REQUEST, "stream must be out:<id>, webrtc:<name> or capture:<name>").into_response();
    }
    let name = q.get("name").cloned().unwrap_or_else(|| id.clone());
    let send: Vec<String> = q.get("send").map(|s| s.split(',').filter(|x| !x.is_empty()).map(str::to_string).collect()).unwrap_or_default();
    ws.max_message_size(64 << 20).on_upgrade(move |socket| push(core, socket, id, name, send))
}

async fn push(core: CoreRef, mut socket: WebSocket, id: String, name: String, send: Vec<String>) {
    let video = core.video.clone();
    *video.slot(&id).name.lock() = name.clone();
    // Native senders for this output, each fed by its own thread from the hub.
    let stop = Arc::new(AtomicBool::new(false));
    for b in send.iter().filter_map(|s| video.backend(s)) {
        let problem = b.problem();
        if !problem.is_empty() {
            core.note("warn", format!("{} cannot send {name}: {problem}", b.label()));
            continue;
        }
        let mut rx = video.subscribe(&id);
        let stop = stop.clone();
        let core = core.clone();
        let name = name.clone();
        let handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name(format!("video-out {} {name}", b.id()))
            .spawn(move || {
                let mut sender = match b.sender(&name) {
                    Ok(s) => s,
                    Err(e) => {
                        core.note("warn", format!("{} cannot send {name}: {e}", b.label()));
                        return;
                    }
                };
                while !stop.load(Ordering::Relaxed) {
                    let changed = handle.block_on(async { tokio::time::timeout(Duration::from_millis(500), rx.changed()).await });
                    match changed {
                        Ok(Ok(())) => {
                            let f = rx.borrow_and_update().clone();
                            if let Some(f) = f {
                                if let Err(e) = sender.send(&f) {
                                    core.note("warn", format!("{} stopped sending {name}: {e}", b.label()));
                                    break;
                                }
                            }
                        }
                        Ok(Err(_)) => break,
                        Err(_) => {}
                    }
                }
            })
            .ok();
    }
    while let Some(Ok(m)) = socket.next().await {
        match m {
            Message::Binary(b) => {
                if let Some(f) = decode_frame(&b) {
                    video.publish(&id, f);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    stop.store(true, Ordering::Relaxed);
}

/// A page pulls one stream: frames as they come (a slow page simply skips frames).
async fn ws_pull(State(core): State<CoreRef>, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let id = q.get("stream").cloned().unwrap_or_default();
    if id.is_empty() {
        return (StatusCode::BAD_REQUEST, "stream missing").into_response();
    }
    ws.on_upgrade(move |socket| pull(core, socket, id))
}

async fn pull(core: CoreRef, socket: WebSocket, id: String) {
    let video = core.video.clone();
    let slot = video.slot(&id);
    slot.pullers.fetch_add(1, Ordering::Relaxed);
    video.ensure_input(&core, &id);
    let mut rx = slot.tx.subscribe();
    let (mut tx, mut incoming) = socket.split();
    // Send the frame there is now, then every new one.
    let first = rx.borrow_and_update().clone();
    let mut ok = true;
    if let Some(f) = first {
        ok = tx.send(Message::Binary(encode_frame(&f))).await.is_ok();
    }
    while ok {
        tokio::select! {
            r = rx.changed() => {
                if r.is_err() { break; }
                let f = rx.borrow_and_update().clone();
                if let Some(f) = f {
                    if tx.send(Message::Binary(encode_frame(&f))).await.is_err() { break; }
                }
            }
            m = incoming.next() => {
                match m {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
            _ = tokio::time::sleep(Duration::from_secs(2)) => {
                // Keep inputs running while watched (they stop when nobody pulls).
                video.ensure_input(&core, &id);
            }
        }
    }
    slot.pullers.fetch_sub(1, Ordering::Relaxed);
}

/// Pages offer to send the outputs and answer WebRTC here; the one with the highest priority
/// does it (Runner main window 3, Studio 2, streams page 1) and the others wait.
async fn ws_gateway(State(core): State<CoreRef>, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let priority = q.get("priority").and_then(|p| p.parse::<u8>().ok()).unwrap_or(1);
    ws.on_upgrade(move |socket| gateway(core, socket, priority))
}

async fn gateway(core: CoreRef, mut socket: WebSocket, priority: u8) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let video = core.video.clone();
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx_out, mut rx_out) = mpsc::unbounded_channel::<String>();
    let taken = {
        let mut g = video.gateway.lock();
        let busy = g.as_ref().map(|(p, _, s)| *p >= priority && !s.is_closed()).unwrap_or(false);
        if !busy {
            if let Some((_, _, old)) = g.take() {
                let _ = old.send(json!({ "t": "standby" }).to_string());
            }
            *g = Some((priority, me, tx_out.clone()));
        }
        !busy
    };
    if !taken {
        let _ = socket.send(Message::Text(json!({ "t": "standby" }).to_string().into())).await;
        return;
    }
    let _ = tx_out.send(json!({ "t": "active" }).to_string());
    let (mut tx, mut rx) = socket.split();
    loop {
        tokio::select! {
            out = rx_out.recv() => {
                let Some(text) = out else { break };
                if tx.send(Message::Text(text.into())).await.is_err() { break; }
            }
            m = rx.next() => {
                let Some(Ok(m)) = m else { break };
                if let Message::Text(t) = m {
                    let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                    let id = v.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    match v.get("t").and_then(Value::as_str).unwrap_or("") {
                        "answer" => {
                            if let Some(ch) = video.answers.lock().remove(&id) {
                                let res = match v.get("sdp").and_then(Value::as_str) {
                                    Some(s) => Ok(s.to_string()),
                                    None => Err(v.get("error").and_then(Value::as_str).unwrap_or("no answer").to_string()),
                                };
                                let _ = ch.send(res);
                            }
                        }
                        "closed" => { video.sessions.lock().remove(&id); }
                        _ => {}
                    }
                }
            }
        }
    }
    let mut g = video.gateway.lock();
    // Only forget it when no other page took over meanwhile.
    if g.as_ref().map(|(_, id, _)| *id == me).unwrap_or(false) {
        *g = None;
    }
}

fn cors(mut r: Response) -> Response {
    let h = r.headers_mut();
    h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
    h.insert("access-control-allow-headers", HeaderValue::from_static("authorization, content-type, if-match"));
    h.insert("access-control-allow-methods", HeaderValue::from_static("POST, DELETE, PATCH, OPTIONS"));
    h.insert("access-control-expose-headers", HeaderValue::from_static("location, link, etag"));
    r
}

async fn preflight() -> Response {
    cors(StatusCode::NO_CONTENT.into_response())
}

async fn whip(State(core): State<CoreRef>, UrlPath(name): UrlPath<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap, body: String) -> Response {
    cors(offer(core, "whip", name, q, headers, body).await)
}

async fn whep(State(core): State<CoreRef>, UrlPath(name): UrlPath<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap, body: String) -> Response {
    cors(offer(core, "whep", name, q, headers, body).await)
}

/// Passes an SDP offer to the streams page and returns its answer (WHIP/WHEP are one POST each).
async fn offer(core: CoreRef, kind: &str, name: String, q: HashMap<String, String>, headers: HeaderMap, body: String) -> Response {
    if !key_ok(&core, &headers, &q) {
        return (StatusCode::UNAUTHORIZED, "Send this computer's stream key as a bearer token (shown in OpenExhibit under Mixer › Streams).").into_response();
    }
    if !body.trim_start().starts_with("v=") {
        return (StatusCode::BAD_REQUEST, "The body must be an SDP offer (application/sdp).").into_response();
    }
    let name = name.chars().filter(|c| c.is_alphanumeric() || " -_.".contains(*c)).take(64).collect::<String>();
    let id = util::random_secret(8);
    let (tx, rx) = oneshot::channel();
    core.video.answers.lock().insert(id.clone(), tx);
    if !core.video.to_gateway(json!({ "t": kind, "id": id, "name": name, "sdp": body })) {
        core.video.answers.lock().remove(&id);
        return (StatusCode::SERVICE_UNAVAILABLE, "The streams page of OpenExhibit is not running on this computer.").into_response();
    }
    match tokio::time::timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(Ok(sdp))) => {
            core.video.sessions.lock().insert(id.clone(), (kind.to_string(), name.clone()));
            core.note("info", format!("{} {}: {}", if kind == "whip" { "Receiving" } else { "Sending" }, name, if kind == "whip" { "WHIP publisher connected" } else { "WHEP player connected" }));
            let mut r = (StatusCode::CREATED, sdp).into_response();
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/sdp"));
            if let Ok(loc) = HeaderValue::from_str(&format!("/{kind}/{}/{id}", urlencode(&name))) {
                r.headers_mut().insert(header::LOCATION, loc);
            }
            r
        }
        Ok(Ok(Err(e))) => (StatusCode::BAD_REQUEST, e).into_response(),
        _ => {
            core.video.answers.lock().remove(&id);
            (StatusCode::GATEWAY_TIMEOUT, "The streams page did not answer in time.").into_response()
        }
    }
}

fn urlencode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

async fn end_session(State(core): State<CoreRef>, UrlPath((_name, id)): UrlPath<(String, String)>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
    if !key_ok(&core, &headers, &q) {
        return cors(StatusCode::UNAUTHORIZED.into_response());
    }
    core.video.sessions.lock().remove(&id);
    core.video.to_gateway(json!({ "t": "close", "id": id }));
    cors(StatusCode::OK.into_response())
}

/// Trickle ICE is not used: offers and answers carry all their candidates.
async fn patch_session() -> Response {
    cors((StatusCode::METHOD_NOT_ALLOWED, "Trickle ICE is not supported; send the offer with all candidates").into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let f = Frame { w: 2, h: 1, rgba: Bytes::from(vec![1, 2, 3, 4, 5, 6, 7, 8]) };
        let b = encode_frame(&f);
        let g = decode_frame(&b).unwrap();
        assert_eq!((g.w, g.h), (2, 1));
        assert_eq!(&g.rgba[..], &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert!(decode_frame(&Bytes::from_static(b"OXVF\x02\0\0\0\x01\0\0\0\0\0\0\0\x01")).is_none());
    }

    #[test]
    fn hub_keeps_the_latest_frame() {
        let v = Video::default();
        let mut rx = v.subscribe("out:a");
        v.publish("out:a", Frame { w: 1, h: 1, rgba: Bytes::from(vec![9, 9, 9, 255]) });
        v.publish("out:a", Frame { w: 1, h: 1, rgba: Bytes::from(vec![1, 1, 1, 255]) });
        assert!(rx.has_changed().unwrap());
        assert_eq!(rx.borrow_and_update().as_ref().unwrap().rgba[0], 1);
        assert_eq!(v.status()["streams"][0]["frames"], json!(2));
    }
}
