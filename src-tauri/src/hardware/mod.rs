//! Hardware gateway: devices declared in the exhibit (Arduino, ESP32, Firmata boards, MQTT, OSC,
//! DMX, Modbus, MIDI, HID, TCP/UDP) become input channels for rules and output channels that
//! rules can drive. Outputs switch only while armed; every disconnect disarms everything.

pub mod protocols;
mod transports;

use crate::core::{Core, CoreRef};
use crate::server::ApiResult;
use crate::session::Event;
use crate::util::{self, arr, f, s};
use anyhow::anyhow;
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::mpsc;

pub enum Cmd {
    Out { channel: String, address: String, value: f64 },
    Arm,
    Disarm,
}

#[derive(Default)]
pub struct Gateway {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    gen: u64,
    armed: bool,
    devices: Vec<Value>,
    local: HashMap<String, mpsc::UnboundedSender<Cmd>>,
    status: HashMap<String, Value>,
    values: HashMap<String, f64>,
    pending: HashMap<String, Value>,
    outputs: HashMap<String, f64>,
    cond: HashMap<String, Cond>,
    last_out: HashMap<String, f64>,
    warned: f64,
}

#[derive(Default, Clone)]
struct Cond {
    smoothed: Option<f64>,
    emitted: Option<f64>,
    candidate: Option<(f64, f64)>,
}

impl Gateway {
    pub fn status(&self) -> Value {
        let inner = self.inner.lock();
        json!({
            "armed": inner.armed,
            "devices": inner.devices.iter().map(|d| {
                let id = s(d, "id");
                json!({ "id": id, "name": s(d, "name"), "transport": s(d, "transport"), "node": s(d, "node"), "local": inner.local.contains_key(id), "status": inner.status.get(id).cloned().unwrap_or(json!({ "state": "idle" })) })
            }).collect::<Vec<_>>(),
            "values": inner.values, "outputs": inner.outputs,
        })
    }

    /// (Re)starts the devices of this computer from the exhibit's device list.
    pub fn configure(&self, core: &CoreRef, doc: &Value) {
        let devices = arr(doc, "devices").to_vec();
        let (my_node, first_node, overrides) = {
            let site = core.site.read();
            let inst = crate::site::effective_installation(doc, &site.profile);
            (site.node_id(), arr(&inst, "nodes").first().map(|n| s(n, "id").to_string()).unwrap_or_default(), site.profile.get("devices").cloned().unwrap_or(json!({})))
        };
        let known_node = arr(doc.get("installation").unwrap_or(&Value::Null), "nodes").iter().any(|n| s(n, "id") == my_node);
        let me = if known_node { my_node } else { first_node };
        let gen = {
            let mut inner = self.inner.lock();
            // Same devices and settings: nothing to restart.
            if inner.devices == devices && !inner.local.is_empty() {
                return;
            }
            inner.gen += 1;
            inner.armed = false;
            inner.local.clear(); // dropping the senders stops the old device tasks
            inner.status.clear();
            inner.devices = devices.clone();
            inner.gen
        };
        for d in devices {
            let node = s(&d, "node");
            if !(node.is_empty() || node == me) || matches!(s(&d, "transport"), "virtual" | "vision") {
                continue;
            }
            let id = s(&d, "id").to_string();
            let mut settings = d.get("settings").cloned().unwrap_or(json!({}));
            if let (Some(base), Some(ov)) = (settings.as_object_mut(), overrides.get(&id).and_then(Value::as_object)) {
                for (k, v) in ov {
                    base.insert(k.clone(), v.clone());
                }
            }
            let (tx, rx) = mpsc::unbounded_channel();
            self.inner.lock().local.insert(id.clone(), tx);
            transports::spawn(core.clone(), d, settings, gen, rx);
        }
        core.broadcast(json!({ "t": "hw", "hw": self.status() }));
    }

    fn alive(&self, gen: u64) -> bool {
        self.inner.lock().gen == gen
    }

    fn set_status(&self, core: &Core, device: &str, state: &str, message: &str) {
        let changed = {
            let mut inner = self.inner.lock();
            let new = json!({ "state": state, "message": message, "at": util::unix_ms() });
            let old = inner.status.insert(device.to_string(), new.clone());
            old.map(|o| o["state"] != new["state"] || o["message"] != new["message"]).unwrap_or(true)
        };
        if changed {
            if state == "error" || state == "lost" {
                core.note("warn", format!("Device {device}: {message}"));
            }
            core.broadcast(json!({ "t": "hw", "hw": self.status() }));
        }
    }

