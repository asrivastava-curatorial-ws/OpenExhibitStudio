//! Museum hub: one place to watch and run every exhibit of a museum — exhibit computers (other
//! OpenExhibit Runners), projectors (PJLink), and other computers and devices. Status at a glance,
//! power and restarts, a weekly schedule (with closed days), maintenance notes, an issue list and
//! visitor counts. Kept on this computer (data folder: hub/hub.json).

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub mod lights;
pub mod records;
pub mod staff;

#[derive(Default)]
pub struct Hub {
    /// Latest status of each component: { online, at, … }.
    status: Mutex<HashMap<String, Value>>,
    lock: Mutex<()>,
    /// This computer's exhibit use today: (date, visits, presses).
    usage: Mutex<(String, u64, u64)>,
    /// Exhibit computers' use as last written to hub.json (written again only when it changes).
    last_usage: Mutex<HashMap<String, Value>>,
    /// Failed staff sign-ins (time of each) by name, to slow guessing.
    pub fails: Mutex<HashMap<String, Vec<u64>>>,
    /// DMX levels the hub's lights hold now, by universe.
    light: Mutex<HashMap<u16, [u8; 512]>>,
    /// Bumped by every change of the lights, so an older fade stops.
    light_rev: std::sync::atomic::AtomicU64,
    /// Levels set live in Studio (light id → channel values), shown instead of the running preset.
    live: Mutex<Option<Value>>,
}

fn path(core: &CoreRef) -> std::path::PathBuf {
    core.data_dir.join("hub").join("hub.json")
}

pub fn load(core: &CoreRef) -> Value {
    let mut v = util::read_json(&path(core)).ok().filter(Value::is_object).unwrap_or_else(|| json!({}));
    for k in ["components", "issues", "schedule", "closed", "counters", "counts", "trackers", "entries", "users", "sessions"] {
        if !v.get(k).is_some_and(Value::is_array) {
            v[k] = json!([]);
        }
    }
    for k in ["maintenance", "history", "usage"] {
        if !v.get(k).is_some_and(Value::is_object) {
            v[k] = json!({});
        }
    }
    if !v.get("lighting").is_some_and(Value::is_object) {
        v["lighting"] = json!({});
    }
    for k in ["lights", "presets", "faders"] {
        if !v["lighting"].get(k).is_some_and(Value::is_array) {
            v["lighting"][k] = json!([]);
        }
    }
    v
}

fn save(core: &CoreRef, v: &Value) -> Result<()> {
    let p = path(core);
    std::fs::create_dir_all(p.parent().unwrap())?;
    util::write_json(&p, v, true)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Changes hub.json under a lock.
pub fn change<T>(core: &CoreRef, f: impl FnOnce(&mut Value) -> Result<T>) -> Result<T> {
    let _g = core.museum.lock.lock();
    let mut v = load(core);
    let out = f(&mut v)?;
    save(core, &v)?;
    Ok(out)
}

pub fn now_ms() -> u64 {
    util::unix_ms()
}

// ---------------------------------------------------------------- talking to components

/// PJLink (class 1) over TCP 4352: commands in order on one connection, with the password
/// digest when the projector asks for it.
pub async fn pjlink(host: &str, password: &str, commands: &[&str]) -> Result<Vec<String>> {
    let addr = if host.contains(':') { host.to_string() } else { format!("{host}:4352") };
    let stream = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(&addr)).await.map_err(|_| anyhow!("{host} does not answer"))??;
    let (r, mut w) = stream.into_split();
    let mut r = BufReader::new(r);
    let mut line = Vec::new();
    let hello = read_line(&mut r, &mut line).await?;
    let mut prefix = String::new();
    if let Some(rand) = hello.strip_prefix("PJLINK 1 ") {
        use md5::{Digest, Md5};
        let digest = Md5::digest(format!("{}{password}", rand.trim()).as_bytes());
        prefix = digest.iter().map(|b| format!("{b:02x}")).collect();
    } else if !hello.starts_with("PJLINK 0") {
        bail!("not a PJLink projector ({hello})");
    }
    let mut out = Vec::new();
    for (i, c) in commands.iter().enumerate() {
        let msg = if i == 0 { format!("{prefix}{c}\r") } else { format!("{c}\r") };
        w.write_all(msg.as_bytes()).await?;
        let answer = read_line(&mut r, &mut line).await?;
        if answer.contains("ERRA") {
            bail!("wrong projector password");
        }
        out.push(answer);
    }
    Ok(out)
}

async fn read_line(r: &mut BufReader<tokio::net::tcp::OwnedReadHalf>, line: &mut Vec<u8>) -> Result<String> {
    line.clear();
    tokio::time::timeout(Duration::from_secs(3), r.read_until(b'\r', line)).await.map_err(|_| anyhow!("no answer"))??;
    Ok(String::from_utf8_lossy(line).trim().to_string())
}

/// The value after `=` in a PJLink answer ("%1POWR=1" → "1").
fn pj_value(a: &str) -> &str {
    a.split_once('=').map(|x| x.1).unwrap_or("")
}

