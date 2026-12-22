//! Animatronics: plays the rigs' animations (Bézier curves per channel, as `src/engine/motion/curve.ts` evaluates
//! them) and sends the channels to servo boards running the ExhibitMotion firmware, Pololu Maestro controllers
//! (their compact protocol) and DMX universes (through Lighting), 50 times a second. Studio sends live values while
//! you animate; motion actions play, loop, stop, home and relax figures; an idle animation loops when nothing
//! else plays; a clip's sound plays in the exhibit's first window.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::s;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Debug)]
enum CtlKind {
    Board,
    Maestro,
    Dmx,
    Virtual,
}

#[derive(Clone, Debug)]
struct Ctl {
    id: String,
    kind: CtlKind,
    port: String,
    baud: u32,
    universe: u16,
    artnet: bool,
    host: String,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum ChKind {
    Servo,
    Stepper,
    Pwm,
    Digital,
    Dmx,
    Dmx16,
}

#[derive(Clone, Debug)]
struct Chan {
    id: String,
    ctl: String,
    kind: ChKind,
    channel: i64,
    dir: i64,
    en: i64,
    min: f64,
    max: f64,
    home: f64,
    invert: bool,
    speed: f64,
}

#[derive(Clone, Debug, Default)]
pub struct Key {
    pub t: f64,
    pub v: f64,
    /// 0 auto, 1 free, 2 linear, 3 step.
    pub mode: u8,
    pub in_t: f64,
    pub in_v: f64,
    pub out_t: f64,
    pub out_v: f64,
}

#[derive(Clone, Debug)]
struct Clip {
    duration: f64,
    looped: bool,
    /// The sound: asset, volume and when it starts in the clip (s; before the clip when negative).
    audio: Option<(String, f64, f64)>,
    tracks: Vec<(String, Vec<Key>)>,
}

/// Sounds for the pages: play (asset, volume, start in the clip) or stop.
enum Sound {
    Play(String, f64, f64),
    Stop(String),
}

#[derive(Clone, Debug)]
struct Rig {
    id: String,
    ctls: Vec<Ctl>,
    chans: Vec<Chan>,
    clips: HashMap<String, Clip>,
    idle: Option<String>,
}

#[derive(Clone, Debug)]
struct Play {
    clip: String,
    start: f64,
    looped: bool,
}

struct Port {
    port: Box<dyn serialport::SerialPort>,
    /// Steppers whose pins (and speed) were told to the board.
    steppers: HashSet<(i64, i64)>,
}

#[derive(Default)]
struct Inner {
    rigs: Vec<Rig>,
    play: HashMap<String, Play>,
    /// Values Studio sends while animating, until a moment.
    live: HashMap<String, (f64, HashMap<String, f64>)>,
    relaxed: HashSet<String>,
    /// Raw output units for finding a channel's ends (Studio), by rig and channel, until a moment.
    raw: HashMap<(String, String), (f64, f64)>,
    /// Output units now (after speed limits), by rig and channel.
    out: HashMap<(String, String), f64>,
    /// The last value sent, encoded, by rig and channel.
    sent: HashMap<(String, String), i64>,
    ports: HashMap<String, Port>,
    errors: HashMap<String, (f64, String)>,
    last: f64,
    /// What plays, as last published to the pages.
    published: Value,
    screen: String,
}

#[derive(Default)]
pub struct Motion {
    inner: Mutex<Inner>,
}

fn num(v: &Value, k: &str, d: f64) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(d)
}