    /// A raw input value from a device: conditioning, then an `input` event for rules.
    pub fn input(&self, core: &CoreRef, device: &str, channel: &str, raw: Value) {
        let def = {
            let inner = self.inner.lock();
            inner.devices.iter().find(|d| s(d, "id") == device).and_then(|d| arr(d, "channels").iter().find(|c| s(c, "name") == channel || (!s(c, "address").is_empty() && s(c, "address") == channel)).cloned())
        };
        let (name, value) = match (&def, util::num(&raw)) {
            (Some(c), Some(x)) => {
                let x = x * f(c, "scale", 1.0) + f(c, "offset", 0.0);
                match self.condition(s(c, "name"), x, c, core.now()) {
                    Some(v) => (s(c, "name").to_string(), util::json_num(v)),
                    None => return,
                }
            }
            (Some(c), None) => (s(c, "name").to_string(), raw),
            // Undeclared channels are accepted from "name value" sketches for quick tests.
            (None, _) => (channel.to_string(), raw),
        };
        self.note_value(core, &name, &value);
        core.dispatch(Event::new("input", &name, "", value.clone()));
        // Book pages: a channel called "page" (sensor, RFID, camera markers) also raises a page event.
        if name == "page" {
            core.dispatch(Event::new("page", "page", "", value));
        }
    }

    /// Remembers a channel value for gauges and charts on every page.
    pub fn note_value(&self, _core: &Core, channel: &str, value: &Value) {
        let mut inner = self.inner.lock();
        if let Some(x) = util::num(value) {
            inner.values.insert(channel.to_string(), x);
        }
        inner.pending.insert(channel.to_string(), value.clone());
    }

    /// Smoothing (exponential), deadband (epsilon) and debounce (stable for N ms).
    fn condition(&self, name: &str, x: f64, c: &Value, now: f64) -> Option<f64> {
        let mut inner = self.inner.lock();
        let st = inner.cond.entry(name.to_string()).or_default();
        let alpha = f(c, "smooth", 0.0).clamp(0.0, 0.99);
        let v = match st.smoothed {
            Some(prev) if alpha > 0.0 => prev * alpha + x * (1.0 - alpha),
            _ => x,
        };
        st.smoothed = Some(v);
        let debounce = f(c, "debounceMs", 0.0);
        if debounce > 0.0 {
            match st.candidate {
                Some((cand, since)) if (cand - v).abs() < 1e-9 => {
                    if now - since < debounce {
                        return None;
                    }
                }
                _ => {
                    st.candidate = Some((v, now));
                    return None;
                }
            }
        }
        let eps = f(c, "epsilon", 0.0);
        if let Some(prev) = st.emitted {
            if (prev - v).abs() < eps.max(1e-12) {
                return None;
            }
        }
        st.emitted = Some(v);
        Some(v)
    }

    pub async fn arm(&self, core: &CoreRef) -> anyhow::Result<()> {
        if crate::site::operator_password_set(&core.data_dir) && core.kiosk {
            // In kiosk mode arming happens from the operator panel (already unlocked).
        }
        let senders: Vec<_> = {
            let mut inner = self.inner.lock();
            inner.armed = true;
            inner.local.values().cloned().collect()
        };
        for tx in senders {
            let _ = tx.send(Cmd::Arm);
        }
        core.cluster.send_to_node("", &json!({ "t": "hwarm", "armed": true }));
        core.note("info", "Outputs armed");
        core.broadcast(json!({ "t": "hw", "hw": self.status() }));
        Ok(())
    }

    pub async fn disarm_all(&self, core: &CoreRef) {
        let senders: Vec<_> = {
            let mut inner = self.inner.lock();
            let was = inner.armed;
            inner.armed = false;
            inner.outputs.clear();
            if !was && inner.local.is_empty() {
                return;
            }
            inner.local.values().cloned().collect()
        };
        for tx in senders {
            let _ = tx.send(Cmd::Disarm);
        }
        core.cluster.send_to_node("", &json!({ "t": "hwarm", "armed": false }));
        core.broadcast(json!({ "t": "hw", "hw": self.status() }));
    }

    fn owner(&self, channel: &str) -> Option<(String, String, Value)> {
        let inner = self.inner.lock();
        inner.devices.iter().find_map(|d| arr(d, "channels").iter().find(|c| s(c, "name") == channel && s(c, "direction") == "out").map(|c| (s(d, "id").to_string(), s(d, "node").to_string(), c.clone())))
    }

