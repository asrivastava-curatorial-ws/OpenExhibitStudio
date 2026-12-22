//! The local server. Every page talks to the core here: Studio, Runner windows, phones joining a
//! live audience session, phones downloading booth photos, and other Runners on the network.
//!
//! Access levels:
//! * public — the pages themselves, joining a live session, booth downloads, QR images;
//! * admin — pages opened by this process (cookie set from the random local token);
//! * cluster — other OpenExhibit computers holding the installation's cluster key.

use crate::core::{CoreRef, Mode};
use crate::session::Event;
use crate::util;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use tower::ServiceExt;

#[derive(RustEmbed)]
#[folder = "../dist"]
struct Dist;

/// A file that comes with the app (the built pages, examples, the plug-in catalogue).
pub fn embedded_file(path: &str) -> Option<Vec<u8>> {
    Dist::get(path).map(|f| f.data.into_owned())
}

pub const COOKIE: &str = "oex";

/// Error type for handlers: a 400 with `{ "error": message }`.
pub struct ApiError(pub anyhow::Error, pub StatusCode);
impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        ApiError(e.into(), StatusCode::BAD_REQUEST)
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.1, Json(json!({ "error": format!("{:#}", self.0) }))).into_response()
    }
}
pub type ApiResult<T = Json<Value>> = Result<T, ApiError>;

pub fn forbidden(msg: &str) -> ApiError {
    ApiError(anyhow::anyhow!(msg.to_string()), StatusCode::FORBIDDEN)
}

/// Starts the server on the preferred port (or the next free one) and returns the bound port.
pub async fn start(core: CoreRef) -> anyhow::Result<u16> {
    let preferred = core.port();
    let mut listener = None;
    for port in preferred..preferred.saturating_add(20) {
        match tokio::net::TcpListener::bind((core.bind.as_str(), port)).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(_) if preferred != 0 => continue,
            Err(e) => return Err(e.into()),
        }
    }
    let listener = listener.ok_or_else(|| anyhow::anyhow!("no free port from {preferred}"))?;
    let port = listener.local_addr()?.port();
    core.port.store(port, std::sync::atomic::Ordering::Relaxed);
    let app = router(core.clone());
    crate::data::tls_provider();
    crate::hub::start(&core);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await {
            eprintln!("server stopped: {e}");
        }
    });
    Ok(port)
}

fn router(core: CoreRef) -> Router {
    let admin = Router::new()
        .merge(crate::api::routes())
        .merge(crate::audience::admin_routes())
        .merge(crate::booth::admin_routes())
        .merge(crate::hardware::routes())
        .merge(crate::circuits::routes())
        .merge(crate::expeyes::routes())
        .merge(crate::data::routes())
        .merge(crate::calib::routes())
        .merge(crate::mpcdi::routes())
        .merge(crate::hub::routes())
        .merge(crate::video::routes())
        .merge(crate::lighting::routes())
        .merge(crate::bridges::routes())
        .merge(crate::palette::routes())
        .merge(crate::plugins::routes())
        .merge(crate::tempo::routes())
        .merge(crate::cues::routes())
        .merge(crate::motion::routes())
        .merge(crate::passport::admin_routes())
        .merge(crate::openmedia::routes())
        .merge(crate::simpacks::routes())
        .merge(crate::hapwriter::routes())
        .merge(crate::film::routes())
        .merge(crate::remote::admin_routes())
        .merge(crate::cluster::admin_routes())
        .route("/ws/live", get(ws_live))
        .route("/assets/{*path}", get(asset))
        .route("/media/{*path}", get(media))
        .route_layer(middleware::from_fn_with_state(core.clone(), require_admin));
    Router::new()
        .merge(admin)
        .merge(crate::audience::public_routes())
        .merge(crate::booth::public_routes())
        .merge(crate::cluster::public_routes())
        .merge(crate::data::public_routes())
        .merge(crate::hub::public_routes())
        .merge(crate::video::public_routes())
        .merge(crate::remote::public_routes())
        .merge(crate::ar::public_routes())
        .merge(crate::passport::public_routes())
        .route("/remote", get(|s, u| page(s, u, "remote.html")))
        .route("/auth", get(auth))
        .route("/api/info", get(info))
        .route("/api/qr", get(qr))
        .route("/", get(root))
        .route("/join", get(|s, u| page(s, u, "join.html")))
        .route("/j/{code}", get(|s, u| page(s, u, "join.html")))
        .route("/d/{code}", get(|s, u| page(s, u, "download.html")))
        .route("/present", get(|s, u| page(s, u, "present.html")))
        .route("/board", get(|s, u| page(s, u, "board.html")))
        .route("/staff", get(|s, u| page(s, u, "staff.html")))
        .fallback(any(static_file))
        .with_state(core)
}

