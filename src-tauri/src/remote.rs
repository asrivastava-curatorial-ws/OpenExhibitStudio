//! Phone remote for the mixer: a page anyone on the network can open with the remote key (a QR
//! code in Studio's mixer). It launches clips and columns, moves layer faders and the
//! crossfader, taps the tempo and turns the dashboard knobs — mixer controls only: no exhibit
//! editing, no files, no other actions.
//!
//! `GET /api/remote` (admin) → `{key, url}` (`?new=1` makes a new key, so old phones stop);
//! `GET /remote?k=` the page; `GET /api/remote/state?k=` compositions and live values;
//! `GET /ws/remote?k=` live values as they change; `POST /api/remote/act?k=` one mixer op
//! `{comp, op, layer?, clip?, column?, value?}` or `{set: {"<id>.<prop>": value}}` for faders.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, arr, s};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

#[derive(Default)]
pub struct Remote {
    key: Mutex<String>,
}

type Q = Query<HashMap<String, String>>;

impl Remote {
    fn key(&self, fresh: bool) -> String {
        let mut k = self.key.lock();
        if k.is_empty() || fresh {
            *k = util::random_secret(12);
        }
        k.clone()
    }

    fn allows(&self, q: &Q) -> bool {
        let k = self.key.lock();
        !k.is_empty() && q.get("k").map(|g| util::same_secret(g, &k)).unwrap_or(false)
    }
}

pub fn admin_routes() -> Router<CoreRef> {
    Router::new().route("/api/remote", get(key))
}

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/remote/state", get(state))
        .route("/api/remote/act", post(act))
        .route("/ws/remote", get(ws))
}

async fn key(State(core): State<CoreRef>, q: Q) -> ApiResult {
    let k = core.remote.key(q.contains_key("new"));
    let base = util::lan_addresses().into_iter().next().map(|a| format!("http://{a}:{}", core.port())).unwrap_or_else(|| core.base_url());
    Ok(Json(json!({ "key": k, "url": format!("{base}/remote?k={k}") })))
}

fn denied() -> Response {
    (StatusCode::FORBIDDEN, "This remote link is no longer valid: scan the code in the mixer again.").into_response()
}

/// What a remote shows: compositions with their layers, columns and clip names, and live values.
fn summary(core: &CoreRef) -> Value {
    let comps: Vec<Value> = core
        .live
        .compositions()
        .iter()
        .map(|c| {
            let deck = arr(c, "decks").first().cloned().unwrap_or(Value::Null);
            json!({
                "id": s(c, "id"), "name": s(c, "name"), "bpm": c.get("bpm"), "beatsPerBar": c.get("beatsPerBar"),
                "layers": arr(c, "layers").iter().map(|l| json!({ "id": s(l, "id"), "name": s(l, "name"), "opacity": l.get("opacity") })).collect::<Vec<_>>(),
                "columns": arr(&deck, "columns").iter().map(|col| json!({
                    "id": s(col, "id"), "name": s(col, "name"),
                    "clips": col.get("clips").and_then(Value::as_object).map(|m| m.iter().map(|(layer, clip)| (layer.clone(), json!({ "id": s(clip, "id"), "name": s(clip, "name") }))).collect::<Map<String, Value>>()).unwrap_or_default(),
                })).collect::<Vec<_>>(),
                "dashboard": arr(c, "dashboard").iter().map(|k| json!({ "name": s(k, "name"), "value": k.get("value"), "linked": !arr(k, "links").is_empty() })).collect::<Vec<_>>(),
                "xfade": c.get("xfade"),
            })
        })
        .collect();
    let mut cue_state = core.cues_state();
    cue_state["lights"] = Value::Null;
    json!({ "compositions": comps, "params": mixer_params(core.live.snapshot()), "now": core.now(), "cueLists": core.cues_remote(), "cues": cue_state })
}

/// Live values a remote needs (mixer state), not every value of the exhibit.
fn mixer_params(all: Value) -> Value {
    let comps = all.as_object().cloned().unwrap_or_default();
    Value::Object(comps.into_iter().filter(|(k, _)| k.ends_with(".play") || k.ends_with(".opacity") || k.ends_with(".bpm") || k.ends_with(".xfade") || k.ends_with(".heard") || k.contains(".dash")).collect())
}