    /// Sends an output on this computer (the leader routes outputs of other computers to them).
    pub async fn output_local(&self, core: &CoreRef, channel: &str, value: f64) {
        let Some((device, _, def)) = self.owner(channel) else { return };
        let v = value.clamp(f(&def, "min", f64::MIN), f(&def, "max", f64::MAX));
        let tx = {
            let mut inner = self.inner.lock();
            if !inner.armed {
                return;
            }
            // At most 50 changes per second per channel.
            let now = core.now();
            if inner.last_out.get(channel).map(|t| now - t < 20.0).unwrap_or(false) {
                return;
            }
            inner.last_out.insert(channel.to_string(), now);
            inner.outputs.insert(channel.to_string(), v);
            inner.local.get(&device).cloned()
        };
        match tx {
            Some(tx) => {
                let _ = tx.send(Cmd::Out { channel: channel.to_string(), address: s(&def, "address").to_string(), value: v });
            }
            None if self.inner.lock().devices.iter().any(|d| s(d, "id") == device && matches!(s(d, "transport"), "virtual" | "vision")) => {}
            None => return,
        }
        core.broadcast(json!({ "t": "out", "channel": channel, "value": v }));
    }

    /// A command to a 5Dx theatre device (play with a code, pause, resume, stop, restart, sync, black) from an
    /// exhibit action or a cue; like outputs it needs the outputs armed. Theatres on other computers get it through
    /// the cluster as an output on the device's channel for that command, when it has one.
    pub async fn theatre(&self, core: &CoreRef, device: &str, command: &str, value: f64) {
        let (known, node, channel) = {
            let inner = self.inner.lock();
            match inner.devices.iter().find(|d| s(d, "id") == device || s(d, "name") == device) {
                Some(d) => (true, s(d, "node").to_string(), arr(d, "channels").iter().find(|c| s(c, "direction") == "out" && s(c, "address") == command).map(|c| s(c, "name").to_string())),
                None => (false, String::new(), None),
            }
        };
        if !known {
            core.note("warn", format!("No 5Dx theatre called '{device}' in Hardware"));
            return;
        }
        if !crate::fivedx::COMMANDS.contains(&command) {
            core.note("warn", format!("Unknown 5Dx command '{command}'"));
            return;
        }
        let mine = { let site = core.site.read(); node.is_empty() || node == site.node_id() };
        if !mine {
            match channel {
                Some(c) => core.output(&c, value).await,
                None => core.note("warn", format!("The 5Dx theatre '{device}' is on another computer and has no '{command}' channel")),
            }
            return;
        }
        let tx = {
            let inner = self.inner.lock();
            if !inner.armed {
                drop(inner);
                core.note("warn", "Outputs are not armed — arm them in Hardware (Studio) or the operator panel (Runner) to control the 4D theatre");
                return;
            }
            inner.devices.iter().find(|d| s(d, "id") == device || s(d, "name") == device).and_then(|d| inner.local.get(s(d, "id")).cloned())
        };
        match tx {
            Some(tx) => {
                let _ = tx.send(Cmd::Out { channel: channel.unwrap_or_else(|| command.to_string()), address: command.to_string(), value });
            }
            None => core.note("warn", format!("The 5Dx theatre '{device}' is not connected")),
        }
    }

    fn virtual_input(&self, core: &CoreRef, channel: &str, value: Value) {
        self.note_value(core, channel, &value);
        core.dispatch(Event::new("input", channel, "", value));
    }
}

impl Core {
    /// Output from a rule. Outputs of devices on other computers go through the cluster.
    pub async fn output(self: &CoreRef, channel: &str, value: f64) {
        let Some((_, node, _)) = self.hw.owner(channel) else {
            self.note("warn", format!("No output channel called '{channel}'"));
            return;
        };
        if !self.hw.inner.lock().armed {
            let now = self.now();
            let mut inner = self.hw.inner.lock();
            if now - inner.warned > 3000.0 {
                inner.warned = now;
                drop(inner);
                self.note("warn", "Outputs are not armed — arm them in Hardware (Studio) or the operator panel (Runner)");
            }
            self.broadcast(json!({ "t": "out", "channel": channel, "value": value, "blocked": true }));
            return;
        }
        let mine = { let site = self.site.read(); node.is_empty() || node == site.node_id() };
        if mine || !self.cluster.send_to_node(&node, &json!({ "t": "hwout", "channel": channel, "value": value })) {
            self.hw.output_local(self, channel, value).await;
        }
    }
}