// ---------------------------------------------------------------- auth

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';').map(str::trim).find_map(|c| c.strip_prefix(&format!("{COOKIE}=")).map(str::to_string))
}

/// True when the request carries this process's admin token or the installation's cluster key.
pub fn is_admin(core: &CoreRef, headers: &HeaderMap, uri: &Uri) -> bool {
    let token = cookie_token(headers)
        .or_else(|| headers.get("x-oex-token").and_then(|v| v.to_str().ok()).map(str::to_string))
        .or_else(|| uri.query().and_then(|q| q.split('&').find_map(|p| p.strip_prefix("token=").map(str::to_string))));
    if token.map(|t| util::same_secret(&t, &core.token)).unwrap_or(false) {
        return true;
    }
    is_cluster(core, headers)
}

pub fn is_cluster(core: &CoreRef, headers: &HeaderMap) -> bool {
    let key = core.site.read().cluster_key();
    !key.is_empty() && headers.get("x-oex-key").and_then(|v| v.to_str().ok()).map(|k| util::same_secret(k, &key)).unwrap_or(false)
}

async fn require_admin(State(core): State<CoreRef>, req: Request, next: Next) -> Response {
    if is_admin(&core, req.headers(), req.uri()) {
        next.run(req).await
    } else {
        (StatusCode::UNAUTHORIZED, Json(json!({ "error": "This page needs the link opened by OpenExhibit on this computer." }))).into_response()
    }
}

#[derive(Deserialize)]
struct AuthQuery {
    t: String,
    next: Option<String>,
}

/// `/auth?t=TOKEN&next=/studio.html` sets the admin cookie for pages this process opens.
async fn auth(State(core): State<CoreRef>, Query(q): Query<AuthQuery>) -> Response {
    if !util::same_secret(&q.t, &core.token) {
        return (StatusCode::UNAUTHORIZED, "invalid link").into_response();
    }
    let next = q.next.filter(|n| n.starts_with('/') && !n.starts_with("//")).unwrap_or_else(|| "/".into());
    let mut resp = Redirect::to(&next).into_response();
    let cookie = format!("{COOKIE}={}; Path=/; HttpOnly; SameSite=Strict", core.token);
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).unwrap());
    resp
}

/// URL that opens `page` in a window of this process with admin rights.
pub fn admin_url(core: &CoreRef, page: &str) -> String {
    format!("{}/auth?t={}&next={}", core.base_url(), core.token, urlencode(page))
}

pub fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---------------------------------------------------------------- pages and files

async fn root(State(core): State<CoreRef>, headers: HeaderMap, uri: Uri) -> Response {
    if is_admin(&core, &headers, &uri) {
        let page = if core.mode == Mode::Studio { "/studio.html" } else { "/runner.html?w=home" };
        return Redirect::to(page).into_response();
    }
    // Visitors who type the bare address land on the join page.
    Redirect::to("/join").into_response()
}

async fn page(State(_core): State<CoreRef>, _uri: Uri, name: &'static str) -> Response {
    serve_embedded(name)
}

async fn static_file(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    serve_cached(path, &headers)
}

fn serve_embedded(path: &str) -> Response {
    serve_cached(path, &HeaderMap::new())
}