/// Wake-on-LAN magic packet to the broadcast address.
pub fn wake(mac: &str) -> Result<()> {
    let bytes: Vec<u8> = mac.split([':', '-']).filter_map(|h| u8::from_str_radix(h, 16).ok()).collect();
    if bytes.len() != 6 {
        bail!("give the MAC address as 6 pairs like 00:11:22:33:44:55");
    }
    let mut packet = vec![0xffu8; 6];
    for _ in 0..16 {
        packet.extend_from_slice(&bytes);
    }
    let sock = std::net::UdpSocket::bind("0.0.0.0:0")?;
    sock.set_broadcast(true)?;
    sock.send_to(&packet, "255.255.255.255:9")?;
    sock.send_to(&packet, "255.255.255.255:7")?;
    Ok(())
}

async fn reachable(host: &str, port: u16) -> bool {
    matches!(tokio::time::timeout(Duration::from_millis(1500), tokio::net::TcpStream::connect((host, port))).await, Ok(Ok(_)))
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        crate::data::tls_provider();
        reqwest::Client::builder().timeout(Duration::from_secs(4)).no_proxy().build().expect("client")
    })
}

/// A projector's PJLink address: host, and its port when set (4352 otherwise).
fn pj_addr(c: &Value) -> String {
    match c.get("port").and_then(Value::as_u64).filter(|p| *p > 0) {
        Some(p) => format!("{}:{p}", s(c, "host")),
        None => s(c, "host").to_string(),
    }
}

fn runner_url(c: &Value) -> String {
    let port = c.get("port").and_then(Value::as_u64).filter(|p| *p > 0).unwrap_or(8790);
    format!("http://{}:{port}", s(c, "host"))
}

/// What one component is doing now.
async fn poll(core: &CoreRef, c: &Value) -> Value {
    let host = s(c, "host");
    let at = now_ms();
    if host.is_empty() && s(c, "kind") != "serial" {
        return json!({ "online": false, "at": at, "error": "no address" });
    }
    match s(c, "kind") {
        "runner" => {
            let key = core.site.read().cluster_key();
            let r = http().get(format!("{}/api/cluster/hub", runner_url(c))).header("x-oex-key", key).send().await;
            match r {
                Ok(r) if r.status().is_success() => {
                    let mut v: Value = r.bytes().await.ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
                    v["online"] = json!(true);
                    v["at"] = json!(at);
                    v
                }
                Ok(r) if r.status() == StatusCode::UNAUTHORIZED => json!({ "online": true, "at": at, "error": "not paired: pair this computer with it (same installation key)" }),
                Ok(r) => json!({ "online": true, "at": at, "error": format!("answered {}", r.status()) }),
                Err(_) => json!({ "online": false, "at": at }),
            }
        }
        "projector" => match pjlink(&pj_addr(c), s(c, "password"), &["%1POWR ?", "%1LAMP ?", "%1ERST ?", "%1INPT ?"]).await {
            Ok(a) => {
                let power = match pj_value(&a[0]) { "0" => "off", "1" => "on", "2" => "cooling", "3" => "warming", x => x }.to_string();
                let lamp = pj_value(&a[1]).split_whitespace().next().and_then(|h| h.parse::<u64>().ok());
                let errs = pj_value(&a[2]);
                let names = ["fan", "lamp", "temperature", "cover", "filter", "other"];
                let problems: Vec<String> = errs.chars().zip(names).filter(|(ch, _)| *ch == '1' || *ch == '2').map(|(ch, n)| format!("{n}{}", if ch == '2' { " error" } else { " warning" })).collect();
                json!({ "online": true, "at": at, "power": power, "lampHours": lamp, "problems": problems, "input": pj_value(&a[3]) })
            }
            Err(e) => json!({ "online": false, "at": at, "error": e.to_string() }),
        },
        "serial" if host.is_empty() || host == "local" => {
            let port = s(c, "serialPort").to_string();
            let present = tokio::task::spawn_blocking(move || serialport::available_ports().map(|l| l.iter().any(|p| p.port_name == port)).unwrap_or(false)).await.unwrap_or(false);
            json!({ "online": present, "at": at, "error": if present { Value::Null } else { json!(format!("no serial port {} on this computer", s(c, "serialPort"))) } })
        }
        "serial" => {
            // Cabled to an exhibit computer: online while that computer answers.
            let key = core.site.read().cluster_key();
            let ok = http().get(format!("{}/api/cluster/hub", runner_url(c))).header("x-oex-key", key).send().await.map(|r| r.status().is_success()).unwrap_or(false);
            json!({ "online": ok, "at": at })
        }
        _ => {
            let port = c.get("port").and_then(Value::as_u64).unwrap_or(0) as u16;
            let ports: Vec<u16> = if port > 0 { vec![port] } else { vec![22, 80, 445, 3389] };
            let mut online = false;
            for p in ports {
                if reachable(host, p).await {
                    online = true;
                    break;
                }
            }
            json!({ "online": online, "at": at })
        }
    }
}

