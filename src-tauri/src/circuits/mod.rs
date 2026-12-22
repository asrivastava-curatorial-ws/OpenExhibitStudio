//! Electronics exhibits: runs circuit programs (simulator, live test over USB, Raspberry Pi GPIO),
//! relays events from uploaded boards, uploads programs and the live firmware.

pub mod board;
pub mod repl;
pub mod vm;

use crate::core::{CoreRef, Mode};
use crate::server::ApiResult;
use crate::session::Event;
use crate::util::{self, s};
use anyhow::{anyhow, bail};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use vm::{Out, Vm, V};

enum Ctl {
    Stop,
    Inputs(Value),
    Message(String, V),
    /// Operations from a program running in Studio (code simulation or a live test of code).
    Ext(Vec<Value>),
    /// That program reads its inputs (and the messages the exhibit sent it).
    Read(tokio::sync::oneshot::Sender<Value>),
}

struct Run {
    tx: mpsc::Sender<Ctl>,
    /// sim, serial, gpio or link.
    kind: String,
    port: String,
    /// Started by the exhibit (stopped when another exhibit loads) rather than by Studio.
    exhibit: bool,
    since: u64,
}

#[derive(Default)]
pub struct Circuits {
    runs: Mutex<HashMap<String, Run>>,
}

/// Where a circuit's board is plugged in on this computer (the site's Hardware settings win).
fn port_of(core: &CoreRef, circuit: &Value) -> String {
    let id = s(circuit, "id");
    let site = core.site.read();
    let p = site.profile.get("devices").and_then(|d| d.get(format!("circuit:{id}"))).map(|d| s(d, "port").to_string()).unwrap_or_default();
    if p.is_empty() {
        s(circuit, "port").to_string()
    } else {
        p
    }
}

fn log(core: &CoreRef, id: &str, kind: &str, text: &str) {
    core.broadcast(json!({ "t": "circ-log", "id": id, "kind": kind, "text": text, "at": util::unix_ms() }));
}

impl Circuits {
    pub fn status(&self) -> Value {
        let runs = self.runs.lock();
        Value::Object(runs.iter().map(|(id, r)| (id.clone(), json!({ "kind": r.kind, "port": r.port, "exhibit": r.exhibit, "since": r.since }))).collect())
    }

    pub fn running(&self, id: &str) -> bool {
        self.runs.lock().contains_key(id)
    }

    pub fn stop(&self, id: &str) {
        if let Some(r) = self.runs.lock().remove(id) {
            let _ = r.tx.send(Ctl::Stop);
        }
    }

    pub fn inputs(&self, id: &str, v: Value) {
        if let Some(r) = self.runs.lock().get(id) {
            let _ = r.tx.send(Ctl::Inputs(v));
        }
    }

    pub fn message(&self, id: &str, name: &str, value: V) {
        if let Some(r) = self.runs.lock().get(id) {
            let _ = r.tx.send(Ctl::Message(name.to_string(), value));
        }
    }

    /// A program running in Studio: applies its operations, then (after `wait` ms) returns what it
    /// reads; None when the run has stopped.
    async fn ext(&self, id: &str, ops: Vec<Value>, wait: u64) -> Option<Value> {
        let tx = self.runs.lock().get(id).map(|r| r.tx.clone())?;
        if !ops.is_empty() {
            tx.send(Ctl::Ext(ops)).ok()?;
        }
        if wait > 0 {
            tokio::time::sleep(Duration::from_millis(wait.min(1000))).await;
        }
        let (rtx, rrx) = tokio::sync::oneshot::channel();
        let tx = self.runs.lock().get(id).map(|r| r.tx.clone())?;
        tx.send(Ctl::Read(rtx)).ok()?;
        tokio::time::timeout(Duration::from_secs(2), rrx).await.ok()?.ok()
    }

