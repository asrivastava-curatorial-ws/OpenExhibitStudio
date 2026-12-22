//! Control surfaces: MIDI controllers, OSC apps (tablet control panels, show-control desks),
//! keyboard keys and hardware channels mapped to live parameters and actions.
//!
//! Every input has an id — `midi:cc:<channel>:<number>`, `midi:note:<channel>:<number>`,
//! `midi:pb:<channel>`, `osc:<address>`, `key:<key>`, `ch:<hardware channel>` — and a value. Studio
//! pages see raw input (`{t:"ctl"}` messages) to learn mappings by moving a control. Mappings live
//! in the exhibit (`controls`) and run on the leader.
//!
//! OSC also has a built-in address space that needs no mapping (port 7000 by default):
//! `/oex/event/<name> [value]`, `/oex/var/<name> value`, `/oex/param/<id>.<property> value`,
//! `/oex/mixer/<op> …`, `/oex/comp/<n>/<op> …` (see docs/MIXER.md) and `/oex/timecode/play|pause|
//! toggle|stop|locate [seconds]` (the internal timecode).

use crate::core::CoreRef;
use crate::session::Event;
use crate::util::{self, arr, b, f, s};
use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::mpsc;

#[derive(Default)]
pub struct Controls {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// Last value seen per input (edges for buttons) and when it was last shown to pages.
    last: HashMap<String, (f64, f64)>,
    /// Toggle mappings that are on.
    toggles: HashMap<String, bool>,
    feed: Option<mpsc::UnboundedSender<(String, f64)>>,
    /// MIDI ports connected for control, for the hardware status panel.
    midi_ports: Vec<String>,
    osc_port: u16,
}

impl Controls {
    /// MIDI input ports connected for controls (and clock).
    pub fn midi_ports(&self) -> Vec<String> {
        self.inner.lock().midi_ports.clone()
    }

    /// Input from a MIDI or OSC thread: processed on the runtime.
    pub fn feed(&self, id: String, value: f64) {
        if let Some(tx) = &self.inner.lock().feed {
            let _ = tx.send((id, value));
        }
    }

    pub fn status(&self) -> Value {
        let i = self.inner.lock();
        json!({ "midi": i.midi_ports, "osc": i.osc_port })
    }

    /// One control moved or pressed.
    pub fn input(&self, core: &CoreRef, id: &str, value: f64) {
        if !value.is_finite() {
            return;
        }
        let now = core.local_now();
        let prev = {
            let mut i = self.inner.lock();
            let entry = i.last.entry(id.to_string()).or_insert((f64::NAN, -1e9));
            let prev = entry.0;
            // Pages see at most ~30 values a second per control, but always the ends of the range.
            let show = now - entry.1 > 33.0 || value <= 0.0 || value >= 1.0 || prev.is_nan();
            entry.0 = value;
            if show {
                entry.1 = now;
            }
            if show {
                drop(i);
                core.broadcast(json!({ "t": "ctl", "id": id, "value": util::json_num((value * 10000.0).round() / 10000.0) }));
            }
            if prev.is_nan() { 0.0 } else { prev }
        };
        if core.cluster.is_follower() {
            core.cluster.forward(&json!({ "t": "ctl-in", "id": id, "value": value }));
            return;
        }
        let mappings: Vec<Value> = core.live.controls().into_iter().filter(|m| s(m, "input") == id && b(m, "enabled", true)).collect();
        let mut params = Map::new();
        for m in mappings {
            let (lo, hi) = (f(&m, "inMin", 0.0), f(&m, "inMax", 1.0));
            let norm = |x: f64| if (hi - lo).abs() < 1e-12 { 0.0 } else { ((x - lo) / (hi - lo)).clamp(0.0, 1.0) };
            let mut v = norm(value);
            let pv = norm(prev);
            if b(&m, "invert", false) {
                v = 1.0 - v;
            }
            let rising = v >= 0.5 && pv < 0.5;
            let falling = v < 0.5 && pv >= 0.5;
            let mid = s(&m, "id").to_string();
            match s(&m, "target") {
                "actions" => {
                    let actions = arr(&m, "actions").to_vec();
                    if rising {
                        core.perform_event(&actions, Event::new("control", id, "", util::json_num(v)));
                    } else if falling && b(&m, "release", false) {
                        core.perform_event(&actions, Event::new("control", id, "", json!(0)));
                    }
                }
                _ => {
                    let path = s(&m, "param");
                    if path.is_empty() {
                        continue;
                    }
                    let (min, max) = (f(&m, "min", 0.0), f(&m, "max", 1.0));
                    let out = match s(&m, "mode") {
                        "toggle" => {
                            if !rising {
                                continue;
                            }
                            let mut i = self.inner.lock();
                            let on = i.toggles.entry(mid).or_insert(false);
                            *on = !*on;
                            if *on { max } else { min }
                        }
                        "press" => {
                            if rising {
                                max
                            } else if falling {
                                min
                            } else {
                                continue;
                            }
                        }
                        _ => min + v * (max - min),
                    };
                    let out = if b(&m, "integer", false) { out.round() } else { out };
                    params.insert(path.to_string(), util::json_num(out));
                }
            }
        }
        core.live.set(core, params);
    }
}