/// Each key's handles: automatic ones smooth, flat at peaks and ends, never past their neighbours.
pub fn resolve(keys: &mut [Key]) {
    let n = keys.len();
    let snapshot: Vec<(f64, f64)> = keys.iter().map(|k| (k.t, k.v)).collect();
    for i in 0..n {
        let (t, v) = snapshot[i];
        let prev = if i > 0 { Some(snapshot[i - 1]) } else { None };
        let next = if i + 1 < n { Some(snapshot[i + 1]) } else { None };
        let d_in = prev.map(|p| t - p.0).unwrap_or(0.0);
        let d_out = next.map(|x| x.0 - t).unwrap_or(0.0);
        let k = &mut keys[i];
        if k.mode == 1 {
            k.in_t = k.in_t.clamp(-d_in, 0.0);
            k.out_t = k.out_t.clamp(0.0, d_out);
            continue;
        }
        let mut m = 0.0;
        if let (Some(p), Some(x)) = (prev, next) {
            let (a, b) = (v - p.1, x.1 - v);
            if a * b > 0.0 {
                m = (x.1 - p.1) / (x.0 - p.0);
            }
        }
        k.out_t = d_out / 3.0;
        k.out_v = m * k.out_t;
        k.in_t = -d_in / 3.0;
        k.in_v = m * k.in_t;
        if let Some(x) = next {
            k.out_v = toward(k.out_v, x.1 - v);
        }
        if let Some(p) = prev {
            k.in_v = toward(k.in_v, p.1 - v);
        }
    }
}

fn toward(h: f64, to: f64) -> f64 {
    if to >= 0.0 {
        h.clamp(0.0, to)
    } else {
        h.clamp(to, 0.0)
    }
}

/// The value of resolved keys at time t.
pub fn eval(keys: &[Key], t: f64) -> f64 {
    let Some(first) = keys.first() else { return f64::NAN };
    if t <= first.t {
        return first.v;
    }
    let last = keys.last().unwrap();
    if t >= last.t {
        return last.v;
    }
    let i = keys.partition_point(|k| k.t <= t).saturating_sub(1);
    let (a, b) = (&keys[i], &keys[i + 1]);
    let dt = b.t - a.t;
    if dt <= 0.0 {
        return b.v;
    }
    match a.mode {
        3 => return a.v,
        2 => return a.v + (t - a.t) / dt * (b.v - a.v),
        _ => {}
    }
    let x1 = a.out_t.clamp(0.0, dt);
    let x2 = dt + b.in_t.clamp(-dt, 0.0);
    let (y0, y1, y2, y3) = (a.v, a.v + a.out_v, b.v + b.in_v, b.v);
    let x = t - a.t;
    let bx = |u: f64| 3.0 * (1.0 - u) * (1.0 - u) * u * x1 + 3.0 * (1.0 - u) * u * u * x2 + u * u * u * dt;
    let (mut lo, mut hi) = (0.0, 1.0);
    let mut u = x / dt;
    for _ in 0..48 {
        if bx(u) < x {
            lo = u;
        } else {
            hi = u;
        }
        u = (lo + hi) / 2.0;
    }
    let w = 1.0 - u;
    w * w * w * y0 + 3.0 * w * w * u * y1 + 3.0 * w * u * u * y2 + u * u * u * y3
}