    /// Starts a compiled program: `kind` is sim, serial (live firmware on `port`) or gpio.
    pub fn start(&self, core: &CoreRef, id: &str, program: &Value, kind: &str, port: &str, exhibit: bool) -> anyhow::Result<()> {
        let vm = Vm::load(program)?;
        self.stop(id);
        let by_num: HashMap<i64, String> = vm.pins.iter().map(|p| (p.num, p.id.clone())).collect();
        let (tx, rx) = mpsc::channel();
        let rt = tokio::runtime::Handle::current();
        let (core2, id2, kind2, port2) = (core.clone(), id.to_string(), kind.to_string(), port.to_string());
        std::thread::Builder::new().name(format!("circuit {id}")).spawn(move || {
            let backend: anyhow::Result<Box<dyn board::Backend>> = match kind2.as_str() {
                "serial" => board::SerialBoard::open(&port2, by_num).map(|b| Box::new(b) as Box<dyn board::Backend>),
                "expeyes" => board::EyesBoard::open(&port2).map(|b| Box::new(b) as Box<dyn board::Backend>),
                #[cfg(target_os = "linux")]
                "gpio" => board::gpio::PiGpio::open(by_num).map(|b| Box::new(b) as Box<dyn board::Backend>),
                #[cfg(not(target_os = "linux"))]
                "gpio" => Err(anyhow!("GPIO pins are only available on a Raspberry Pi")),
                _ => Ok(Box::new(board::Virtual) as Box<dyn board::Backend>),
            };
            match backend {
                Ok(b) => {
                    core2.broadcast(json!({ "t": "circ-run", "id": id2, "kind": kind2, "running": true }));
                    run(&core2, &rt, &id2, vm, b, rx);
                }
                Err(e) => log(&core2, &id2, "error", &e.to_string()),
            }
            // Only forget the run if it is still this one.
            let mut runs = core2.circuits.runs.lock();
            if runs.get(&id2).map(|r| r.kind == kind2 && r.port == port2).unwrap_or(false) {
                runs.remove(&id2);
            }
            drop(runs);
            core2.broadcast(json!({ "t": "circ-run", "id": id2, "running": false }));
        })?;
        self.runs.lock().insert(id.to_string(), Run { tx, kind: kind.to_string(), port: port.to_string(), exhibit, since: util::unix_ms() });
        Ok(())
    }