/// Sends sensor values to pages ~30 times a second.
pub fn start(core: &CoreRef) {
    let core = core.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(33));
        loop {
            tick.tick().await;
            let pending = std::mem::take(&mut core.hw.inner.lock().pending);
            if !pending.is_empty() {
                core.broadcast(json!({ "t": "ch", "values": pending, "at": core.now() }));
            }
        }
    });
}

// ---------------------------------------------------------------- API

pub fn routes() -> Router<crate::core::CoreRef> {
    Router::new()
        .route("/api/hw", get(status))
        .route("/api/hw/ports", get(ports))
        .route("/api/hw/arm", post(arm))
        .route("/api/hw/disarm", post(disarm))
        .route("/api/hw/virtual", post(virtual_input))
        .route("/api/hw/settings", post(settings))
        .route("/api/hw/firmware", post(firmware))
        .route("/api/hw/sketch", post(save_sketch))
        .route("/api/hw/theatre", post(theatre_info))
}

/// A 5Dx theatre device as Studio sees it: the server's health, its published programmes and the show now.
/// `{ device }` (an exhibit device), or `{ url, user, password }` to try settings before keeping them.
async fn theatre_info(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let mut st = b.clone();
    if let Some(id) = b.get("device").and_then(Value::as_str) {
        let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone()).unwrap_or(Value::Null);
        let d = arr(&doc, "devices").iter().find(|d| s(d, "id") == id).cloned().ok_or_else(|| anyhow!("no device {id}"))?;
        st = d.get("settings").cloned().unwrap_or(json!({}));
        let site = core.site.read();
        if let (Some(base), Some(ov)) = (st.as_object_mut(), site.profile.get("devices").and_then(|x| x.get(id)).and_then(Value::as_object)) {
            for (k, v) in ov {
                base.insert(k.clone(), v.clone());
            }
        }
    }
    let password = crate::data::with_secrets(&core, s(&st, "password"));
    let user = if s(&st, "user").is_empty() { "operator" } else { s(&st, "user") };
    let mut t = crate::fivedx::Theatre::new(s(&st, "url"), user, &password);
    let health = t.health().await?;
    let programmes = t.programmes().await?;
    let state = t.state().await?;
    let devices = t.devices().await.unwrap_or(Value::Null);
    Ok(Json(json!({ "health": health, "programmes": programmes, "state": state, "devices": devices, "url": t.base() })))
}

async fn status(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.hw.status()))
}

async fn ports() -> ApiResult {
    let serial: Vec<Value> = tokio_serial::available_ports().unwrap_or_default().into_iter().map(|p| {
        let detail = match p.port_type {
            tokio_serial::SerialPortType::UsbPort(u) => json!({ "usb": true, "vid": u.vid, "pid": u.pid, "product": u.product, "manufacturer": u.manufacturer, "serial": u.serial_number }),
            _ => json!({ "usb": false }),
        };
        json!({ "port": p.port_name, "detail": detail })
    }).collect();
    let midi_in: Vec<String> = midir::MidiInput::new("openexhibit-list").map(|m| m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect()).unwrap_or_default();
    let midi_out: Vec<String> = midir::MidiOutput::new("openexhibit-list").map(|m| m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect()).unwrap_or_default();
    let hid: Vec<Value> = tokio::task::spawn_blocking(|| hidapi::HidApi::new().map(|api| api.device_list().map(|d| json!({ "vid": d.vendor_id(), "pid": d.product_id(), "product": d.product_string(), "manufacturer": d.manufacturer_string() })).collect()).unwrap_or_default()).await.unwrap_or_default();
    Ok(Json(json!({ "serial": serial, "midiIn": midi_in, "midiOut": midi_out, "hid": hid })))
}

async fn arm(State(core): State<CoreRef>) -> ApiResult {
    core.hw.arm(&core).await?;
    Ok(Json(core.hw.status()))
}

async fn disarm(State(core): State<CoreRef>) -> ApiResult {
    core.hw.disarm_all(&core).await;
    Ok(Json(core.hw.status()))
}

async fn virtual_input(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.hw.virtual_input(&core, s(&b, "channel"), b.get("value").cloned().unwrap_or(Value::Null));
    Ok(Json(json!({ "ok": true })))
}