fn parse(doc: &Value) -> Vec<Rig> {
    let Some(rigs) = doc.get("motions").and_then(Value::as_array) else { return vec![] };
    rigs.iter()
        .map(|r| {
            let ctls = r.get("controllers").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().map(|c| Ctl {
                id: s(c, "id").to_string(),
                kind: match s(c, "kind") {
                    "board" => CtlKind::Board,
                    "maestro" => CtlKind::Maestro,
                    "dmx" => CtlKind::Dmx,
                    _ => CtlKind::Virtual,
                },
                port: s(c, "port").to_string(),
                baud: num(c, "baud", 115_200.0) as u32,
                universe: num(c, "universe", 1.0) as u16,
                artnet: s(c, "protocol") != "sacn",
                host: s(c, "host").to_string(),
            }).collect();
            let chans = r.get("channels").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().map(|c| Chan {
                id: s(c, "id").to_string(),
                ctl: s(c, "controller").to_string(),
                kind: match s(c, "kind") {
                    "stepper" => ChKind::Stepper,
                    "pwm" => ChKind::Pwm,
                    "digital" => ChKind::Digital,
                    "dmx" => ChKind::Dmx,
                    "dmx16" => ChKind::Dmx16,
                    _ => ChKind::Servo,
                },
                channel: num(c, "channel", 0.0) as i64,
                dir: num(c, "dirPin", -1.0) as i64,
                en: num(c, "enablePin", -1.0) as i64,
                min: num(c, "min", 1000.0),
                max: num(c, "max", 2000.0),
                home: num(c, "home", 0.5).clamp(0.0, 1.0),
                invert: c.get("invert").and_then(Value::as_bool).unwrap_or(false),
                speed: num(c, "speed", 0.0).max(0.0),
            }).collect();
            let clips = r.get("clips").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().map(|c| {
                let tracks = c.get("tracks").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().filter(|t| !t.get("mute").and_then(Value::as_bool).unwrap_or(false)).map(|t| {
                    let mut keys: Vec<Key> = t.get("keys").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().map(|k| Key {
                        t: num(k, "t", 0.0),
                        v: num(k, "v", 0.0),
                        mode: match s(k, "mode") {
                            "free" if k.get("outT").is_some() && k.get("inT").is_some() => 1,
                            "linear" => 2,
                            "step" => 3,
                            _ => 0,
                        },
                        in_t: num(k, "inT", 0.0),
                        in_v: num(k, "inV", 0.0),
                        out_t: num(k, "outT", 0.0),
                        out_v: num(k, "outV", 0.0),
                    }).collect();
                    keys.sort_by(|a, b| a.t.total_cmp(&b.t));
                    resolve(&mut keys);
                    (s(t, "channel").to_string(), keys)
                }).collect();
                let audio = c.get("audio").filter(|a| !s(a, "asset").is_empty()).map(|a| (s(a, "asset").to_string(), num(a, "volume", 1.0), num(a, "offset", 0.0)));
                (s(c, "id").to_string(), Clip { duration: num(c, "duration", 1.0).max(0.01), looped: c.get("loop").and_then(Value::as_bool).unwrap_or(false), audio, tracks })
            }).collect();
            let idle = Some(s(r, "idle").to_string()).filter(|x| !x.is_empty());
            Rig { id: s(r, "id").to_string(), ctls, chans, clips, idle }
        })
        .collect()
}

/// Output units of a channel for a value 0–1.
fn units(c: &Chan, v: f64) -> f64 {
    let x = if c.invert { 1.0 - v } else { v }.clamp(0.0, 1.0);
    c.min + x * (c.max - c.min)
}

/// Bytes of a servo target (Maestro compact protocol): quarter microseconds, 0 = off.
pub fn servo_bytes(ch: i64, qus: i64) -> [u8; 4] {
    let q = qus.clamp(0, 16383) as u16;
    [0x84, (ch & 0x7f) as u8, (q & 0x7f) as u8, ((q >> 7) & 0x7f) as u8]
}

fn stepper_target_bytes(ch: i64, steps: i64) -> [u8; 6] {
    let v = (steps + (1 << 27)).clamp(0, (1 << 28) - 1) as u32;
    [0xA4, (ch & 0x7f) as u8, (v & 0x7f) as u8, ((v >> 7) & 0x7f) as u8, ((v >> 14) & 0x7f) as u8, ((v >> 21) & 0x7f) as u8]
}

fn bits21(v: f64) -> [u8; 3] {
    let x = v.round().clamp(1.0, 2_097_151.0) as u32;
    [(x & 0x7f) as u8, ((x >> 7) & 0x7f) as u8, ((x >> 14) & 0x7f) as u8]
}

