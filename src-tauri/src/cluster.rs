//! Several computers, one exhibit. Runners find each other on the LAN (UDP beacon), pair with a
//! short code shown on the main computer, and then:
//! * the main computer (leader) runs the visitor session; followers mirror it and forward input;
//! * followers align their show clock to the leader (NTP-style, best of recent round trips);
//! * exhibit updates and site calibration flow from the leader to every follower;
//! * setup changes made on any computer go through the leader, so any Runner configures all.

use crate::core::{CoreRef, Mode};
use crate::server::{is_cluster, ApiResult};
use crate::session::Event;
use crate::{api, exhibit, site, util};
use anyhow::{anyhow, bail, Context};
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

pub const BEACON_PORT: u16 = 47809;

#[derive(Default)]
pub struct Cluster {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// Computers heard on the network, by machine id.
    peers: HashMap<String, Value>,
    /// Connected to a leader.
    follower: bool,
    leader_url: String,
    to_leader: Option<mpsc::UnboundedSender<String>>,
    /// On the leader: connected followers by machine id.
    followers: HashMap<String, Follower>,
    pairing: Option<(String, std::time::Instant)>,
    /// Output reports from windows on this computer.
    reports: HashMap<String, Value>,
    rtt: f64,
    link_gen: u64,
}

struct Follower {
    info: Value,
    tx: mpsc::UnboundedSender<String>,
}

impl Cluster {
    pub fn is_follower(&self) -> bool {
        self.inner.lock().follower
    }

    pub fn forward_event(&self, ev: &Event) {
        if let Some(tx) = &self.inner.lock().to_leader {
            let _ = tx.send(json!({ "t": "ev", "kind": ev.kind, "source": ev.source, "screen": ev.screen, "value": ev.value }).to_string());
        }
    }

    /// Sends a message to the leader (followers only); false when this computer leads or stands alone.
    pub fn forward(&self, msg: &Value) -> bool {
        match &self.inner.lock().to_leader {
            Some(tx) => tx.send(msg.to_string()).is_ok(),
            None => false,
        }
    }

    /// Sends a message to followers that play `node` ('' = all followers).
    pub fn send_to_node(&self, node: &str, msg: &Value) -> bool {
        let text = msg.to_string();
        let mut sent = false;
        for f in self.inner.lock().followers.values() {
            if node.is_empty() || util::s(&f.info, "node") == node {
                sent |= f.tx.send(text.clone()).is_ok();
            }
        }
        sent
    }

    /// Passes a window command on: leader → followers, follower → leader (which passes it on).
    pub fn relay(&self, _core: &CoreRef, msg: Value) {
        let inner = self.inner.lock();
        if let Some(tx) = &inner.to_leader {
            let _ = tx.send(json!({ "t": "relay", "msg": msg }).to_string());
        } else {
            for f in inner.followers.values() {
                let _ = f.tx.send(msg.to_string());
            }
        }
    }

    pub fn report(&self, _core: &CoreRef, v: &Value) {
        let key = format!("{}/{}", util::s(v, "machine"), util::s(v, "window"));
        let mut inner = self.inner.lock();
        inner.reports.insert(key, v.clone());
        if let Some(tx) = &inner.to_leader {
            let _ = tx.send(v.to_string());
        }
    }

    pub fn status(&self, core: &CoreRef) -> Value {
        let inner = self.inner.lock();
        let site = core.site.read();
        json!({
            "role": if inner.follower { "follower" } else if inner.followers.is_empty() { "standalone" } else { "leader" },
            "leader": inner.leader_url,
            "rtt": inner.rtt,
            "offset": *core.clock_offset.lock(),
            "paired": !site.cluster_key().is_empty(),
            "pairing": inner.pairing.as_ref().filter(|p| p.1.elapsed() < Duration::from_secs(600)).map(|p| p.0.clone()),
            "followers": inner.followers.values().map(|f| f.info.clone()).collect::<Vec<_>>(),
            "peers": inner.peers.values().cloned().collect::<Vec<_>>(),
            "reports": inner.reports.values().cloned().collect::<Vec<_>>(),
        })
    }