/// Site settings for a device (port, host, credentials): stored with the site, not the exhibit.
async fn settings(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "device").to_string();
    {
        let mut site = core.site.write();
        let devices = site.profile["devices"].as_object_mut().ok_or_else(|| anyhow!("no site profile"))?;
        devices.insert(id, b.get("settings").cloned().unwrap_or(json!({})));
        site.save_profile()?;
    }
    let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone());
    if let Some(doc) = doc {
        core.hw.inner.lock().devices.clear(); // force a restart with the new settings
        core.hw.configure(&core, &doc);
    }
    Ok(Json(core.hw.status()))
}

/// Writes the firmware that ships with the app (sketches and the OpenExhibitProtocol library) to
/// `<data>/firmware`, where Arduino CLI can compile it and the ESP32 Wi-Fi settings can be edited.
/// Files are refreshed with each new version of the app, except `settings.h`, which is the site's.
pub fn prepare_firmware(data_dir: &std::path::Path) -> anyhow::Result<std::path::PathBuf> {
    let root = data_dir.join("firmware");
    let files = crate::server::embedded_files("firmware/");
    anyhow::ensure!(!files.is_empty(), "this build has no firmware files");
    for (rel, bytes) in files {
        if rel.starts_with("blockly/") {
            continue;
        }
        let target = util::safe_join(&root, &rel).ok_or_else(|| anyhow!("bad firmware path {rel}"))?;
        if target.file_name().and_then(|n| n.to_str()) == Some("settings.h") && target.exists() {
            continue;
        }
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir)?;
        }
        if std::fs::read(&target).ok().as_deref() != Some(bytes.as_slice()) {
            std::fs::write(&target, &bytes)?;
        }
    }
    Ok(root)
}

/// Saves a sketch made in the block editor as `<folder>/<name>/<name>.ino` (Arduino's layout).
async fn save_sketch(Json(b): Json<Value>) -> ApiResult {
    let name: String = s(&b, "name").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    let name = if name.is_empty() { "ExhibitInputs".to_string() } else { name };
    let folder = std::path::PathBuf::from(s(&b, "folder"));
    if !folder.is_dir() {
        return Err(anyhow!("choose an existing folder").into());
    }
    let dir = folder.join(&name);
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{name}.ino"));
    std::fs::write(&file, s(&b, "code"))?;
    Ok(Json(json!({ "ok": true, "path": file, "folder": dir })))
}

/// Compiles or uploads firmware with Arduino CLI when it is installed. `sketch` empty means the
/// OpenExhibit firmware for the chosen board (ExhibitUno for AVR boards, ExhibitESP32 for ESP32).
async fn firmware(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let action = s(&b, "action");
    let board = s(&b, "board");
    let fqbn = match board {
        "uno" => "arduino:avr:uno",
        "nano" => "arduino:avr:nano",
        "mega" => "arduino:avr:mega",
        "esp32" => "esp32:esp32:esp32",
        other if other.contains(':') => other,
        _ => "arduino:avr:uno",
    };
    let root = prepare_firmware(&core.data_dir)?;
    let builtin = root.join(if fqbn.starts_with("esp32:") { "ExhibitESP32" } else { "ExhibitUno" });
    if action == "prepare" {
        return Ok(Json(json!({
            "ok": true, "dir": root, "sketch": builtin, "libraries": root.join("libraries"),
            "settings": root.join("ExhibitESP32").join("settings.h"),
        })));
    }
    let sketch = if s(&b, "sketch").is_empty() { builtin.to_string_lossy().to_string() } else { s(&b, "sketch").to_string() };
    let libraries = root.join("libraries").to_string_lossy().to_string();
    let args: Vec<String> = match action {
        "list" => vec!["board".into(), "list".into(), "--format".into(), "json".into()],
        "compile" => vec!["compile".into(), "--fqbn".into(), fqbn.into(), "--libraries".into(), libraries, sketch],
        "upload" => {
            if s(&b, "port").is_empty() {
                return Err(anyhow!("choose the board's port").into());
            }
            vec!["compile".into(), "--upload".into(), "--fqbn".into(), fqbn.into(), "--port".into(), s(&b, "port").into(), "--libraries".into(), libraries, sketch]
        }
        _ => return Err(anyhow!("unknown action").into()),
    };
    let out = tokio::process::Command::new("arduino-cli").args(&args).output().await.map_err(|_| anyhow!("Arduino CLI is not installed (https://arduino.github.io/arduino-cli/)"))?;
    Ok(Json(json!({ "ok": out.status.success(), "command": format!("arduino-cli {}", args.join(" ")), "stdout": String::from_utf8_lossy(&out.stdout), "stderr": String::from_utf8_lossy(&out.stderr) })))
}