impl Inner {
    fn values(&mut self, rig: &Rig, now: f64, sounds: &mut Vec<Sound>) -> Option<HashMap<String, f64>> {
        let home = || rig.chans.iter().map(|c| (c.id.clone(), c.home)).collect::<HashMap<_, _>>();
        if let Some((until, vals)) = self.live.get(&rig.id) {
            if *until > now {
                let mut v = home();
                for (k, x) in vals {
                    v.insert(k.clone(), x.clamp(0.0, 1.0));
                }
                return Some(v);
            }
        }
        if !self.play.contains_key(&rig.id) {
            if let Some(idle) = &rig.idle {
                if rig.clips.contains_key(idle) && !self.relaxed.contains(&rig.id) {
                    self.start(rig, idle, true, now, sounds);
                }
            }
        }
        let p = self.play.get(&rig.id).cloned()?;
        let Some(clip) = rig.clips.get(&p.clip) else {
            self.play.remove(&rig.id);
            return None;
        };
        let mut t = (now - p.start) / 1000.0;
        if t > clip.duration {
            if p.looped {
                let n = (t / clip.duration).floor();
                t -= n * clip.duration;
                if let Some(pp) = self.play.get_mut(&rig.id) {
                    pp.start += n * clip.duration * 1000.0;
                }
                if let Some((asset, vol, off)) = &clip.audio {
                    sounds.push(Sound::Play(asset.clone(), *vol, *off));
                }
            } else {
                self.play.remove(&rig.id);
                t = clip.duration;
            }
        }
        let mut v = home();
        for (ch, keys) in &clip.tracks {
            let x = eval(keys, t);
            if x.is_finite() && v.contains_key(ch) {
                v.insert(ch.clone(), x.clamp(0.0, 1.0));
            }
        }
        Some(v)
    }

    fn start(&mut self, rig: &Rig, clip: &str, looped: bool, now: f64, sounds: &mut Vec<Sound>) {
        let Some(c) = rig.clips.get(clip) else { return };
        self.stop_sound(rig, sounds);
        self.relaxed.remove(&rig.id);
        self.play.insert(rig.id.clone(), Play { clip: clip.to_string(), start: now, looped: looped || c.looped });
        if let Some((asset, vol, off)) = &c.audio {
            sounds.push(Sound::Play(asset.clone(), *vol, *off));
        }
    }

    /// The sound of what the rig plays stops with it.
    fn stop_sound(&self, rig: &Rig, sounds: &mut Vec<Sound>) {
        if let Some((asset, _, _)) = self.play.get(&rig.id).and_then(|p| rig.clips.get(&p.clip)).and_then(|c| c.audio.as_ref()) {
            sounds.push(Sound::Stop(asset.clone()));
        }
    }

    fn port(&mut self, ctl: &Ctl, now: f64) -> Option<&mut Port> {
        if ctl.port.is_empty() {
            return None;
        }
        if !self.ports.contains_key(&ctl.port) {
            if let Some((at, _)) = self.errors.get(&ctl.port) {
                if now - at < 2000.0 {
                    return None;
                }
            }
            match serialport::new(&ctl.port, ctl.baud).timeout(Duration::from_millis(20)).open() {
                Ok(p) => {
                    self.errors.remove(&ctl.port);
                    self.ports.insert(ctl.port.clone(), Port { port: p, steppers: HashSet::new() });
                }
                Err(e) => {
                    self.errors.insert(ctl.port.clone(), (now, e.to_string()));
                    return None;
                }
            }
        }
        self.ports.get_mut(&ctl.port)
    }

    fn write(&mut self, ctl: &Ctl, bytes: &[u8], now: f64) -> bool {
        let Some(p) = self.port(ctl, now) else { return false };
        if let Err(e) = p.port.write_all(bytes) {
            self.ports.remove(&ctl.port);
            self.errors.insert(ctl.port.clone(), (now, e.to_string()));
            return false;
        }
        true
    }