    pub fn exhibit_changed(&self, core: &CoreRef) {
        let rev = core.exhibit.read().as_ref().map(|l| (l.id(), l.revision.clone()));
        if let Some((id, rev)) = rev {
            self.send_to_node("", &json!({ "t": "exhibit-rev", "id": id, "revision": rev }));
        }
    }

    pub fn node_changed(&self, core: &CoreRef) {
        // Restart the link with the new role or leader.
        self.inner.lock().link_gen += 1;
        start_link(core.clone());
    }
}

// ---------------------------------------------------------------- discovery

/// Broadcasts this computer every two seconds and listens for others.
pub fn start(core: CoreRef) {
    let c = core.clone();
    std::thread::spawn(move || listen(c));
    let c = core.clone();
    tokio::spawn(async move {
        let sock = match make_socket(false) {
            Ok(s) => s,
            Err(e) => return c.note("warn", format!("Network discovery unavailable: {e}")),
        };
        loop {
            let beacon = beacon(&c);
            let _ = sock.send_to(beacon.to_string().as_bytes(), (Ipv4Addr::BROADCAST, BEACON_PORT));
            // Also reach followers on the same computer (testing several Runners on one PC).
            let _ = sock.send_to(beacon.to_string().as_bytes(), (Ipv4Addr::LOCALHOST, BEACON_PORT));
            tokio::time::sleep(Duration::from_secs(2)).await;
            c.cluster.inner.lock().peers.retain(|_, p| util::unix_ms().saturating_sub(p["seen"].as_u64().unwrap_or(0)) < 10_000);
        }
    });
    start_link(core);
}

fn make_socket(bind: bool) -> std::io::Result<UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(unix)]
    s.set_reuse_port(true)?;
    s.set_broadcast(true)?;
    if bind {
        s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, BEACON_PORT)).into())?;
    }
    Ok(s.into())
}

fn beacon(core: &CoreRef) -> Value {
    // Before taking the locks: a second read of a lock this thread holds waits behind a writer
    // that waits for this thread (opening an exhibit while the beacon is sent hung the core).
    let leader = is_leader_role(core);
    let site = core.site.read();
    let ex = core.exhibit.read();
    json!({
        "app": "openexhibit", "v": 1, "machine": site.machine(), "name": util::s(&site.node, "name"), "node": site.node_id(),
        "mode": core.mode.name(), "port": core.port(), "exhibit": ex.as_ref().map(|l| l.id()), "title": ex.as_ref().map(|l| l.title()),
        "revision": ex.as_ref().map(|l| l.revision.clone()), "role": util::s(&site.node, "role"), "leader": leader,
        "addresses": util::lan_addresses(),
    })
}

fn listen(core: CoreRef) {
    let Ok(sock) = make_socket(true) else { return };
    let mut buf = [0u8; 4096];
    loop {
        let Ok((n, from)) = sock.recv_from(&mut buf) else { continue };
        let Ok(mut v) = serde_json::from_slice::<Value>(&buf[..n]) else { continue };
        if util::s(&v, "app") != "openexhibit" || util::s(&v, "machine") == core.site.read().machine() {
            continue;
        }
        let ip = if from.ip().is_loopback() { "127.0.0.1".to_string() } else { from.ip().to_string() };
        v["url"] = json!(format!("http://{}:{}", ip, v["port"]));
        v["seen"] = json!(util::unix_ms());
        let machine = util::s(&v, "machine").to_string();
        core.cluster.inner.lock().peers.insert(machine, v);
    }
}

/// The main computer: role "leader", or role "auto" on the installation's first node.
fn is_leader_role(core: &CoreRef) -> bool {
    let site = core.site.read();
    match util::s(&site.node, "role") {
        "leader" => true,
        "follower" => false,
        _ => {
            let first = core.exhibit.read().as_ref().and_then(|l| {
                let inst = site::effective_installation(&l.doc, &site.profile);
                util::arr(&inst, "nodes").first().map(|n| util::s(n, "id").to_string())
            });
            first.map(|f| f == site.node_id()).unwrap_or(true)
        }
    }
}