    /// An uploaded board on USB: relays its `@event value` lines and sends it messages.
    pub fn link(&self, core: &CoreRef, id: &str, port: &str) {
        self.stop(id);
        let (tx, rx) = mpsc::channel::<Ctl>();
        let rt = tokio::runtime::Handle::current();
        let (core2, id2, port2) = (core.clone(), id.to_string(), port.to_string());
        let spawned = std::thread::Builder::new().name(format!("circuit link {id}")).spawn(move || {
            let mut backoff = Duration::from_secs(1);
            'outer: loop {
                match serialport::new(&port2, 115_200).timeout(Duration::from_millis(20)).open() {
                    Ok(mut p) => {
                        backoff = Duration::from_secs(1);
                        log(&core2, &id2, "info", &format!("connected to {port2}"));
                        let mut buf = Vec::new();
                        let mut chunk = [0u8; 256];
                        loop {
                            match rx.try_recv() {
                                Ok(Ctl::Stop) | Err(mpsc::TryRecvError::Disconnected) => break 'outer,
                                Ok(Ctl::Message(name, v)) => {
                                    let _ = p.write_all(format!("{name} {}\n", v.text()).as_bytes());
                                }
                                _ => {}
                            }
                            match std::io::Read::read(&mut p, &mut chunk) {
                                Ok(n) if n > 0 => buf.extend_from_slice(&chunk[..n]),
                                Ok(_) => {}
                                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                                Err(e) => {
                                    log(&core2, &id2, "error", &format!("{port2}: {e}"));
                                    break;
                                }
                            }
                            while let Some(i) = buf.iter().position(|b| *b == b'\n') {
                                let line: Vec<u8> = buf.drain(..=i).collect();
                                let line = String::from_utf8_lossy(&line).trim().to_string();
                                if let Some(ev) = line.strip_prefix('@') {
                                    let (name, value) = ev.split_once(' ').unwrap_or((ev, ""));
                                    let value = value.trim().parse::<f64>().map(util::json_num).unwrap_or_else(|_| Value::String(value.trim().to_string()));
                                    event(&core2, &rt, &id2, name, value);
                                } else if !line.is_empty() {
                                    log(&core2, &id2, "print", &line);
                                }
                            }
                        }
                    }
                    Err(e) => log(&core2, &id2, "error", &format!("cannot open {port2}: {e}")),
                }
                // Retry: boards get unplugged and plugged back in.
                let until = Instant::now() + backoff;
                while Instant::now() < until {
                    if matches!(rx.try_recv(), Ok(Ctl::Stop) | Err(mpsc::TryRecvError::Disconnected)) {
                        break 'outer;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                backoff = (backoff * 2).min(Duration::from_secs(10));
            }
        });
        if spawned.is_ok() {
            self.runs.lock().insert(id.to_string(), Run { tx, kind: "link".into(), port: port.to_string(), exhibit: true, since: util::unix_ms() });
        }
    }

    /// An exhibit was loaded: stop what the previous one started, and on a Runner start its
    /// Runner-driven circuits and links to uploaded boards.
    pub fn load(&self, core: &CoreRef, doc: &Value) {
        let ours: Vec<String> = self.runs.lock().iter().filter(|(_, r)| r.exhibit).map(|(k, _)| k.clone()).collect();
        for id in ours {
            self.stop(&id);
        }
        if core.mode != Mode::Runner {
            return;
        }
        for c in util::arr(doc, "circuits") {
            self.autostart(core, c);
        }
    }

    fn autostart(&self, core: &CoreRef, c: &Value) {
        let id = s(c, "id");
        let port = port_of(core, c);
        if s(c, "run") == "runner" {
            let Some(program) = c.get("program").and_then(|p| p.get("compiled")).filter(|p| p.is_object()) else {
                core.note("warn", format!("Circuit {}: its program is written as code, so it only runs once uploaded to the board", s(c, "name")));
                return;
            };
            let kind = match s(c, "board") {
                "rpi" => "gpio",
                "expeyes" => "expeyes",
                _ => "serial",
            };
            if kind != "gpio" && port.is_empty() {
                core.note("warn", format!("Circuit {}: choose its USB port in Hardware", s(c, "name")));
                return;
            }
            if let Err(e) = self.start(core, id, program, kind, &port, true) {
                core.note("error", format!("Circuit {}: {e}", s(c, "name")));
            }
        } else if c.get("link").and_then(Value::as_bool).unwrap_or(false) && !port.is_empty() {
            self.link(core, id, &port);
        }
    }

    /// The exhibit's "circuit" action.
    pub fn command(&self, core: &CoreRef, a: &Value, value: Value) {
        let id = s(a, "circuit");
        let doc = core.exhibit.read().as_ref().map(|l| l.doc.clone());
        let circuit = doc.as_ref().and_then(|d| util::arr(d, "circuits").iter().find(|c| s(c, "id") == id).cloned());
        match s(a, "command") {
            "stop" => self.stop(id),
            "start" => {
                if !self.running(id) {
                    if let Some(c) = circuit {
                        self.autostart(core, &c);
                    }
                }
            }
            _ => self.message(id, s(a, "event"), V::from_json(&value)),
        }
    }
}

fn event(core: &CoreRef, rt: &tokio::runtime::Handle, id: &str, name: &str, value: Value) {
    log(core, id, "emit", &format!("{name} {}", util::display(&value)));
    let core = core.clone();
    let ev = Event::new("circuit", &format!("{id}:{name}"), "", value);
    rt.spawn(async move { core.dispatch(ev) });
}

fn run(core: &CoreRef, rt: &tokio::runtime::Handle, id: &str, mut vm: Vm, mut backend: Box<dyn board::Backend>, rx: mpsc::Receiver<Ctl>) {
    let t0 = Instant::now();
    // Messages from the exhibit for a program running in Studio, as "name value" lines.
    let mut ext_msgs: Vec<String> = Vec::new();
    let mut sent_rev = u64::MAX;
    let mut sent_at = Instant::now() - Duration::from_secs(1);
    let mut prints = (Instant::now(), 0u32);
    let tick = Duration::from_millis(2);
    loop {
        loop {
            match rx.try_recv() {
                Ok(Ctl::Stop) | Err(mpsc::TryRecvError::Disconnected) => {
                    backend.close();
                    return;
                }
                Ok(Ctl::Inputs(v)) => {
                    vm.hw.apply_inputs(&v);
                    vm.hw.rev += 1;
                }
                Ok(Ctl::Message(n, v)) => {
                    ext_msgs.push(format!("{n} {}", v.text()));
                    if ext_msgs.len() > 64 {
                        ext_msgs.remove(0);
                    }
                    vm.message(&n, v)
                }
                Ok(Ctl::Ext(ops)) => {
                    for op in &ops {
                        vm.ext(op);
                    }
                }
                Ok(Ctl::Read(tx)) => {
                    let mut v = vm.inputs();
                    v["msgs"] = json!(std::mem::take(&mut ext_msgs));
                    v["t"] = json!(t0.elapsed().as_secs_f64() * 1000.0);
                    let _ = tx.send(v);
                }
                Err(mpsc::TryRecvError::Empty) => break,
            }
        }
        match backend.poll(&mut vm.hw) {
            Ok(notes) => notes.iter().for_each(|n| log(core, id, "info", n)),
            Err(e) => {
                log(core, id, "error", &e.to_string());
                backend.close();
                return;
            }
        }
        vm.step(t0.elapsed().as_secs_f64() * 1000.0);
        for o in vm.take_out() {
            match o {
                Out::Cmd(c) => {
                    if let Err(e) = backend.send(&c) {
                        log(core, id, "error", &e.to_string());
                        if matches!(c, vm::Cmd::Mode(..) | vm::Cmd::Neo(..) | vm::Cmd::Lcd(..) | vm::Cmd::Dht(..)) {
                            continue; // a setting the hardware cannot do: keep running the rest
                        }
                        backend.close();
                        return;
                    }
                }
                Out::Print(text) => {
                    // A print in a loop without waits must not flood every page.
                    if prints.0.elapsed() > Duration::from_secs(1) {
                        prints = (Instant::now(), 0);
                    }
                    prints.1 += 1;
                    if prints.1 <= 40 {
                        log(core, id, "print", &text);
                    } else if prints.1 == 41 {
                        log(core, id, "info", "… more lines this second are not shown");
                    }
                }
                Out::Emit(name, v) => event(core, rt, id, &name, v.to_json()),
                Out::Error(e) => log(core, id, "error", &e),
            }
        }
        if vm.hw.rev != sent_rev && sent_at.elapsed() >= Duration::from_millis(33) {
            sent_rev = vm.hw.rev;
            sent_at = Instant::now();
            core.broadcast(json!({ "t": "circ", "id": id, "s": vm.snapshot() }));
        }
        std::thread::sleep(tick);
    }
}

// ---------------------------------------------------------------- API

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/circuits", get(status))
        .route("/api/circuits/run", post(run_api))
        .route("/api/circuits/stop", post(stop_api))
        .route("/api/circuits/input", post(input_api))
        .route("/api/circuits/message", post(message_api))
        .route("/api/circuits/ext", post(ext_api))
        .route("/api/circuits/flash", post(flash_api))
        .route("/api/circuits/prepare", post(prepare_api))
        .route("/api/circuits/tools", post(tools_api))
}