    /// Sends one channel's value (units) if it changed; DMX goes into `dmx`.
    fn output(&mut self, rig: &str, ctl: &Ctl, c: &Chan, u: f64, now: f64, dmx: &mut HashMap<(bool, String), HashMap<u16, [u8; 512]>>) {
        let key = (rig.to_string(), c.id.clone());
        match ctl.kind {
            CtlKind::Virtual => {}
            CtlKind::Dmx => {
                let uni = dmx.entry((ctl.artnet, ctl.host.clone())).or_default().entry(ctl.universe).or_insert([0u8; 512]);
                let a = (c.channel.max(1) - 1) as usize;
                if c.kind == ChKind::Dmx16 {
                    let x = u.round().clamp(0.0, 65535.0) as u16;
                    if a + 1 < 512 {
                        uni[a] = uni[a].max((x >> 8) as u8);
                        uni[a + 1] = uni[a + 1].max((x & 0xff) as u8);
                    }
                } else if a < 512 {
                    uni[a] = uni[a].max(u.round().clamp(0.0, 255.0) as u8);
                }
            }
            CtlKind::Board | CtlKind::Maestro => {
                let (enc, bytes): (i64, Vec<u8>) = match c.kind {
                    ChKind::Servo => {
                        let q = (u * 4.0).round() as i64;
                        (q, servo_bytes(c.channel, q).to_vec())
                    }
                    ChKind::Stepper if ctl.kind == CtlKind::Board => {
                        let st = u.round() as i64;
                        let mut b = vec![];
                        let setup = (c.channel, c.speed.round() as i64);
                        let need = self.ports.get(&ctl.port).map(|p| !p.steppers.contains(&setup)).unwrap_or(true);
                        if need {
                            b.extend([0xA3, (c.channel & 0x7f) as u8, (c.dir.max(0) & 0x7f) as u8, if c.en < 0 { 127 } else { (c.en & 0x7f) as u8 }]);
                            let sp = if c.speed > 0.0 { c.speed } else { 800.0 };
                            b.push(0xA5);
                            b.push((c.channel & 0x7f) as u8);
                            b.extend(bits21(sp));
                            b.extend(bits21(sp * 2.0));
                        }
                        b.extend(stepper_target_bytes(c.channel, st));
                        if need {
                            // Remember it once the bytes went out.
                            if self.write(ctl, &b, now) {
                                if let Some(p) = self.ports.get_mut(&ctl.port) {
                                    p.steppers.insert(setup);
                                }
                                self.sent.insert(key, st);
                            }
                            return;
                        }
                        (st, b)
                    }
                    ChKind::Pwm if ctl.kind == CtlKind::Board => {
                        let x = u.round().clamp(0.0, 255.0) as i64;
                        (x, vec![0xA1, (c.channel & 0x7f) as u8, (x & 0x7f) as u8, ((x >> 7) & 1) as u8])
                    }
                    ChKind::Digital if ctl.kind == CtlKind::Board => {
                        let x = i64::from(u >= (c.min + c.max) / 2.0);
                        (x, vec![0xA2, (c.channel & 0x7f) as u8, x as u8])
                    }
                    _ => return,
                };
                if self.sent.get(&key) == Some(&enc) {
                    return;
                }
                if self.write(ctl, &bytes, now) {
                    self.sent.insert(key, enc);
                }
            }
        }
    }
}

impl Motion {
    pub fn status(&self, now: f64) -> Value {
        let i = self.inner.lock();
        let rigs: Vec<Value> = i.rigs.iter().map(|r| {
            let p = i.play.get(&r.id);
            json!({
                "id": r.id,
                "playing": p.map(|p| p.clip.clone()),
                "t": p.map(|p| (now - p.start) / 1000.0),
                "live": i.live.get(&r.id).map(|(u, _)| *u > now).unwrap_or(false),
                "relaxed": i.relaxed.contains(&r.id),
                "values": r.chans.iter().map(|c| (c.id.clone(), json!(i.out.get(&(r.id.clone(), c.id.clone())).copied()))).collect::<serde_json::Map<String, Value>>(),
            })
        }).collect();
        let ports: Vec<Value> = i.rigs.iter().flat_map(|r| r.ctls.iter()).filter(|c| !c.port.is_empty() && matches!(c.kind, CtlKind::Board | CtlKind::Maestro)).map(|c| {
            json!({ "port": c.port, "open": i.ports.contains_key(&c.port), "error": i.errors.get(&c.port).map(|e| e.1.clone()) })
        }).collect();
        json!({ "rigs": rigs, "ports": ports })
    }
}