async fn state(State(core): State<CoreRef>, q: Q) -> Response {
    if !core.remote.allows(&q) {
        return denied();
    }
    Json(summary(&core)).into_response()
}

async fn act(State(core): State<CoreRef>, q: Q, Json(b): Json<Value>) -> Response {
    if !core.remote.allows(&q) {
        return denied();
    }
    if let Some(set) = b.get("set").and_then(Value::as_object) {
        // Faders only: opacity of layers, the crossfader, dashboard knobs.
        let ok: Map<String, Value> = set.iter().filter(|(k, v)| (k.ends_with(".opacity") || k.ends_with(".xfade") || k.contains(".dash")) && v.is_number()).map(|(k, v)| (k.clone(), v.clone())).collect();
        core.live.set(&core, ok);
        return Json(json!({ "ok": true })).into_response();
    }
    let op = s(&b, "op");
    if op == "cue" {
        // GO and the show's own controls only (not editing).
        let cmd = s(&b, "cmd");
        if !["go", "stop", "panic", "pause", "resume", "playhead"].contains(&cmd) {
            return (StatusCode::BAD_REQUEST, "not a remote control").into_response();
        }
        core.cues_command(&json!({ "cmd": cmd, "list": s(&b, "list"), "cue": s(&b, "cue") }));
        return Json(json!({ "ok": true })).into_response();
    }
    if !["launch", "release", "column", "clear", "clear-all", "tap", "resync", "bpm", "bpm-double", "bpm-half", "next", "previous", "random", "xfade"].contains(&op) {
        return (StatusCode::BAD_REQUEST, "not a remote control").into_response();
    }
    let mut a = Map::new();
    a.insert("type".into(), json!("mixer"));
    for k in ["comp", "op", "layer", "clip", "column"] {
        if let Some(v) = b.get(k) {
            a.insert(k.into(), v.clone());
        }
    }
    core.live.mixer(&core, &Value::Object(a), b.get("value").unwrap_or(&json!(1)));
    Json(json!({ "ok": true })).into_response()
}

async fn ws(State(core): State<CoreRef>, q: Q, up: WebSocketUpgrade) -> Response {
    if !core.remote.allows(&q) {
        return denied();
    }
    up.on_upgrade(move |socket| run(core, socket))
}

async fn run(core: CoreRef, socket: WebSocket) {
    let (mut tx, mut rx) = socket.split();
    let mut sub = core.hub.subscribe();
    // The cue state last sent (only changes go out).
    let mut last_cues = String::new();
    if tx.send(Message::Text(json!({ "t": "state", "state": summary(&core) }).to_string().into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            msg = sub.recv() => match msg {
                Ok(m) => {
                    // Only live mixer values go to phones.
                    let Ok(v) = serde_json::from_str::<Value>(&m) else { continue };
                    let out = match s(&v, "t") {
                        "params" => json!({ "t": "params", "set": mixer_params(v.get("set").cloned().unwrap_or(Value::Null)), "reset": v.get("reset") }),
                        "exhibit" => json!({ "t": "state", "state": summary(&core) }),
                        "state" => {
                            let mut cues = v.get("state").and_then(|st| st.get("cues")).cloned().unwrap_or(Value::Null);
                            if cues.is_null() {
                                continue;
                            }
                            cues["lights"] = Value::Null;
                            let k = cues.to_string();
                            if k == last_cues {
                                continue;
                            }
                            last_cues = k;
                            json!({ "t": "cues", "cues": cues, "lists": core.cues_remote() })
                        }
                        _ => continue,
                    };
                    if tx.send(Message::Text(out.to_string().into())).await.is_err() { return; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    if tx.send(Message::Text(json!({ "t": "state", "state": summary(&core) }).to_string().into())).await.is_err() { return; }
                }
                Err(_) => return,
            },
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                    if s(&v, "t") == "ping" {
                        let pong = json!({ "t": "pong", "t0": v.get("t0"), "ts": core.now() });
                        if tx.send(Message::Text(pong.to_string().into())).await.is_err() { return; }
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                _ => {}
            }
        }
    }
}