async fn status(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(json!({ "runs": core.circuits.status(), "gpio": cfg!(target_os = "linux") && std::path::Path::new("/dev/gpiochip0").exists() })))
}

async fn run_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let id = s(&b, "id");
    if id.is_empty() {
        return Err(anyhow!("which circuit?").into());
    }
    let kind = match s(&b, "backend") {
        "serial" => "serial",
        "gpio" => "gpio",
        "expeyes" => "expeyes",
        _ => "sim",
    };
    core.circuits.start(&core, id, b.get("program").unwrap_or(&Value::Null), kind, s(&b, "port"), false)?;
    Ok(Json(json!({ "ok": true })))
}

async fn ext_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let ops = b.get("ops").and_then(Value::as_array).cloned().unwrap_or_default();
    let wait = b.get("wait").and_then(Value::as_u64).unwrap_or(0);
    match core.circuits.ext(s(&b, "id"), ops, wait).await {
        Some(mut v) => {
            v["stop"] = json!(false);
            Ok(Json(v))
        }
        None => Ok(Json(json!({ "stop": true }))),
    }
}

async fn stop_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.circuits.stop(s(&b, "id"));
    Ok(Json(json!({ "ok": true })))
}

async fn input_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.circuits.inputs(s(&b, "id"), b.clone());
    Ok(Json(json!({ "ok": true })))
}