impl crate::core::Core {
    /// Reads the rigs of a newly opened (or edited) exhibit; what plays keeps playing if it is still there.
    pub fn motion_load(self: &CoreRef, doc: &Value) {
        let rigs = parse(doc);
        let screen = doc.get("screens").and_then(Value::as_array).and_then(|a| a.first()).map(|x| s(x, "id").to_string()).unwrap_or_default();
        let mut i = self.motion.inner.lock();
        i.play.retain(|id, p| rigs.iter().any(|r| &r.id == id && r.clips.contains_key(&p.clip)));
        let used: HashSet<String> = rigs.iter().flat_map(|r| r.ctls.iter().map(|c| c.port.clone())).collect();
        i.ports.retain(|p, _| used.contains(p));
        i.rigs = rigs;
        i.screen = screen;
    }

    /// Commands: play, loop, stop, home, relax (exhibit actions and Studio), live (Studio's values).
    pub fn motion_command(self: &CoreRef, b: &Value) {
        let now = self.now();
        let rig = s(b, "rig").to_string();
        let mut sounds = vec![];
        let screen;
        {
            let mut i = self.motion.inner.lock();
            screen = i.screen.clone();
            // Studio's rig as it is being edited (before it is saved).
            if s(b, "cmd") == "rig" {
                if let Some(r) = b.get("rig").and_then(|r| parse(&json!({ "motions": [r] })).into_iter().next()) {
                    let id = r.id.clone();
                    if let Some(p) = i.play.get(&id) {
                        if !r.clips.contains_key(&p.clip) {
                            i.play.remove(&id);
                        }
                    }
                    match i.rigs.iter_mut().find(|x| x.id == id) {
                        Some(x) => *x = r,
                        None => i.rigs.push(r),
                    }
                }
                return;
            }
            let Some(r) = i.rigs.iter().find(|x| x.id == rig).cloned() else { return };
            match s(b, "cmd").to_string().as_str() {
                c @ ("play" | "loop") => {
                    let clip = s(b, "clip").to_string();
                    i.live.remove(&rig);
                    i.start(&r, &clip, c == "loop", now, &mut sounds);
                }
                "stop" => {
                    i.stop_sound(&r, &mut sounds);
                    i.play.remove(&rig);
                    i.live.remove(&rig);
                }
                "home" => {
                    i.stop_sound(&r, &mut sounds);
                    i.play.remove(&rig);
                    i.relaxed.remove(&rig);
                    let vals = r.chans.iter().map(|c| (c.id.clone(), c.home)).collect();
                    i.live.insert(rig.clone(), (now + 2000.0, vals));
                }
                "relax" => {
                    i.stop_sound(&r, &mut sounds);
                    i.play.remove(&rig);
                    i.live.remove(&rig);
                    i.relaxed.insert(rig.clone());
                    for c in &r.chans {
                        if c.kind != ChKind::Servo {
                            continue;
                        }
                        if let Some(ctl) = r.ctls.iter().find(|k| k.id == c.ctl) {
                            if matches!(ctl.kind, CtlKind::Board | CtlKind::Maestro) {
                                let ctl = ctl.clone();
                                if i.write(&ctl, &servo_bytes(c.channel, 0), now) {
                                    i.sent.insert((rig.clone(), c.id.clone()), 0);
                                }
                            }
                        }
                    }
                }
                "live" => {
                    let vals: HashMap<String, f64> = b.get("values").and_then(Value::as_object).map(|o| o.iter().filter_map(|(k, v)| v.as_f64().map(|x| (k.clone(), x))).collect()).unwrap_or_default();
                    i.relaxed.remove(&rig);
                    i.live.insert(rig.clone(), (now + f64::from(num(b, "hold", 1500.0) as u32), vals));
                }
                "raw" => {
                    // A channel's output in its own units, past its ends (finding them).
                    i.relaxed.remove(&rig);
                    i.raw.insert((rig.clone(), s(b, "channel").to_string()), (now + 1500.0, num(b, "units", 1500.0)));
                }
                _ => {}
            }
        }
        self.motion_sounds(sounds, &screen);
    }