/// Runs an action on one component.
pub async fn act(core: &CoreRef, c: &Value, action: &str) -> Result<()> {
    match (s(c, "kind"), action) {
        (_, "wake") => wake(s(c, "mac")),
        ("projector", "on" | "projector-on") => pjlink(&pj_addr(c), s(c, "password"), &["%1POWR 1"]).await.map(|_| ()),
        ("projector", "off" | "projector-off" | "shutdown") => pjlink(&pj_addr(c), s(c, "password"), &["%1POWR 0"]).await.map(|_| ()),
        ("projector", "mute") => pjlink(&pj_addr(c), s(c, "password"), &["%1AVMT 31"]).await.map(|_| ()),
        ("projector", "unmute") => pjlink(&pj_addr(c), s(c, "password"), &["%1AVMT 30"]).await.map(|_| ()),
        ("serial", a @ ("on" | "off" | "projector-on" | "projector-off" | "shutdown" | "mute" | "unmute")) => serial_send(core, c, &serial_codes(c, a)?).await,
        ("runner", "on") => wake(s(c, "mac")).or(Ok(())),
        ("runner", cmd @ ("restart" | "displays-on" | "displays-off" | "shutdown" | "reboot")) => {
            let key = core.site.read().cluster_key();
            let r = http().post(format!("{}/api/cluster/hub", runner_url(c))).header("x-oex-key", key).header("content-type", "application/json").body(json!({ "cmd": cmd }).to_string()).send().await?;
            if !r.status().is_success() {
                bail!("{} answered {}", s(c, "name"), r.status());
            }
            Ok(())
        }
        (kind, a) => bail!("{a} is not something a {kind} can do"),
    }
}

/// Serial (RS-232) projector protocols: (id, name) for the hub's list.
pub const SERIAL_PROTOCOLS: &[(&str, &str)] = &[("epson", "Epson (ESC/VP21)"), ("benq", "BenQ"), ("optoma", "Optoma"), ("nec", "NEC"), ("panasonic", "Panasonic"), ("custom", "Your own commands")];

/// The bytes a serial projector needs for an action: its protocol's command, or the component's own
/// (cmdOn, cmdOff, cmdMute, cmdUnmute, written with \r, \n, \t and \xHH escapes).
pub fn serial_codes(c: &Value, action: &str) -> Result<Vec<u8>> {
    let a = match action {
        "shutdown" | "projector-off" => "off",
        "projector-on" => "on",
        x => x,
    };
    let text: String = match (s(c, "protocol"), a) {
        ("epson", "on") => "PWR ON\\r".into(),
        ("epson", "off") => "PWR OFF\\r".into(),
        ("epson", "mute") => "MUTE ON\\r".into(),
        ("epson", "unmute") => "MUTE OFF\\r".into(),
        ("benq", "on") => "\\r*pow=on#\\r".into(),
        ("benq", "off") => "\\r*pow=off#\\r".into(),
        ("benq", "mute") => "\\r*blank=on#\\r".into(),
        ("benq", "unmute") => "\\r*blank=off#\\r".into(),
        ("optoma", "on") => "~0000 1\\r".into(),
        ("optoma", "off") => "~0000 0\\r".into(),
        ("optoma", "mute") => "~0002 1\\r".into(),
        ("optoma", "unmute") => "~0002 0\\r".into(),
        ("nec", "on") => "\\x02\\x00\\x00\\x00\\x00\\x02".into(),
        ("nec", "off") => "\\x02\\x01\\x00\\x00\\x00\\x03".into(),
        ("nec", "mute") => "\\x02\\x10\\x00\\x00\\x00\\x12".into(),
        ("nec", "unmute") => "\\x02\\x11\\x00\\x00\\x00\\x13".into(),
        ("panasonic", "on") => "\\x02PON\\x03".into(),
        ("panasonic", "off") => "\\x02POF\\x03".into(),
        ("panasonic", "mute") => "\\x02OSH:1\\x03".into(),
        ("panasonic", "unmute") => "\\x02OSH:0\\x03".into(),
        (_, a) => s(c, match a { "on" => "cmdOn", "off" => "cmdOff", "mute" => "cmdMute", _ => "cmdUnmute" }).to_string(),
    };
    let bytes = unescape(&text);
    if bytes.is_empty() {
        bail!("no command for “{a}”: write one in the projector's settings");
    }
    Ok(bytes)
}

/// Text with \r, \n, \t, \\ and \xHH escapes as bytes.
pub fn unescape(t: &str) -> Vec<u8> {
    let b = t.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' && i + 1 < b.len() {
            match b[i + 1] {
                b'r' => { out.push(b'\r'); i += 2; continue; }
                b'n' => { out.push(b'\n'); i += 2; continue; }
                b't' => { out.push(b'\t'); i += 2; continue; }
                b'\\' => { out.push(b'\\'); i += 2; continue; }
                b'x' if i + 3 < b.len() => {
                    if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&b[i + 2..i + 4]).unwrap_or(""), 16) {
                        out.push(v);
                        i += 4;
                        continue;
                    }
                }
                _ => {}
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// Writes bytes to a serial port on this computer.
pub async fn serial_write(port: &str, baud: u32, bytes: &[u8]) -> Result<()> {
    let (port, bytes) = (port.to_string(), bytes.to_vec());
    tokio::task::spawn_blocking(move || -> Result<()> {
        use std::io::Write;
        let mut p = serialport::new(&port, baud).timeout(Duration::from_millis(800)).open().map_err(|e| anyhow!("cannot open {port}: {e}"))?;
        p.write_all(&bytes)?;
        p.flush()?;
        Ok(())
    })
    .await?
}

/// Sends a serial projector its bytes: on this computer, or through the Runner it is cabled to.
async fn serial_send(core: &CoreRef, c: &Value, bytes: &[u8]) -> Result<()> {
    let baud = c.get("baud").and_then(Value::as_u64).unwrap_or(9600) as u32;
    if s(c, "host").is_empty() || s(c, "host") == "local" {
        return serial_write(s(c, "serialPort"), baud, bytes).await;
    }
    let key = core.site.read().cluster_key();
    let r = http().post(format!("{}/api/cluster/hub", runner_url(c))).header("x-oex-key", key).header("content-type", "application/json")
        .body(json!({ "cmd": "serial", "port": s(c, "serialPort"), "baud": baud, "hex": hex::encode(bytes) }).to_string()).send().await?;
    if !r.status().is_success() {
        bail!("{} answered {}", s(c, "name"), r.status());
    }
    Ok(())
}