// ---------------------------------------------------------------- follower link

/// Keeps a follower connected to its leader (reconnecting as needed).
fn start_link(core: CoreRef) {
    if core.mode == Mode::Studio {
        return;
    }
    let gen = core.cluster.inner.lock().link_gen;
    tokio::spawn(async move {
        loop {
            if core.cluster.inner.lock().link_gen != gen {
                return;
            }
            let key = core.site.read().cluster_key();
            let leader = if !key.is_empty() && !is_leader_role(&core) { find_leader(&core) } else { None };
            match leader {
                Some(url) => {
                    if let Err(e) = follow(&core, &url, &key, gen).await {
                        core.note("warn", format!("Lost the main computer ({url}): {e}"));
                    }
                    let mut inner = core.cluster.inner.lock();
                    inner.follower = false;
                    inner.to_leader = None;
                }
                None => tokio::time::sleep(Duration::from_secs(2)).await,
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
}

fn find_leader(core: &CoreRef) -> Option<String> {
    let site = core.site.read();
    let fixed = util::s(&site.node, "leader");
    if !fixed.is_empty() {
        return Some(if fixed.starts_with("http") { fixed.to_string() } else { format!("http://{fixed}") });
    }
    let exhibit = core.exhibit.read().as_ref().map(|l| l.id());
    let inner = core.cluster.inner.lock();
    inner.peers.values().find(|p| p["leader"].as_bool().unwrap_or(false) && p["mode"] != "studio" && (exhibit.is_none() || p.get("exhibit").and_then(Value::as_str) == exhibit.as_deref())).map(|p| util::s(p, "url").to_string())
}

async fn follow(core: &CoreRef, url: &str, key: &str, gen: u64) -> anyhow::Result<()> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let ws_url = format!("{}/ws/cluster", url.replacen("http", "ws", 1));
    let mut req = ws_url.into_client_request()?;
    req.headers_mut().insert("x-oex-key", key.parse()?);
    let (ws, _) = tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(req)).await??;
    let (mut wtx, mut wrx) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    {
        let mut inner = core.cluster.inner.lock();
        inner.follower = true;
        inner.leader_url = url.to_string();
        inner.to_leader = Some(tx.clone());
    }
    core.note("info", format!("Following the main computer at {url}"));
    let join = {
        let site = core.site.read();
        json!({ "t": "join", "machine": site.machine(), "name": util::s(&site.node, "name"), "node": site.node_id(), "revision": core.exhibit.read().as_ref().map(|l| l.revision.clone()), "monitors": crate::windows::monitors(core) })
    };
    wtx.send(join.to_string().into()).await?;
    let pinger = {
        let tx = tx.clone();
        let core = core.clone();
        tokio::spawn(async move {
            loop {
                let _ = tx.send(json!({ "t": "ping", "t0": core.local_now() }).to_string());
                tokio::time::sleep(Duration::from_millis(1000)).await;
            }
        })
    };
    let mut samples: Vec<(f64, f64)> = Vec::new();
    let result: anyhow::Result<()> = async {
        loop {
            if core.cluster.inner.lock().link_gen != gen {
                return Ok(());
            }
            tokio::select! {
                out = rx.recv() => {
                    let Some(text) = out else { return Ok(()) };
                    wtx.send(text.into()).await?;
                }
                msg = tokio::time::timeout(Duration::from_secs(6), wrx.next()) => {
                    let msg = msg.map_err(|_| anyhow!("no answer for 6 seconds"))?;
                    let Some(msg) = msg else { bail!("closed") };
                    let text = match msg? {
                        tokio_tungstenite::tungstenite::Message::Text(t) => t.to_string(),
                        tokio_tungstenite::tungstenite::Message::Close(_) => bail!("closed by the main computer"),
                        _ => continue,
                    };
                    let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                    on_leader_message(core, v, &mut samples).await;
                }
            }
        }
    }
    .await;
    pinger.abort();
    result
}

async fn on_leader_message(core: &CoreRef, v: Value, samples: &mut Vec<(f64, f64)>) {
    match util::s(&v, "t") {
        "pong" => {
            let t1 = core.local_now();
            let t0 = v["t0"].as_f64().unwrap_or(t1);
            let ts = v["ts"].as_f64().unwrap_or(0.0);
            let rtt = t1 - t0;
            samples.push((rtt, ts - (t0 + t1) / 2.0));
            if samples.len() > 12 {
                samples.remove(0);
            }
            // The sample with the shortest round trip is the most accurate.
            let best = samples.iter().cloned().fold((f64::MAX, 0.0), |a, b| if b.0 < a.0 { b } else { a });
            let mut off = core.clock_offset.lock();
            *off = if *off == 0.0 { best.1 } else { *off * 0.8 + best.1 * 0.2 };
            core.cluster.inner.lock().rtt = rtt;
        }
        "state" => {
            if let Some(st) = v.get("state") {
                core.session.replace(st);
            }
        }
        "params" => {
            let set = v.get("set").and_then(Value::as_object).cloned().unwrap_or_default();
            core.live.apply(core, set, v["reset"].as_bool().unwrap_or(false));
        }
        "exhibit-rev" => {
            let mine = core.exhibit.read().as_ref().map(|l| l.revision.clone());
            if mine.as_deref() != v["revision"].as_str() {
                let core = core.clone();
                tokio::spawn(async move {
                    if let Err(e) = fetch_exhibit(&core).await {
                        core.note("error", format!("Could not copy the exhibit from the main computer: {e:#}"));
                    }
                });
            }
        }
        "site" => {
            if let Some(p) = v.get("profile") {
                let mut s = core.site.write();
                s.set_profile(p.clone());
                let _ = s.save_profile();
            }
            // Projector calibration maps the profile names come from the main computer too.
            let c = core.clone();
            tokio::spawn(async move {
                let (url, key) = (c.cluster.inner.lock().leader_url.clone(), c.site.read().cluster_key());
                crate::calib::sync_from_leader(&c, move |id| {
                    let (url, key) = (url.clone(), key.clone());
                    Box::pin(async move { http_get(&format!("{url}/api/cluster/calib/{id}"), &key).await })
                })
                .await;
            });
            core.broadcast(json!({ "t": "site", "site": core.site.read().profile }));
            if v["rebuild"].as_bool().unwrap_or(false) {
                crate::windows::rebuild(core);
            }
        }
        "hwout" => {
            let core = core.clone();
            let channel = util::s(&v, "channel").to_string();
            let value = v["value"].as_f64().unwrap_or(0.0);
            tokio::spawn(async move { core.hw.output_local(&core, &channel, value).await });
        }
        "hwarm" => {
            let core = core.clone();
            let armed = v["armed"].as_bool().unwrap_or(false);
            tokio::spawn(async move {
                if armed { let _ = core.hw.arm(&core).await; } else { core.hw.disarm_all(&core).await; }
            });
        }
        _ => {
            // Everything else (commands, audience, booth, hardware status) goes to this computer's pages.
            core.broadcast(v);
        }
    }
}

/// Downloads and installs the leader's current exhibit package.
async fn fetch_exhibit(core: &CoreRef) -> anyhow::Result<()> {
    let (url, key) = (core.cluster.inner.lock().leader_url.clone(), core.site.read().cluster_key());
    let tmp = core.data_dir.join(format!("download-{}.oex", util::random_id(6)));
    let resp = http_get(&format!("{url}/api/cluster/package"), &key).await?;
    tokio::fs::write(&tmp, &resp).await?;
    let data_dir = core.data_dir.clone();
    let tmp2 = tmp.clone();
    let loaded = tokio::task::spawn_blocking(move || exhibit::install_package(&data_dir, &tmp2)).await??;
    let _ = std::fs::remove_file(&tmp);
    core.note("info", format!("Installed '{}' from the main computer", loaded.title()));
    api::activate(core, loaded);
    Ok(())
}

// ---------------------------------------------------------------- leader side

async fn ws_cluster(State(core): State<CoreRef>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if !is_cluster(&core, &headers) {
        return (StatusCode::UNAUTHORIZED, "wrong cluster key").into_response();
    }
    ws.on_upgrade(move |socket| lead(core, socket))
}

async fn lead(core: CoreRef, socket: WebSocket) {
    let (mut wtx, mut wrx) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let mut sub = core.hub.subscribe();
    let mut machine = String::new();
    // Start the follower with the current picture.
    let _ = tx.send(json!({ "t": "state", "state": core.session.snapshot() }).to_string());
    let _ = tx.send(json!({ "t": "params", "set": core.live.snapshot(), "reset": true }).to_string());
    let _ = tx.send(json!({ "t": "site", "profile": core.site.read().profile, "rebuild": true }).to_string());
    if let Some(l) = core.exhibit.read().as_ref() {
        let _ = tx.send(json!({ "t": "exhibit-rev", "id": l.id(), "revision": l.revision }).to_string());
    }
    loop {
        tokio::select! {
            m = sub.recv() => match m {
                Ok(m) => {
                    // Local log lines and traces stay on this computer.
                    if m.contains("\"t\":\"log\"") || m.contains("\"t\":\"trace\"") || m.contains("\"t\":\"hello\"") { continue; }
                    if wtx.send(Message::Text(m.to_string().into())).await.is_err() { break; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let _ = tx.send(json!({ "t": "state", "state": core.session.snapshot() }).to_string());
                }
                Err(_) => break,
            },
            out = rx.recv() => {
                let Some(text) = out else { break };
                if wtx.send(Message::Text(text.into())).await.is_err() { break; }
            }
            incoming = wrx.next() => {
                let Some(Ok(Message::Text(text))) = incoming else {
                    if matches!(incoming, Some(Ok(Message::Ping(_)) | Ok(Message::Pong(_)))) { continue; }
                    break;
                };
                let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                match util::s(&v, "t") {
                    "join" => {
                        machine = util::s(&v, "machine").to_string();
                        core.note("info", format!("{} joined as {}", util::s(&v, "name"), util::s(&v, "node")));
                        core.cluster.inner.lock().followers.insert(machine.clone(), Follower { info: v.clone(), tx: tx.clone() });
                        core.broadcast(json!({ "t": "cluster", "cluster": core.cluster.status(&core) }));
                    }
                    "ping" => { let _ = tx.send(json!({ "t": "pong", "t0": v["t0"], "ts": core.now() }).to_string()); }
                    "ev" => core.dispatch(Event::from_json(&v)),
                    "p" => core.live.set(&core, v.get("set").and_then(Value::as_object).cloned().unwrap_or_default()),
                    "act" => core.perform_event(util::arr(&v, "actions"), Event::new(util::s(&v, "kind"), util::s(&v, "source"), "", v.get("value").cloned().unwrap_or(Value::Null))),
                    "ctl-in" => core.controls.input(&core, util::s(&v, "id"), v["value"].as_f64().unwrap_or(0.0)),
                    "relay" => {
                        if let Some(msg) = v.get("msg") {
                            core.broadcast(msg.clone());
                        }
                    }
                    "site-change" => {
                        let rebuild = v["rebuild"].as_bool().unwrap_or(false);
                        if let Err(e) = apply_site_change(&core, v["change"].clone(), rebuild).await {
                            core.note("error", format!("Setup change from a follower failed: {e:#}"));
                        }
                    }
                    "report" => { core.cluster.inner.lock().reports.insert(format!("{}/{}", util::s(&v, "machine"), util::s(&v, "window")), v.clone()); }
                    _ => {}
                }
            }
        }
    }
    if !machine.is_empty() {
        core.cluster.inner.lock().followers.remove(&machine);
        core.note("warn", "A follower computer disconnected");
        core.broadcast(json!({ "t": "cluster", "cluster": core.cluster.status(&core) }));
    }
}

/// Applies a setup change (one output's patch, or a whole profile) for the whole installation.
pub async fn apply_site_change(core: &CoreRef, change: Value, rebuild: bool) -> anyhow::Result<()> {
    let to_leader = core.cluster.inner.lock().to_leader.clone();
    if let Some(tx) = to_leader {
        tx.send(json!({ "t": "site-change", "change": change, "rebuild": rebuild }).to_string()).map_err(|_| anyhow!("not connected to the main computer"))?;
        return Ok(());
    }
    {
        let mut s = core.site.write();
        if let Some(p) = change.get("profile") {
            s.set_profile(p.clone());
        } else {
            let id = util::s(&change, "id").to_string();
            s.patch_output(&id, &change["patch"]);
        }
        s.save_profile()?;
    }
    let profile = core.site.read().profile.clone();
    core.broadcast(json!({ "t": "site", "site": profile }));
    core.cluster.send_to_node("", &json!({ "t": "site", "profile": profile, "rebuild": rebuild }));
    if rebuild {
        crate::windows::rebuild(core);
    }
    Ok(())
}

// ---------------------------------------------------------------- pairing, packages, deploy

pub fn public_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/cluster/pair", post(pair))
        .route("/ws/cluster", get(ws_cluster))
        .route("/api/cluster/package", get(package))
        .route("/api/cluster/calib/{output}", get(calib_file))
        .route("/api/cluster/deploy", post(deploy))
}

pub fn admin_routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/cluster", get(status))
        .route("/api/cluster/pairing", post(start_pairing))
        .route("/api/cluster/join", post(join))
        .route("/api/cluster/leave", post(leave))
        .route("/api/cluster/send", post(send_to_runner))
        .route("/api/cluster/proxy", post(proxy))
}

async fn status(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.cluster.status(&core)))
}