// ---------------------------------------------------------------- services

pub fn start(core: &CoreRef) {
    let (tx, mut rx) = mpsc::unbounded_channel::<(String, f64)>();
    core.controls.inner.lock().feed = Some(tx);
    let c = core.clone();
    tokio::spawn(async move {
        while let Some((id, v)) = rx.recv().await {
            c.controls.input(&c, &id, v);
        }
    });
    midi_service(core.clone());
    let c = core.clone();
    tokio::spawn(async move { osc_service(c).await });
}

fn midi_enabled(core: &CoreRef) -> bool {
    !matches!(core.live.setting("midiControl"), Value::Bool(false))
}

/// Ports an exhibit device uses (Windows lets only one program open a MIDI input).
fn device_ports(core: &CoreRef) -> Vec<String> {
    let ex = core.exhibit.read();
    let Some(l) = ex.as_ref() else { return vec![] };
    arr(&l.doc, "devices")
        .iter()
        .filter(|d| s(d, "transport") == "midi")
        .map(|d| d.get("settings").map(|st| s(st, "port").to_lowercase()).unwrap_or_default())
        .filter(|p| !p.is_empty())
        .collect()
}

fn midi_service(core: CoreRef) {
    std::thread::Builder::new()
        .name("midi-controls".into())
        .spawn(move || {
            let mut conns: HashMap<String, midir::MidiInputConnection<()>> = HashMap::new();
            let mut warned = false;
            loop {
                std::thread::sleep(Duration::from_secs(if conns.is_empty() { 3 } else { 2 }));
                if !midi_enabled(&core) {
                    conns.clear();
                    continue;
                }
                let probe = match midir::MidiInput::new("OpenExhibit controls") {
                    Ok(p) => p,
                    Err(e) => {
                        if !warned {
                            eprintln!("MIDI control not available: {e}");
                            warned = true;
                        }
                        std::thread::sleep(Duration::from_secs(20));
                        continue;
                    }
                };
                let ports: Vec<(String, midir::MidiInputPort)> = probe.ports().into_iter().filter_map(|p| probe.port_name(&p).ok().map(|n| (n, p))).collect();
                conns.retain(|name, _| ports.iter().any(|(n, _)| n == name));
                let taken = if cfg!(windows) { device_ports(&core) } else { vec![] };
                for (name, port) in ports {
                    let lower = name.to_lowercase();
                    if conns.contains_key(&name) || lower.contains("openexhibit") || lower.contains("midi through") || taken.iter().any(|t| lower.contains(t)) {
                        continue;
                    }
                    let Ok(mut input) = midir::MidiInput::new("OpenExhibit controls") else { continue };
                    // MIDI timecode arrives as "time" messages (quarter frames) and SysEx (full frames).
                    input.ignore(midir::Ignore::None);
                    let c = core.clone();
                    let from = name.clone();
                    match input.connect(&port, "controls", move |_, msg, _| on_midi(&c, &from, msg), ()) {
                        Ok(conn) => {
                            core.note("info", format!("MIDI controller connected: {name}"));
                            conns.insert(name, conn);
                        }
                        Err(e) => eprintln!("MIDI {name}: {e}"),
                    }
                }
                let names: Vec<String> = conns.keys().cloned().collect();
                core.controls.inner.lock().midi_ports = names;
            }
        })
        .ok();
}