/// The components, with a serial projector's address taken from the exhibit computer it is cabled to.
pub fn components(hub: &Value) -> Vec<Value> {
    let all = util::arr(hub, "components");
    all.iter()
        .map(|c| {
            let mut c = c.clone();
            if s(&c, "kind") == "serial" {
                match all.iter().find(|r| s(r, "id") == s(&c, "via") && s(r, "kind") == "runner") {
                    Some(r) => {
                        c["host"] = json!(s(r, "host"));
                        c["port"] = r.get("port").cloned().unwrap_or(json!(8790));
                    }
                    None => c["host"] = json!(""),
                }
            }
            c
        })
        .collect()
}

/// Components a target names: "all", "group:<name>", "kind:<kind>" or one id.
pub fn targets(hub: &Value, target: &str) -> Vec<Value> {
    components(hub)
        .into_iter()
        .filter(|c| match target {
            "all" => true,
            t if t.starts_with("group:") => s(c, "group") == &t[6..],
            t if t.starts_with("kind:") => s(c, "kind") == &t[5..],
            t => s(c, "id") == t,
        })
        .collect()
}

// ---------------------------------------------------------------- background: status and schedule

pub fn start(core: &CoreRef) {
    let c = core.clone();
    tokio::spawn(async move {
        lights::restore(&c);
        loop {
            let hub = load(&c);
            let comps = components(&hub);
            let polls = comps.iter().map(|comp| {
                let core = c.clone();
                let comp = comp.clone();
                async move { (s(&comp, "id").to_string(), poll(&core, &comp).await) }
            });
            let results = futures_util::future::join_all(polls).await;
            store_status(&c, results);
            run_schedule(&c).await;
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
}

impl Hub {
    pub fn snapshot(&self) -> Value {
        Value::Object(self.status.lock().iter().map(|(k, v)| (k.clone(), v.clone())).collect())
    }

    /// Counts this computer's exhibit use: visits (an idle exhibit woken) and presses (buttons, hotspots).
    pub fn note_event(&self, kind: &str) {
        if kind != "visit" && kind != "press" {
            return;
        }
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let mut u = self.usage.lock();
        if u.0 != today {
            *u = (today, 0, 0);
        }
        if kind == "visit" { u.1 += 1 } else { u.2 += 1 }
    }

    /// Today's use (date, visits, presses).
    pub fn usage_today(&self) -> Value {
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let u = self.usage.lock();
        if u.0 == today { json!({ "date": today, "visits": u.1, "presses": u.2 }) } else { json!({ "date": today, "visits": 0, "presses": 0 }) }
    }
}

/// Runs schedule entries that are due today (once each), except on closed days.
async fn run_schedule(core: &CoreRef) {
    let now = chrono::Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    let hm = now.format("%H:%M").to_string();
    let dow = chrono::Datelike::weekday(&now).num_days_from_sunday() as u64;
    let hub = load(core);
    if util::arr(&hub, "closed").iter().any(|d| d.as_str() == Some(&today)) {
        return;
    }
    let due: Vec<Value> = util::arr(&hub, "schedule")
        .iter()
        .filter(|e| e.get("enabled").and_then(Value::as_bool).unwrap_or(true))
        .filter(|e| util::arr(e, "days").iter().any(|d| d.as_u64() == Some(dow)))
        .filter(|e| s(e, "time") <= hm.as_str() && s(e, "last") != today)
        // Only entries from the last 10 minutes: a computer started late does not replay the morning.
        .filter(|e| minutes(&hm) - minutes(s(e, "time")) <= 10)
        .cloned()
        .collect();
    for e in due {
        let _ = change(core, |v| {
            if let Some(x) = v["schedule"].as_array_mut().and_then(|a| a.iter_mut().find(|x| s(x, "id") == s(&e, "id"))) {
                x["last"] = json!(today);
            }
            Ok(())
        });
        for c in targets(&hub, s(&e, "target")) {
            let core2 = core.clone();
            let action = s(&e, "action").to_string();
            tokio::spawn(async move {
                if let Err(err) = act(&core2, &c, &action).await {
                    core2.note("warn", format!("Hub schedule: {} {}: {err}", s(&c, "name"), action));
                }
            });
        }
        core.note("info", format!("Hub schedule: {} → {}", s(&e, "action"), s(&e, "target")));
    }
}

/// Keeps what components are doing: their latest status, the times they went on or offline (history)
/// and exhibit computers' use today; tells Studio.
fn store_status(core: &CoreRef, results: Vec<(String, Value)>) {
    if results.is_empty() {
        return;
    }
    let mut flips: Vec<(String, bool)> = vec![];
    let mut use_today: Vec<(String, Value)> = vec![];
    let changed = {
        let mut st = core.museum.status.lock();
        let mut changed = false;
        for (id, v) in results {
            let was = st.get(&id).map(|x| x["online"].clone());
            if was.as_ref() != Some(&v["online"]) {
                changed = true;
                flips.push((id.clone(), v["online"].as_bool().unwrap_or(false)));
            }
            if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
                let mut last = core.museum.last_usage.lock();
                if last.get(&id) != Some(u) {
                    last.insert(id.clone(), u.clone());
                    use_today.push((id.clone(), u.clone()));
                }
            }
            st.insert(id, v);
        }
        changed
    };
    if !flips.is_empty() || !use_today.is_empty() {
        let _ = change(core, |v| {
            record_history(v, &flips, now_ms());
            for (id, u) in &use_today {
                let date = s(u, "date").to_string();
                if !date.is_empty() {
                    v["usage"][id.as_str()][date.as_str()] = json!({ "visits": u["visits"], "presses": u["presses"] });
                }
            }
            Ok(())
        });
    }
    core.broadcast(json!({ "t": "hub", "status": core.museum.snapshot(), "changed": changed }));
}

/// Appends status changes ([time, online]) to each component's history, keeping 31 days.
pub fn record_history(v: &mut Value, flips: &[(String, bool)], at: u64) {
    let since = at.saturating_sub(31 * 86_400_000);
    for (id, online) in flips {
        let h = v["history"].as_object_mut().unwrap().entry(id.clone()).or_insert_with(|| json!([]));
        if let Some(list) = h.as_array_mut() {
            list.push(json!([at, online]));
            // Keep the last change before the window (it says how the window started).
            let first_in = list.iter().position(|x| x[0].as_u64().unwrap_or(0) >= since).unwrap_or(list.len());
            if first_in > 1 {
                list.drain(0..first_in - 1);
            }
        }
    }
}

fn minutes(hm: &str) -> i64 {
    let (h, m) = hm.split_once(':').unwrap_or(("0", "0"));
    h.parse::<i64>().unwrap_or(0) * 60 + m.parse::<i64>().unwrap_or(0)
}

// ---------------------------------------------------------------- API (Studio's Hub workspace)

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/hub", get(get_all))
        .route("/api/hub/components", post(put_component))
        .route("/api/hub/components/{id}", delete(del_component))
        .route("/api/hub/act", post(act_api))
        .route("/api/hub/maintenance", post(maintenance))
        .route("/api/hub/issues", post(put_issue))
        .route("/api/hub/issues/{id}", delete(del_issue))
        .route("/api/hub/schedule", post(put_schedule))
        .route("/api/hub/counters", post(put_counters))
        .route("/api/hub/count", post(count))
        .route("/api/hub/counts.csv", get(counts_csv))
        .route("/api/hub/serial-ports", get(serial_ports))
        .merge(staff::admin_routes())
        .merge(records::admin_routes())
        .merge(lights::admin_routes())
}

/// What a Runner tells the hub about itself, and the hub's commands to it (installation key).
pub fn public_routes() -> Router<CoreRef> {
    Router::new().route("/api/cluster/hub", get(runner_status).post(runner_command)).merge(staff::public_routes())
}

const MASK: &str = "••••••";

/// Serial ports of this computer (for projectors cabled to it).
async fn serial_ports() -> ApiResult {
    let ports = tokio::task::spawn_blocking(|| serialport::available_ports().unwrap_or_default().into_iter().map(|p| p.port_name).collect::<Vec<_>>()).await.unwrap_or_default();
    Ok(Json(json!({ "ports": ports })))
}

async fn get_all(State(core): State<CoreRef>) -> ApiResult {
    let mut v = load(&core);
    if let Some(list) = v["components"].as_array_mut() {
        for c in list {
            if !s(c, "password").is_empty() {
                c["password"] = json!(MASK);
            }
        }
    }
    v["status"] = core.museum.snapshot();
    v["key"] = json!(!core.site.read().cluster_key().is_empty());
    v["users"] = json!(util::arr(&v, "users").iter().map(staff::public_user).collect::<Vec<_>>());
    v.as_object_mut().unwrap().remove("sessions");
    v["live"] = core.museum.live.lock().clone().unwrap_or(Value::Null);
    v["serialProtocols"] = json!(SERIAL_PROTOCOLS.iter().map(|(id, name)| json!([id, name])).collect::<Vec<_>>());
    Ok(Json(v))
}

async fn put_component(State(core): State<CoreRef>, Json(mut b): Json<Value>) -> ApiResult {
    if s(&b, "name").trim().is_empty() {
        return Err(anyhow!("give it a name").into());
    }
    let id = if s(&b, "id").is_empty() { format!("H{}", util::random_id(6)) } else { s(&b, "id").to_string() };
    b["id"] = json!(id);
    let comp = b.clone();
    change(&core, move |v| {
        let list = v["components"].as_array_mut().unwrap();
        match list.iter_mut().find(|c| s(c, "id") == id) {
            Some(c) => {
                let old_pw = s(c, "password").to_string();
                *c = comp;
                if s(c, "password") == MASK {
                    c["password"] = json!(old_pw);
                }
            }
            None => list.push(comp),
        }
        Ok(())
    })?;
    // Look at it straight away.
    let c = b.clone();
    let core2 = core.clone();
    tokio::spawn(async move {
        let c = components(&load(&core2)).into_iter().find(|x| s(x, "id") == s(&c, "id")).unwrap_or(c);
        let st = poll(&core2, &c).await;
        store_status(&core2, vec![(s(&c, "id").to_string(), st)]);
    });
    Ok(Json(json!({ "id": s(&b, "id") })))
}

async fn del_component(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    change(&core, |v| {
        v["components"].as_array_mut().unwrap().retain(|c| s(c, "id") != id);
        v["maintenance"].as_object_mut().unwrap().remove(&id);
        Ok(())
    })?;
    core.museum.status.lock().remove(&id);
    Ok(Json(json!({ "ok": true })))
}

/// `{ target, action }`: wake, on, off, restart, displays-on/off, shutdown, reboot, mute, unmute.
async fn act_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let hub = load(&core);
    let list = targets(&hub, s(&b, "target"));
    let (done, errors) = run_act(&core, list, s(&b, "action")).await?;
    Ok(Json(json!({ "done": done, "errors": errors })))
}