    fn motion_sounds(self: &CoreRef, sounds: Vec<Sound>, screen: &str) {
        for x in sounds {
            match x {
                Sound::Play(asset, volume, offset) => self.broadcast(json!({ "t": "cmd", "cmd": "sound", "asset": asset, "screen": screen, "volume": volume, "offset": offset, "at": self.now() })),
                Sound::Stop(asset) => self.broadcast(json!({ "t": "cmd", "cmd": "sound-stop", "asset": asset, "at": self.now() })),
            }
        }
    }

    /// Every 20 ms: the rigs' values, limited in speed, out to their controllers.
    pub fn motion_tick(self: &CoreRef) {
        let now = self.now();
        let mut sounds = vec![];
        let mut dmx: HashMap<(bool, String), HashMap<u16, [u8; 512]>> = HashMap::new();
        let screen;
        let had_dmx;
        let mut publish = None;
        {
            let mut i = self.motion.inner.lock();
            if i.rigs.is_empty() {
                if !i.published.is_null() {
                    i.published = Value::Null;
                    drop(i);
                    self.session.set_motion(Value::Null);
                }
                return;
            }
            let dt = if i.last > 0.0 { ((now - i.last) / 1000.0).clamp(0.0, 0.2) } else { 0.0 };
            i.last = now;
            screen = i.screen.clone();
            let rigs = i.rigs.clone();
            had_dmx = rigs.iter().any(|r| r.ctls.iter().any(|c| c.kind == CtlKind::Dmx));
            for r in &rigs {
                if i.relaxed.contains(&r.id) {
                    continue;
                }
                let vals = match i.values(r, now, &mut sounds) {
                    Some(v) => v,
                    // Nothing plays: hold where it is (at home at first).
                    None => r.chans.iter().map(|c| {
                        let held = i.out.get(&(r.id.clone(), c.id.clone())).map(|u| ((u - c.min) / (c.max - c.min).max(1e-9)).clamp(0.0, 1.0));
                        let v = held.map(|h| if c.invert { 1.0 - h } else { h }).unwrap_or(c.home);
                        (c.id.clone(), v)
                    }).collect(),
                };
                for c in &r.chans {
                    let Some(ctl) = r.ctls.iter().find(|k| k.id == c.ctl).cloned() else { continue };
                    let key = (r.id.clone(), c.id.clone());
                    if let Some((until, raw)) = i.raw.get(&key).copied() {
                        if until > now {
                            i.out.insert(key, raw);
                            i.output(&r.id, &ctl, c, raw, now, &mut dmx);
                            continue;
                        }
                        i.raw.remove(&key);
                    }
                    let want = units(c, *vals.get(&c.id).unwrap_or(&c.home));
                    let cur = i.out.get(&key).copied();
                    let u = match cur {
                        Some(x) if c.speed > 0.0 && dt > 0.0 => {
                            let step = c.speed * dt;
                            x + (want - x).clamp(-step, step)
                        }
                        _ => want,
                    };
                    i.out.insert(key, u);
                    i.output(&r.id, &ctl, c, u, now, &mut dmx);
                }
            }
            let plays: serde_json::Map<String, Value> = i.play.iter().map(|(id, p)| (id.clone(), json!({ "clip": p.clip, "start": p.start }))).collect();
            let plays = Value::Object(plays);
            if plays != i.published {
                i.published = plays.clone();
                publish = Some(plays);
            }
        }
        if let Some(v) = publish {
            self.session.set_motion(v);
        }
        self.motion_sounds(sounds, &screen);
        if had_dmx {
            let (artnet, host) = dmx.keys().next().cloned().unwrap_or((true, String::new()));
            let levels: HashMap<u16, [u8; 512]> = dmx.into_values().flatten().collect();
            self.lighting.source_levels("motion", levels, artnet, &host);
        }
    }
}

pub fn routes() -> Router<CoreRef> {
    Router::new().route("/api/motion", get(status_api).post(command_api))
}

async fn status_api(State(core): State<CoreRef>) -> ApiResult {
    Ok(Json(core.motion.status(core.now())))
}

async fn command_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.motion_command(&b);
    Ok(Json(core.motion.status(core.now())))
}