/// Shows a pairing code on the main computer for ten minutes.
async fn start_pairing(State(core): State<CoreRef>) -> ApiResult {
    let code = util::random_digits(6);
    {
        let mut s = core.site.write();
        if s.cluster_key().is_empty() {
            s.node["clusterKey"] = json!(util::random_secret(24));
            s.save_node()?;
        }
    }
    core.cluster.inner.lock().pairing = Some((code.clone(), std::time::Instant::now()));
    Ok(Json(json!({ "code": code })))
}

/// Another computer presents the pairing code and receives the cluster key.
async fn pair(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let ok = {
        let inner = core.cluster.inner.lock();
        inner.pairing.as_ref().map(|(c, at)| at.elapsed() < Duration::from_secs(600) && util::same_secret(c, util::s(&b, "code"))).unwrap_or(false)
    };
    if !ok {
        tokio::time::sleep(Duration::from_secs(1)).await;
        return Err(crate::server::forbidden("Wrong or expired pairing code"));
    }
    core.note("info", format!("Paired with {}", util::s(&b, "name")));
    Ok(Json(json!({ "key": core.site.read().cluster_key(), "leader": format!("http://{}:{}", util::lan_addresses().first().cloned().unwrap_or("127.0.0.1".into()), core.port()) })))
}