/// Runs an action on components and looks at them again soon: (done, errors).
pub async fn run_act(core: &CoreRef, list: Vec<Value>, action: &str) -> Result<(usize, Vec<String>)> {
    if list.is_empty() {
        bail!("nothing to do that to");
    }
    let mut errors = vec![];
    for c in &list {
        if let Err(e) = act(core, c, action).await {
            errors.push(format!("{}: {e}", s(c, "name")));
        }
    }
    let done = list.len() - errors.len();
    // Look again soon, so the cards show the change.
    let core2 = core.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(600)).await;
        let mut results = vec![];
        for c in list {
            results.push((s(&c, "id").to_string(), poll(&core2, &c).await));
        }
        store_status(&core2, results);
    });
    Ok((done, errors))
}

/// `{ component, status?, note?, by? }`
async fn maintenance(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    maint_note(&core, s(&b, "component"), s(&b, "status"), s(&b, "note"), s(&b, "by"))?;
    Ok(Json(json!({ "ok": true })))
}

/// Sets a component's maintenance status and/or adds a note to its log.
pub fn maint_note(core: &CoreRef, id: &str, status: &str, note: &str, by: &str) -> Result<()> {
    const STATUSES: [&str; 4] = ["working", "attention", "broken", "off"];
    if !status.is_empty() && !STATUSES.contains(&status) {
        bail!("unknown status {status}");
    }
    change(core, |v| {
        if !util::arr(v, "components").iter().any(|c| s(c, "id") == id) {
            bail!("no such component");
        }
        let m = v["maintenance"].as_object_mut().unwrap();
        let entry = m.entry(id.to_string()).or_insert_with(|| json!({ "status": "working", "log": [] }));
        if !status.is_empty() {
            entry["status"] = json!(status);
            entry["log"].as_array_mut().unwrap().push(json!({ "at": now_ms(), "text": format!("Status: {status}"), "by": by }));
        }
        if !note.trim().is_empty() {
            entry["log"].as_array_mut().unwrap().push(json!({ "at": now_ms(), "text": note.trim(), "by": by }));
        }
        Ok(())
    })
}