async fn message_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.circuits.message(s(&b, "id"), s(&b, "name"), V::from_json(b.get("value").unwrap_or(&Value::Null)));
    Ok(Json(json!({ "ok": true })))
}

fn sketch_name(name: &str) -> String {
    let n: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
    let n = n.trim_matches('_').to_string();
    if n.is_empty() || n.starts_with(|c: char| c.is_ascii_digit()) {
        format!("Circuit_{n}")
    } else {
        n
    }
}

fn valid_fqbn(f: &str) -> bool {
    !f.is_empty() && f.split(':').count() >= 3 && f.chars().all(|c| c.is_ascii_alphanumeric() || ":_-=,.".contains(c))
}

async fn arduino(args: Vec<String>) -> anyhow::Result<Value> {
    let out = tokio::process::Command::new("arduino-cli").args(&args).output().await.map_err(|_| anyhow!("Arduino CLI is not installed: get it from https://arduino.github.io/arduino-cli/ (Studio → Circuits → Board tools explains how)"))?;
    Ok(json!({ "ok": out.status.success(), "command": format!("arduino-cli {}", args.join(" ")), "stdout": String::from_utf8_lossy(&out.stdout), "stderr": String::from_utf8_lossy(&out.stderr) }))
}

/// Checks or uploads a generated program: Arduino C++ through Arduino CLI, MicroPython as main.py.
async fn flash_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let code = s(&b, "code").to_string();
    let port = s(&b, "port").to_string();
    let upload = s(&b, "action") == "upload";
    if s(&b, "lang") == "micropython" {
        if !upload {
            return Ok(Json(json!({ "ok": true, "stdout": "MicroPython programs are checked on the board when they run." })));
        }
        if port.is_empty() {
            return Err(anyhow!("choose the board's USB port").into());
        }
        let mut files = vec![("main.py".to_string(), code.into_bytes())];
        if let Some(extra) = b.get("files").and_then(Value::as_object) {
            for (name, text) in extra {
                if name.ends_with(".py") && !name.contains('/') {
                    files.push((name.clone(), text.as_str().unwrap_or("").as_bytes().to_vec()));
                }
            }
        }
        let out = tokio::task::spawn_blocking(move || repl::upload(&port, &files)).await.map_err(|e| anyhow!("{e}"))??;
        return Ok(Json(json!({ "ok": true, "stdout": out })));
    }
    let fqbn = s(&b, "fqbn");
    if !valid_fqbn(fqbn) {
        return Err(anyhow!("this board has no Arduino build").into());
    }
    let name = sketch_name(s(&b, "name"));
    let dir = core.data_dir.join("circuits").join(&name);
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join(format!("{name}.ino")), &code)?;
    let mut args: Vec<String> = vec!["compile".into(), "--fqbn".into(), fqbn.into()];
    if upload {
        if port.is_empty() {
            return Err(anyhow!("choose the board's USB port").into());
        }
        args.extend(["--upload".into(), "--port".into(), port]);
    }
    args.push(dir.to_string_lossy().to_string());
    let mut out = arduino(args).await?;
    out["sketch"] = json!(dir.join(format!("{name}.ino")));
    Ok(Json(out))
}