/// This computer (or Studio) joins an installation using the code shown on its main computer.
async fn join(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let url = util::s(&b, "url");
    let url = if url.starts_with("http") { url.to_string() } else { format!("http://{url}") };
    let resp = http_post(&format!("{url}/api/cluster/pair"), "", &json!({ "code": util::s(&b, "code"), "name": util::s(&core.site.read().node, "name") })).await?;
    let v: Value = serde_json::from_slice(&resp)?;
    let key = util::s(&v, "key").to_string();
    if key.is_empty() {
        fail!("{}", util::s(&v, "error"));
    }
    {
        let mut s = core.site.write();
        s.node["clusterKey"] = json!(key);
        if core.mode != Mode::Studio {
            s.node["role"] = json!("follower");
            s.node["leader"] = json!(url.trim_start_matches("http://"));
        }
        s.save_node()?;
    }
    core.cluster.node_changed(&core);
    Ok(Json(json!({ "ok": true })))
}

async fn leave(State(core): State<CoreRef>) -> ApiResult {
    {
        let mut s = core.site.write();
        s.node["role"] = json!("auto");
        s.node["leader"] = json!("");
        s.save_node()?;
    }
    core.cluster.node_changed(&core);
    Ok(Json(json!({ "ok": true })))
}

/// The leader's exhibit as a package (built once per revision).
/// A follower copies a projector calibration map.
async fn calib_file(State(core): State<CoreRef>, headers: HeaderMap, UrlPath(output): UrlPath<String>) -> Response {
    if !is_cluster(&core, &headers) {
        return (StatusCode::UNAUTHORIZED, "wrong cluster key").into_response();
    }
    match crate::calib::read(&core, &output) {
        Some(v) => Json(v).into_response(),
        None => (StatusCode::NOT_FOUND, "not calibrated").into_response(),
    }
}