async fn put_issue(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let by = s(&b, "by").to_string();
    let id = save_issue(&core, &b, &by, true)?;
    Ok(Json(json!({ "id": id })))
}

/// Adds or changes an issue: `{ id?, title, details, priority, status, components, note? }`. With
/// `full` (Studio, technicians) everything may change; otherwise a new issue starts open and an
/// existing one only takes a note. Its files, notes, reporter and dates are kept.
pub fn save_issue(core: &CoreRef, b: &Value, by: &str, full: bool) -> Result<String> {
    let id = if s(b, "id").is_empty() { format!("I{}", util::random_id(6)) } else { s(b, "id").to_string() };
    let now = now_ms();
    let note = s(b, "note").trim().chars().take(4000).collect::<String>();
    change(core, |v| {
        let list = v["issues"].as_array_mut().unwrap();
        let existing = list.iter().position(|x| s(x, "id") == id);
        if existing.is_none() && s(b, "title").trim().is_empty() {
            bail!("say what is wrong");
        }
        let mut issue = match existing {
            Some(k) => list[k].clone(),
            None => json!({ "id": id, "created": now, "by": by, "files": [], "notes": [], "status": "open" }),
        };
        // Only what the body says changes (a note alone leaves the rest).
        if existing.is_none() || full {
            if !s(b, "title").trim().is_empty() {
                issue["title"] = json!(s(b, "title").trim());
            }
            if b.get("details").is_some() || existing.is_none() {
                issue["details"] = json!(s(b, "details"));
            }
            if b.get("priority").is_some() || existing.is_none() {
                issue["priority"] = json!(match s(b, "priority") { p @ ("low" | "high") => p, _ => "normal" });
            }
            if b.get("components").is_some() || existing.is_none() {
                issue["components"] = json!(util::arr(b, "components").iter().filter_map(Value::as_str).collect::<Vec<_>>());
            }
        }
        if full {
            if b.get("status").is_some() || existing.is_none() {
                let status = match s(b, "status") { st @ ("working" | "done") => st, _ => "open" };
                if status == "done" && s(&issue, "status") != "done" {
                    issue["closedAt"] = json!(now);
                }
                if status != "done" {
                    issue.as_object_mut().unwrap().remove("closedAt");
                }
                issue["status"] = json!(status);
            }
        } else if existing.is_some() && note.is_empty() {
            bail!("only a technician can change an issue: add a note instead");
        }
        if !note.is_empty() {
            if !issue.get("notes").is_some_and(Value::is_array) {
                issue["notes"] = json!([]);
            }
            issue["notes"].as_array_mut().unwrap().push(json!({ "at": now, "by": by, "text": note }));
        }
        issue["updated"] = json!(now);
        match existing {
            Some(k) => list[k] = issue,
            None => list.push(issue),
        }
        Ok(())
    })?;
    Ok(id)
}