/// Turns a MIDI message into control inputs (channels 1–16).
pub fn midi_inputs(msg: &[u8]) -> Vec<(String, f64)> {
    if msg.is_empty() {
        return vec![];
    }
    let (status, ch) = (msg[0] & 0xF0, (msg[0] & 0x0F) + 1);
    let d1 = *msg.get(1).unwrap_or(&0);
    let d2 = *msg.get(2).unwrap_or(&0);
    match status {
        0xB0 => vec![(format!("midi:cc:{ch}:{d1}"), d2 as f64 / 127.0)],
        0x90 => vec![(format!("midi:note:{ch}:{d1}"), d2 as f64 / 127.0)],
        0x80 => vec![(format!("midi:note:{ch}:{d1}"), 0.0)],
        0xE0 => vec![(format!("midi:pb:{ch}"), ((d2 as u16) << 7 | d1 as u16) as f64 / 16383.0)],
        0xC0 => vec![(format!("midi:pc:{ch}:{d1}"), 1.0), (format!("midi:pc:{ch}:{d1}"), 0.0)],
        _ => vec![],
    }
}

fn on_midi(core: &CoreRef, port: &str, msg: &[u8]) {
    if crate::timecode::midi(core, msg) || core.tempo.midi(core, port, msg) {
        return;
    }
    core.cues_on_midi(msg);
    for (id, v) in midi_inputs(msg) {
        core.controls.feed(id, v);
    }
}