/// Built-in files. Scripts and styles under app/ carry a content hash in their names and are
/// cached for a year; everything else (pages, examples, fonts, firmware) is revalidated with its
/// SHA-256 as ETag, so an updated app never shows a stale file.
fn serve_cached(path: &str, headers: &HeaderMap) -> Response {
    match Dist::get(path) {
        Some(file) => {
            let etag = format!("\"{}\"", hex::encode(&file.metadata.sha256_hash()[..12]));
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            let cache = if path.starts_with("app/") { "public, max-age=31536000, immutable" } else { "no-cache" };
            if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
                return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag), (header::CACHE_CONTROL, cache.to_string()), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".to_string())]).into_response();
            }
            // Public files of the app; the sandboxed frame simulations run in has no origin of its own and loads
            // its scripts and fonts from here.
            ([(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, cache.to_string()), (header::ETAG, etag), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".to_string())], file.data.into_owned()).into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

/// Exhibit media, with HTTP range support for video seeking.
async fn asset(State(core): State<CoreRef>, AxPath(path): AxPath<String>, req: Request) -> Response {
    let dir = match core.exhibit.read().as_ref() {
        Some(l) => l.dir.clone(),
        None => return (StatusCode::NOT_FOUND, "no exhibit open").into_response(),
    };
    match util::safe_join(&dir, &format!("assets/{path}")) {
        Some(file) => serve_path(file, req).await,
        None => (StatusCode::BAD_REQUEST, "bad path").into_response(),
    }
}

/// Visitor media made during a session (drawings, booth photos shown in galleries).
async fn media(State(core): State<CoreRef>, AxPath(path): AxPath<String>, req: Request) -> Response {
    match util::safe_join(&core.data_dir.join("media"), &path) {
        Some(file) => serve_path(file, req).await,
        None => (StatusCode::BAD_REQUEST, "bad path").into_response(),
    }
}

pub async fn serve_path(file: std::path::PathBuf, req: Request) -> Response {
    match tower_http::services::ServeFile::new(file).oneshot(req).await {
        Ok(r) => r.map(Body::new).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

// ---------------------------------------------------------------- info and QR codes

async fn info(State(core): State<CoreRef>, headers: HeaderMap, uri: Uri) -> Json<Value> {
    let admin = is_admin(&core, &headers, &uri);
    let mut v = json!({ "app": "openexhibit", "version": core.version, "mode": core.mode.name() });
    if admin {
        let site = core.site.read();
        v["node"] = site.node.clone();
        v["kiosk"] = json!(core.kiosk);
        v["port"] = json!(core.port());
        v["addresses"] = json!(util::lan_addresses());
        v["exhibit"] = core.exhibit.read().as_ref().map(|l| l.summary()).unwrap_or(Value::Null);
        v["dataDir"] = json!(core.data_dir);
        v["operatorSet"] = json!(crate::site::operator_password_set(&core.data_dir));
        v["tauri"] = json!(core.app.get().is_some());
    }
    Json(v)
}

#[derive(Deserialize)]
struct QrQuery {
    text: String,
    dark: Option<String>,
    light: Option<String>,
}

async fn qr(Query(q): Query<QrQuery>) -> Response {
    if q.text.len() > 1500 {
        return (StatusCode::BAD_REQUEST, "text too long").into_response();
    }
    match qr_svg(&q.text, q.dark.as_deref().unwrap_or("#000000"), q.light.as_deref().unwrap_or("#ffffff")) {
        Some(svg) => ([(header::CONTENT_TYPE, "image/svg+xml"), (header::CACHE_CONTROL, "public, max-age=600")], svg).into_response(),
        None => (StatusCode::BAD_REQUEST, "cannot encode").into_response(),
    }
}

pub fn qr_svg(text: &str, dark: &str, light: &str) -> Option<String> {
    let ok = |c: &str| c.len() <= 9 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit());
    let (dark, light) = (if ok(dark) { dark } else { "#000000" }, if ok(light) { light } else { "#ffffff" });
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M).ok()?;
    Some(code.render::<qrcode::render::svg::Color>().min_dimensions(256, 256).quiet_zone(true).dark_color(qrcode::render::svg::Color(dark)).light_color(qrcode::render::svg::Color(light)).build())
}

// ---------------------------------------------------------------- live pages

/// One message with everything a renderer needs to start.
pub fn hello(core: &CoreRef) -> Value {
    // Before the guards: the cluster's status reads the site again, and a second read of a lock
    // this thread holds can wait behind a writer that waits for this thread.
    let cluster = core.cluster.status(core);
    let exhibit = core.exhibit.read();
    let site = core.site.read();
    json!({
        "t": "hello",
        "mode": core.mode.name(),
        "kiosk": core.kiosk,
        "displays": core.displays_on(),
        "desktop": core.app.get().is_some(),
        "now": core.now(),
        "node": site.node_id(),
        "machine": site.machine(),
        "exhibit": exhibit.as_ref().map(|l| l.doc.clone()),
        "revision": exhibit.as_ref().map(|l| l.revision.clone()),
        "site": site.profile,
        "state": core.session.snapshot(),
        "params": core.live.snapshot(),
        "controls": core.controls.status(),
        "audience": core.audience.public_state(),
        "hw": core.hw.status(),
        "cluster": cluster,
    })
}

async fn ws_live(State(core): State<CoreRef>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| live(core, socket))
}

async fn live(core: CoreRef, socket: WebSocket) {
    let (mut tx, mut rx) = socket.split();
    let mut sub = core.hub.subscribe();
    if tx.send(Message::Text(hello(&core).to_string().into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            msg = sub.recv() => match msg {
                Ok(m) => {
                    if tx.send(Message::Text(m.to_string().into())).await.is_err() { return; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // Too slow: start again from a full picture.
                    if tx.send(Message::Text(hello(&core).to_string().into())).await.is_err() { return; }
                }
                Err(_) => return,
            },
            incoming = rx.next() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                    match util::s(&v, "t") {
                        "ev" => core.dispatch(Event::from_json(&v)),
                        // Live values (faders, clips) and actions from Studio, operator and mixer pages.
                        "p" => core.live.set(&core, v.get("set").and_then(Value::as_object).cloned().unwrap_or_default()),
                        "act" => core.perform_event(util::arr(&v, "actions"), Event::new("studio", util::s(&v, "source"), "", v.get("value").cloned().unwrap_or(Value::Null))),
                        // Camera inputs (markers, motion, presence) measured by a renderer page.
                        "input" => core.hw.input(&core, util::s(&v, "device"), util::s(&v, "channel"), v.get("value").cloned().unwrap_or(Value::Null)),
                        "ping" => {
                            let pong = json!({ "t": "pong", "t0": v.get("t0"), "ts": core.now() });
                            if tx.send(Message::Text(pong.to_string().into())).await.is_err() { return; }
                        }
                        "report" => core.cluster.report(&core, &v),
                        // Simulator inputs for a running circuit (buttons, dials, sensors in the designer).
                        "circ-in" => core.circuits.inputs(util::s(&v, "id"), v.clone()),
                        _ => {}
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                _ => {}
            }
        }
    }
}

/// Helper for handlers that take JSON bodies of any shape.
pub type Body2 = Json<Value>;
pub type Q = Query<HashMap<String, String>>;

/// Files of a bundled example (served from /examples/<name>/), relative to the example folder.
pub fn example_files(name: &str) -> Vec<(String, Vec<u8>)> {
    embedded_files(&format!("examples/{name}/"))
}

/// Built-in files under a prefix (such as `firmware/`), with paths relative to it.
pub fn embedded_files(prefix: &str) -> Vec<(String, Vec<u8>)> {
    Dist::iter().filter(|p| p.starts_with(prefix)).filter_map(|p| Dist::get(&p).map(|f| (p[prefix.len()..].to_string(), f.data.into_owned()))).collect()
}