/// Uploads the live-test firmware: ExhibitLive (Arduino) or exhibit_live.py (MicroPython).
async fn prepare_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let port = s(&b, "port").to_string();
    if port.is_empty() {
        return Err(anyhow!("choose the board's USB port").into());
    }
    let root = crate::hardware::prepare_firmware(&core.data_dir)?;
    if s(&b, "lang") == "micropython" {
        let code = std::fs::read(root.join("micropython").join("exhibit_live.py"))?;
        let out = tokio::task::spawn_blocking(move || repl::upload(&port, &[("main.py".into(), code)])).await.map_err(|e| anyhow!("{e}"))??;
        return Ok(Json(json!({ "ok": true, "stdout": out })));
    }
    let fqbn = s(&b, "fqbn");
    if !valid_fqbn(fqbn) {
        return Err(anyhow!("this board has no Arduino build").into());
    }
    let args = vec!["compile".into(), "--upload".into(), "--fqbn".into(), fqbn.into(), "--port".into(), port, root.join("ExhibitLive").to_string_lossy().to_string()];
    Ok(Json(arduino(args).await?))
}

/// Installs a board's Arduino core and the libraries generated code uses.
async fn tools_api(Json(b): Json<Value>) -> ApiResult {
    let core_name = s(&b, "core").to_string();
    if core_name.is_empty() || !core_name.chars().all(|c| c.is_ascii_alphanumeric() || ":_-".contains(c)) {
        return Err(anyhow!("this board has no Arduino build").into());
    }
    let index = s(&b, "index").to_string();
    if !index.is_empty() && !index.starts_with("https://") {
        return Err(anyhow!("bad board index").into());
    }
    let with_index = |mut v: Vec<String>| {
        if !index.is_empty() {
            v.extend(["--additional-urls".into(), index.clone()]);
        }
        v
    };
    let mut log = String::new();
    let mut ok = true;
    let mut steps = vec![with_index(vec!["core".into(), "update-index".into()]), with_index(vec!["core".into(), "install".into(), core_name.clone()])];
    let mut libs = vec!["lib".to_string(), "install".into(), "Adafruit NeoPixel".into()];
    if core_name.starts_with("esp32") {
        libs.push("ESP32Servo".into());
    } else if core_name.starts_with("arduino:") {
        libs.push("Servo".into());
    }
    steps.push(libs);
    for args in steps {
        let r = arduino(args).await?;
        log.push_str(&format!("$ {}\n{}{}\n", s(&r, "command"), s(&r, "stdout"), s(&r, "stderr")));
        if !r["ok"].as_bool().unwrap_or(false) {
            ok = false;
            break;
        }
    }
    if !ok {
        bail_json(&log)?;
    }
    Ok(Json(json!({ "ok": ok, "stdout": log })))
}

fn bail_json(log: &str) -> anyhow::Result<()> {
    if log.contains("no such host") || log.contains("dial tcp") {
        bail!("Arduino CLI could not download (is this computer online?)\n{log}");
    }
    bail!("{log}")
}

#[cfg(test)]
mod tests {
    #[test]
    fn names_and_boards() {
        assert_eq!(super::sketch_name("Blink & beep!"), "Blink___beep");
        assert_eq!(super::sketch_name("1st"), "Circuit_1st");
        assert!(super::valid_fqbn("arduino:avr:nano:cpu=atmega328old"));
        assert!(!super::valid_fqbn("arduino:avr:uno; rm -rf"));
    }
}