async fn osc_service(core: CoreRef) {
    use rosc::OscPacket;
    loop {
        let want = match core.live.setting("oscPort") {
            Value::Null => 7000,
            v => util::num(&v).unwrap_or(7000.0) as u16,
        };
        core.controls.inner.lock().osc_port = 0;
        if want == 0 {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        let sock = match tokio::net::UdpSocket::bind(("0.0.0.0", want)).await {
            Ok(s) => s,
            Err(e) => {
                core.note("warn", format!("OSC control port {want} is not free ({e}); change it in Exhibit settings"));
                tokio::time::sleep(Duration::from_secs(30)).await;
                continue;
            }
        };
        core.controls.inner.lock().osc_port = want;
        let mut buf = vec![0u8; 8192];
        loop {
            tokio::select! {
                r = sock.recv_from(&mut buf) => {
                    let Ok((n, _)) = r else { break };
                    if let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) {
                        let mut msgs = Vec::new();
                        flatten(packet, &mut msgs);
                        for (addr, args) in msgs {
                            osc_message(&core, &addr, &args);
                        }
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(2)) => {
                    let now = match core.live.setting("oscPort") { Value::Null => 7000, v => util::num(&v).unwrap_or(7000.0) as u16 };
                    if now != want { break; }
                }
            }
        }
    }

    fn flatten(p: OscPacket, out: &mut Vec<(String, Vec<Value>)>) {
        match p {
            OscPacket::Message(m) => out.push((m.addr, m.args.iter().map(osc_value).collect())),
            OscPacket::Bundle(b) => b.content.into_iter().for_each(|p| flatten(p, out)),
        }
    }
}

fn osc_value(a: &rosc::OscType) -> Value {
    use rosc::OscType;
    match a {
        OscType::Float(x) => util::json_num(*x as f64),
        OscType::Double(x) => util::json_num(*x),
        OscType::Int(x) => json!(x),
        OscType::Long(x) => json!(x),
        OscType::Bool(b) => json!(*b),
        OscType::String(t) => json!(t),
        _ => Value::Null,
    }
}

/// One OSC message: the built-in `/oex/…` addresses, or a control input for mappings.
pub fn osc_message(core: &CoreRef, addr: &str, args: &[Value]) {
    // Show control first: /go, /cue/<n>/start … and cues' own addresses.
    if core.cues_osc(addr, args) {
        return;
    }
    let first = args.first().cloned().unwrap_or(Value::Null);
    let parts: Vec<&str> = addr.trim_start_matches('/').split('/').collect();
    if parts.first() == Some(&"oex") {
        match parts.get(1).copied() {
            Some("event") if parts.len() >= 3 => core.dispatch(Event::new("event", &parts[2..].join("/"), "", first)),
            Some("var") if parts.len() >= 3 => core.perform(&[json!({ "type": "set", "var": parts[2..].join("/"), "value": { "value": first } })]),
            Some("param") if parts.len() >= 3 => {
                let path = if parts.len() == 3 { parts[2].to_string() } else { format!("{}.{}", parts[2], parts[3..].join("/")) };
                core.live.set1(core, &path, first);
            }
            Some("mixer") => mixer_osc(core, "", &parts[2..], args),
            Some("timecode") if parts.len() >= 3 => core.timecode.internal(core, parts[2], util::num(&first)),
            Some("comp") if parts.len() >= 4 => {
                let n: usize = parts[2].parse().unwrap_or(1);
                let comp = core.live.comp_id(n.saturating_sub(1));
                mixer_osc(core, &comp, &parts[3..], args);
            }
            _ => {}
        }
        return;
    }
    let v = match &first {
        Value::Null => 1.0,
        Value::Bool(b) => if *b { 1.0 } else { 0.0 },
        other => util::num(other).unwrap_or(1.0),
    };
    core.controls.input(core, &format!("osc:{addr}"), v);
}

/// `/oex/mixer/launch L C`, `/column C`, `/clear L`, `/clear-all`, `/xfade x`, `/tap`, `/resync`,
/// `/bpm n`, `/deck n`, `/next L`, `/previous L`, `/random L`, `/layer/L/opacity x`,
/// `/layer/L/bypass`, `/layer/L/solo`, `/opacity x` (layers and columns count from 1).
fn mixer_osc(core: &CoreRef, comp: &str, parts: &[&str], args: &[Value]) {
    let n = |i: usize| args.get(i).and_then(util::num).unwrap_or(1.0);
    let op = parts.first().copied().unwrap_or("");
    let mut a = json!({ "type": "mixer", "comp": comp, "op": op });
    let value;
    match op {
        "launch" => {
            a["layer"] = json!(format!("{}", n(0) as i64));
            a["column"] = json!(n(1));
            value = args.get(2).cloned().unwrap_or(json!(1));
        }
        "column" => {
            a["column"] = json!(n(0));
            value = json!(1);
        }
        "clear" | "next" | "previous" | "random" => {
            a["layer"] = json!(format!("{}", n(0) as i64));
            value = json!(1);
        }
        "layer" if parts.len() >= 3 => {
            a["layer"] = json!(parts[1]);
            a["op"] = json!(parts[2]);
            value = args.first().cloned().unwrap_or(json!(1));
        }
        "deck" => value = json!(n(0)),
        _ => value = args.first().cloned().unwrap_or(json!(1)),
    }
    core.live.mixer(core, &a, &value);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn midi_messages_become_inputs() {
        assert_eq!(midi_inputs(&[0xB0, 7, 127]), vec![("midi:cc:1:7".to_string(), 1.0)]);
        assert_eq!(midi_inputs(&[0x91, 60, 0]), vec![("midi:note:2:60".to_string(), 0.0)]);
        assert_eq!(midi_inputs(&[0x80, 60, 64]), vec![("midi:note:1:60".to_string(), 0.0)]);
        let pb = midi_inputs(&[0xE0, 0x7F, 0x7F]);
        assert_eq!(pb[0].0, "midi:pb:1");
        assert!((pb[0].1 - 1.0).abs() < 1e-9);
        assert!(midi_inputs(&[0xF8]).is_empty());
    }
}