async fn del_issue(State(core): State<CoreRef>, Path(id): Path<String>) -> ApiResult {
    change(&core, |v| {
        v["issues"].as_array_mut().unwrap().retain(|x| s(x, "id") != id);
        Ok(())
    })?;
    records::drop_files(&core, &id);
    Ok(Json(json!({ "ok": true })))
}

/// `{ schedule: [...], closed: [...] }`
async fn put_schedule(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    change(&core, |v| {
        if let Some(list) = b.get("schedule").and_then(Value::as_array) {
            let old = v["schedule"].as_array().cloned().unwrap_or_default();
            v["schedule"] = Value::Array(list.iter().map(|e| {
                let mut e = e.clone();
                if s(&e, "id").is_empty() {
                    e["id"] = json!(format!("W{}", util::random_id(6)));
                }
                // Keep when it last ran, so saving does not run it again today.
                if let Some(o) = old.iter().find(|o| s(o, "id") == s(&e, "id")) {
                    e["last"] = o.get("last").cloned().unwrap_or(Value::Null);
                }
                e
            }).collect());
        }
        if let Some(c) = b.get("closed").filter(|c| c.is_array()) {
            v["closed"] = c.clone();
        }
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

async fn put_counters(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    change(&core, |v| {
        v["counters"] = b.get("counters").cloned().filter(Value::is_array).unwrap_or(json!([]));
        Ok(())
    })?;
    Ok(Json(json!({ "ok": true })))
}

/// `{ counter, n }` (n may be negative to correct a mistake).
async fn count(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let total = count_now(&core, s(&b, "counter"), b.get("n").and_then(Value::as_i64).unwrap_or(1), s(&b, "by"))?;
    Ok(Json(json!({ "today": total })))
}

/// Adds visitors to a counter; returns its total today.
pub fn count_now(core: &CoreRef, counter: &str, n: i64, by: &str) -> Result<i64> {
    if n == 0 || n.abs() > 1000 {
        bail!("count 1 to 1000 at a time");
    }
    change(core, |v| {
        if !util::arr(v, "counters").iter().any(|c| s(c, "id") == counter) {
            bail!("no such counter");
        }
        let mut entry = json!({ "counter": counter, "at": now_ms(), "n": n });
        if !by.is_empty() {
            entry["by"] = json!(by);
        }
        v["counts"].as_array_mut().unwrap().push(entry);
        let today = chrono::Local::now().date_naive();
        Ok(util::arr(v, "counts").iter().filter(|c| s(c, "counter") == counter).filter(|c| {
            chrono::DateTime::from_timestamp_millis(c["at"].as_i64().unwrap_or(0)).map(|t| t.with_timezone(&chrono::Local).date_naive() == today).unwrap_or(false)
        }).map(|c| c["n"].as_i64().unwrap_or(0)).sum::<i64>())
    })
}

/// Visitors counted today, by counter.
pub fn counted_today(v: &Value) -> Map<String, Value> {
    let today = chrono::Local::now().date_naive();
    let mut out = Map::new();
    for c in util::arr(v, "counts") {
        let day = chrono::DateTime::from_timestamp_millis(c["at"].as_i64().unwrap_or(0)).map(|t| t.with_timezone(&chrono::Local).date_naive());
        if day == Some(today) {
            let e = out.entry(s(c, "counter").to_string()).or_insert(json!(0));
            *e = json!(e.as_i64().unwrap_or(0) + c["n"].as_i64().unwrap_or(0));
        }
    }
    out
}

async fn counts_csv(State(core): State<CoreRef>) -> Response {
    let v = load(&core);
    let names: HashMap<String, String> = util::arr(&v, "counters").iter().map(|c| (s(c, "id").to_string(), s(c, "name").to_string())).collect();
    // Per day and counter.
    let mut days: std::collections::BTreeMap<(String, String), i64> = Default::default();
    for c in util::arr(&v, "counts") {
        let day = chrono::DateTime::from_timestamp_millis(c["at"].as_i64().unwrap_or(0)).map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default();
        *days.entry((day, names.get(s(c, "counter")).cloned().unwrap_or_default())).or_default() += c["n"].as_i64().unwrap_or(0);
    }
    let mut out = String::from("\u{feff}date,counter,visitors\n");
    for ((day, name), n) in days {
        out.push_str(&format!("{day},\"{}\",{n}\n", name.replace('"', "\"\"")));
    }
    ([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"visitor-counts.csv\"")], out).into_response()
}

// ---------------------------------------------------------------- the Runner side

async fn runner_status(State(core): State<CoreRef>, headers: HeaderMap) -> Response {
    if !crate::server::is_cluster(&core, &headers) {
        return (StatusCode::UNAUTHORIZED, "wrong installation key").into_response();
    }
    let ex = core.exhibit.read();
    let log = core.log.lock();
    let problems: Vec<Value> = log.iter().rev().filter(|e| matches!(s(e, "level"), "error" | "warn")).take(5).cloned().collect();
    let mut v = Map::new();
    v.insert("exhibit".into(), json!(ex.as_ref().map(|l| l.title()).unwrap_or_default()));
    v.insert("version".into(), json!(core.version));
    v.insert("mode".into(), json!(core.mode.name()));
    v.insert("uptime".into(), json!((core.now() / 1000.0).round()));
    v.insert("displays".into(), json!(core.displays_on()));
    v.insert("problems".into(), Value::Array(problems));
    v.insert("machine".into(), json!(core.site.read().machine()));
    v.insert("usage".into(), core.museum.usage_today());
    Json(Value::Object(v)).into_response()
}

async fn runner_command(State(core): State<CoreRef>, headers: HeaderMap, Json(b): Json<Value>) -> Response {
    if !crate::server::is_cluster(&core, &headers) {
        return (StatusCode::UNAUTHORIZED, "wrong installation key").into_response();
    }
    let cmd = s(&b, "cmd");
    let r: Result<()> = match cmd {
        // Load the exhibit again from disk: a fresh start of the show.
        "restart" => crate::api::reload_current(&core),
        "displays-on" | "displays-off" => crate::api::set_displays(&core, cmd == "displays-on"),
        "shutdown" | "reboot" => power(cmd),
        "serial" => match hex::decode(s(&b, "hex")) {
            Ok(bytes) => serial_write(s(&b, "port"), b.get("baud").and_then(Value::as_u64).unwrap_or(9600) as u32, &bytes).await,
            Err(_) => Err(anyhow!("bad bytes")),
        },
        _ => Err(anyhow!("unknown command {cmd}")),
    };
    match r {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

/// Turns this computer off or restarts it (the operating system decides whether it may).
fn power(cmd: &str) -> Result<()> {
    let off = cmd == "shutdown";
    #[cfg(target_os = "windows")]
    let (prog, args): (&str, Vec<&str>) = ("shutdown", if off { vec!["/s", "/t", "5"] } else { vec!["/r", "/t", "5"] });
    #[cfg(target_os = "macos")]
    let (prog, args): (&str, Vec<&str>) = ("osascript", vec!["-e", if off { "tell app \"System Events\" to shut down" } else { "tell app \"System Events\" to restart" }]);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let (prog, args): (&str, Vec<&str>) = ("systemctl", vec![if off { "poweroff" } else { "reboot" }]);
    std::process::Command::new(prog).args(args).spawn().map_err(|e| anyhow!("{prog}: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serial_projector_commands() {
        let epson = json!({ "kind": "serial", "protocol": "epson" });
        assert_eq!(serial_codes(&epson, "on").unwrap(), b"PWR ON\r");
        assert_eq!(serial_codes(&epson, "projector-off").unwrap(), b"PWR OFF\r");
        let nec = json!({ "protocol": "nec" });
        assert_eq!(serial_codes(&nec, "off").unwrap(), vec![0x02, 0x01, 0, 0, 0, 0x03]);
        let own = json!({ "protocol": "custom", "cmdOn": "\\x02PON\\x03", "cmdOff": "" });
        assert_eq!(serial_codes(&own, "on").unwrap(), vec![0x02, b'P', b'O', b'N', 0x03]);
        assert!(serial_codes(&own, "off").is_err());
        assert_eq!(unescape("a\\tb\\\\c\\n\\xZZ\\x4"), b"a\tb\\c\n\\xZZ\\x4");
    }

    #[test]
    fn status_history_keeps_a_month() {
        let mut v = json!({ "history": {} });
        let day = 86_400_000u64;
        record_history(&mut v, &[("a".into(), true)], 1000 * day);
        record_history(&mut v, &[("a".into(), false)], 1010 * day);
        record_history(&mut v, &[("a".into(), true)], 1040 * day);
        record_history(&mut v, &[("a".into(), false)], 1045 * day);
        // The change from day 1010 says how the window (from day 1014) started; day 1000 goes.
        let h = v["history"]["a"].as_array().unwrap();
        assert_eq!(h.len(), 3);
        assert_eq!(h[0], json!([1010 * day, false]));
        let comps = components(&json!({ "components": [
            { "id": "r", "kind": "runner", "host": "10.0.0.5", "port": 8790 },
            { "id": "p", "kind": "serial", "via": "r", "serialPort": "COM3" },
            { "id": "q", "kind": "serial", "via": "", "serialPort": "/dev/ttyUSB0" },
        ] }));
        assert_eq!(comps[1]["host"], json!("10.0.0.5"));
        assert_eq!(comps[2]["host"], json!(""));
    }

    #[tokio::test]
    async fn pjlink_with_a_password() {
        // A pretend projector: asks for a digest of "498e4a67" + "JBMIAProjectorLink".
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let (r, mut w) = s.into_split();
            let mut r = BufReader::new(r);
            w.write_all(b"PJLINK 1 498e4a67\r").await.unwrap();
            let mut line = Vec::new();
            r.read_until(b'\r', &mut line).await.unwrap();
            // The PJLink specification's example digest for this pair.
            let ok = String::from_utf8_lossy(&line).starts_with("5d8409bc1c3fa39749434aa3a5c38682%1POWR ?");
            w.write_all(if ok { b"%1POWR=1\r" } else { b"PJLINK ERRA\r" }).await.unwrap();
            line.clear();
            r.read_until(b'\r', &mut line).await.unwrap();
            w.write_all(b"%1LAMP=1234 1\r").await.unwrap();
        });
        let a = pjlink(&addr.to_string(), "JBMIAProjectorLink", &["%1POWR ?", "%1LAMP ?"]).await.unwrap();
        assert_eq!(pj_value(&a[0]), "1");
        assert_eq!(pj_value(&a[1]), "1234 1");
        assert!(wake("00:11:22:33:44").is_err());
    }
}