async fn package(State(core): State<CoreRef>, headers: HeaderMap, req: Request) -> Response {
    if !is_cluster(&core, &headers) {
        return (StatusCode::UNAUTHORIZED, "wrong cluster key").into_response();
    }
    let Some(l) = core.exhibit.read().clone() else { return (StatusCode::NOT_FOUND, "no exhibit").into_response() };
    let cache = core.data_dir.join("cache");
    let _ = std::fs::create_dir_all(&cache);
    let file = cache.join(format!("{}.oex", &l.revision[..16.min(l.revision.len())]));
    if !file.exists() {
        let (dir, doc, out) = (l.dir.clone(), l.doc.clone(), file.clone());
        match tokio::task::spawn_blocking(move || exhibit::export_package(&dir, &doc, &out)).await {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => return (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")).into_response(),
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        }
    }
    crate::server::serve_path(file, req).await
}

/// Studio (or another computer) sends a package; this computer installs and plays it.
async fn deploy(State(core): State<CoreRef>, headers: HeaderMap, body: Body) -> ApiResult {
    if !is_cluster(&core, &headers) {
        return Err(crate::server::forbidden("wrong cluster key"));
    }
    let tmp = core.data_dir.join(format!("upload-{}.oex", util::random_id(6)));
    {
        use tokio::io::AsyncWriteExt;
        let mut f = tokio::fs::File::create(&tmp).await?;
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await {
            f.write_all(&chunk.map_err(|e| anyhow!("{e}"))?).await?;
        }
        f.flush().await?;
    }
    let (data_dir, t) = (core.data_dir.clone(), tmp.clone());
    let loaded = tokio::task::spawn_blocking(move || exhibit::install_package(&data_dir, &t)).await??;
    let _ = std::fs::remove_file(&tmp);
    let _ = util::write_json(&core.data_dir.join("last.json"), &json!({ "path": loaded.dir }), false);
    let summary = loaded.summary();
    core.note("info", format!("Received '{}' from Studio", loaded.title()));
    api::activate(&core, loaded);
    Ok(Json(summary))
}

/// Studio: export the open exhibit and send it to a Runner.
async fn send_to_runner(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let l = core.exhibit.read().clone().ok_or_else(|| anyhow!("No exhibit is open"))?;
    let doc = b.get("doc").cloned().unwrap_or(l.doc.clone());
    let url = util::s(&b, "url").to_string();
    let key = core.site.read().cluster_key();
    if key.is_empty() {
        fail!("Pair Studio with the Runner first (Runner: Setup → Network → Pair)");
    }
    let file = core.data_dir.join(format!("send-{}.oex", util::random_id(6)));
    let (dir, f2) = (l.dir.clone(), file.clone());
    tokio::task::spawn_blocking(move || exhibit::export_package(&dir, &doc, &f2)).await??;
    let data = tokio::fs::read(&file).await?;
    let _ = std::fs::remove_file(&file);
    let resp = http_post_bytes(&format!("{url}/api/cluster/deploy"), &key, data).await?;
    Ok(Json(serde_json::from_slice(&resp).unwrap_or(json!({ "ok": true }))))
}

/// Studio and follower setup screens reach another computer's setup API through their own core.
async fn proxy(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let path = util::s(&b, "path");
    let allowed = ["/api/site", "/api/windows/", "/api/runner/installed", "/api/info", "/api/cluster", "/api/hw"];
    if !allowed.iter().any(|p| path.starts_with(p)) || path.contains("..") {
        fail!("not allowed: {path}");
    }
    let url = format!("{}{}", util::s(&b, "url").trim_end_matches('/'), path);
    let key = core.site.read().cluster_key();
    let resp = if util::s(&b, "method") == "GET" { http_get(&url, &key).await? } else { http_post(&url, &key, b.get("body").unwrap_or(&Value::Null)).await? };
    Ok(Json(serde_json::from_slice(&resp).context("bad answer")?))
}

// ---------------------------------------------------------------- tiny HTTP client (std + tokio)

async fn http_get(url: &str, key: &str) -> anyhow::Result<Vec<u8>> {
    http(url, "GET", key, None).await
}

async fn http_post(url: &str, key: &str, body: &Value) -> anyhow::Result<Vec<u8>> {
    http(url, "POST", key, Some(("application/json", body.to_string().into_bytes()))).await
}

async fn http_post_bytes(url: &str, key: &str, body: Vec<u8>) -> anyhow::Result<Vec<u8>> {
    http(url, "POST", key, Some(("application/octet-stream", body))).await
}

/// Minimal HTTP/1.1 client for LAN calls between OpenExhibit computers (no TLS, no redirects).
async fn http(url: &str, method: &str, key: &str, body: Option<(&str, Vec<u8>)>) -> anyhow::Result<Vec<u8>> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let rest = url.strip_prefix("http://").ok_or_else(|| anyhow!("only http:// addresses"))?;
    let (host, path) = rest.split_once('/').map(|(h, p)| (h.to_string(), format!("/{p}"))).unwrap_or((rest.to_string(), "/".into()));
    let mut stream = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect(&host)).await.map_err(|_| anyhow!("{host} does not answer"))??;
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nx-oex-key: {key}\r\n");
    if let Some((ct, data)) = &body {
        head.push_str(&format!("Content-Type: {ct}\r\nContent-Length: {}\r\n", data.len()));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if let Some((_, data)) = body {
        stream.write_all(&data).await?;
    }
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(600), stream.read_to_end(&mut raw)).await.map_err(|_| anyhow!("timed out"))??;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or_else(|| anyhow!("bad HTTP answer"))?;
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let mut data = raw[split + 4..].to_vec();
    if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        data = dechunk(&data);
    }
    let status: u16 = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    if !(200..300).contains(&status) {
        let msg = serde_json::from_slice::<Value>(&data).ok().map(|v| util::s(&v, "error").to_string()).unwrap_or_else(|| String::from_utf8_lossy(&data).chars().take(200).collect());
        bail!("{status}: {msg}");
    }
    Ok(data)
}

fn dechunk(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let Some(line_end) = data.windows(2).position(|w| w == b"\r\n") else { break };
        let size = usize::from_str_radix(String::from_utf8_lossy(&data[..line_end]).trim(), 16).unwrap_or(0);
        if size == 0 {
            break;
        }
        let start = line_end + 2;
        if data.len() < start + size {
            break;
        }
        out.extend_from_slice(&data[start..start + size]);
        data = &data[(start + size + 2).min(data.len())..];
    }
    out
}

/// Runs the cluster services for this process.
pub fn init(core: &CoreRef) {
    start(core.clone());
    let _ = Arc::strong_count(core);
}