/// Starts the 50 Hz ticker.
pub fn start(core: &CoreRef) {
    let core = core.clone();
    tokio::spawn(async move {
        let mut iv = tokio::time::interval(Duration::from_millis(20));
        iv.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            iv.tick().await;
            if core.cluster.is_follower() {
                continue;
            }
            core.motion_tick();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(v: &[(f64, f64)]) -> Vec<Key> {
        let mut k: Vec<Key> = v.iter().map(|(t, v)| Key { t: *t, v: *v, ..Default::default() }).collect();
        resolve(&mut k);
        k
    }

    #[test]
    fn curves_pass_through_keys_without_overshoot() {
        let k = keys(&[(0.0, 0.0), (1.0, 1.0), (2.0, 0.2), (3.0, 0.9)]);
        for x in &k {
            assert!((eval(&k, x.t) - x.v).abs() < 1e-9);
        }
        let mut t = 0.0;
        while t <= 3.0 {
            let v = eval(&k, t);
            assert!((-1e-9..=1.0 + 1e-9).contains(&v), "{t}: {v}");
            t += 0.01;
        }
        // The same numbers as curve.ts gives (its tests use these keys).
        let m = eval(&k, 2.5);
        assert!(m > 0.2 && m < 0.9);
        let mut lin = keys(&[(0.0, 0.0), (2.0, 1.0)]);
        lin[0].mode = 2;
        assert!((eval(&lin, 0.5) - 0.25).abs() < 1e-12);
    }

    #[test]
    fn servo_bytes_follow_the_compact_protocol() {
        // 1500 µs on channel 9: 6000 quarter-µs = 112 + 46 × 128.
        assert_eq!(servo_bytes(9, 6000), [0x84, 9, 112, 46]);
        assert_eq!(servo_bytes(3, 0), [0x84, 3, 0, 0]);
        let b = stepper_target_bytes(2, -5);
        let v = (b[2] as i64) | ((b[3] as i64) << 7) | ((b[4] as i64) << 14) | ((b[5] as i64) << 21);
        assert_eq!(v - (1 << 27), -5);
    }

    #[test]
    fn plays_loops_and_falls_back_to_idle() {
        let doc = json!({ "motions": [{ "id": "r", "name": "R", "idle": "idle",
            "controllers": [{ "id": "c", "name": "V", "kind": "virtual", "port": "", "baud": 115200 }],
            "channels": [{ "id": "jaw", "controller": "c", "kind": "servo", "channel": 9, "min": 1000, "max": 2000, "home": 0.5, "invert": false, "speed": 0 }],
            "clips": [
                { "id": "idle", "name": "Idle", "duration": 2, "loop": true, "tracks": [{ "channel": "jaw", "keys": [{ "t": 0, "v": 0.5 }] }] },
                { "id": "talk", "name": "Talk", "duration": 1, "loop": false, "tracks": [{ "channel": "jaw", "keys": [{ "t": 0, "v": 0, "mode": "linear" }, { "t": 1, "v": 1 }] }] }
            ] }] });
        let rigs = parse(&doc);
        let mut i = Inner { rigs: rigs.clone(), ..Default::default() };
        let r = &rigs[0];
        let mut snd = vec![];
        // Nothing asked: the idle animation.
        let v = i.values(r, 0.0, &mut snd).unwrap();
        assert_eq!(i.play["r"].clip, "idle");
        assert!((v["jaw"] - 0.5).abs() < 1e-9);
        i.start(r, "talk", false, 1000.0, &mut snd);
        let v = i.values(r, 1500.0, &mut snd).unwrap();
        assert!((v["jaw"] - 0.5).abs() < 1e-9);
        // After its end it holds its last value, then idles again.
        let v = i.values(r, 2500.0, &mut snd).unwrap();
        assert!((v["jaw"] - 1.0).abs() < 1e-9);
        i.values(r, 2600.0, &mut snd);
        assert_eq!(i.play["r"].clip, "idle");
        assert!((units(&r.chans[0], 0.25) - 1250.0).abs() < 1e-9);
    }
}
