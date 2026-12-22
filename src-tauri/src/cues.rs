//! Show control: cue lists with GO, in the manner of theatre playback software. A cue waits (pre-wait), does its
//! action, and may carry on to the next cue by itself: auto-continue once its post-wait has passed (counted from
//! the action's start), auto-follow when its action ends. GO starts the cue standing by (the playhead) and moves
//! the playhead on. Cues also start from triggers: hot keys (pages), MIDI, OSC, the show timecode, the time of day
//! and exhibit events.
//!
//! The core keeps the timing and does what happens outside pages: exhibit actions, network (OSC, UDP, TCP, HTTP)
//! and MIDI messages (MIDI Show Control too), timecode, and light levels (merged into the DMX output). Sound,
//! video and text cues are played by the pages from `state.cues.active`: show-clock times plus level, pan,
//! opacity and geometry envelopes, so every window that plays them stays in step. Group cues run their children
//! all at once (timeline), one after another (playlist), the first only (then the playhead goes into the group,
//! or past it) or one at random. Control cues start, stop, pause, load, reset, re-target, arm or disarm another
//! cue, move the playhead (go to) or let a looping sound finish its loop (devamp).
//!
//! `POST /api/cues` `{cmd, list?, cue?, at?}`: go, stop, pause, resume, panic, reset, start, stop-cue,
//! pause-cue, resume-cue, load, playhead, devamp; it answers with the state. OSC on the control port: /go,
//! /stop, /pause, /resume, /panic, /reset, /cue/<number>/start|stop|pause|resume|load|devamp,
//! /playhead/<number>, /cue/selected/start, and every cue's own trigger address.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::session::Event;
use crate::util::{self, f, s};
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;

/// A value changing over time (show-clock ms): from `from` to `to` over `dur` ms from `start`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Env {
    pub from: f64,
    pub to: f64,
    pub start: f64,
    pub dur: f64,
    /// 0 linear, 1 S-curve, 2 exponential.
    pub curve: u8,
}

impl Env {
    pub fn hold(v: f64) -> Env {
        Env { from: v, to: v, start: 0.0, dur: 0.0, curve: 0 }
    }
    pub fn at(&self, now: f64) -> f64 {
        if self.dur <= 0.0 || now >= self.start + self.dur {
            return self.to;
        }
        if now <= self.start {
            return self.from;
        }
        let t = (now - self.start) / self.dur;
        let k = match self.curve {
            1 => t * t * (3.0 - 2.0 * t),
            2 => t * t,
            _ => t,
        };
        self.from + (self.to - self.from) * k
    }
    fn ramp(&mut self, now: f64, to: f64, dur_ms: f64, curve: u8) {
        *self = Env { from: self.at(now), to, start: now, dur: dur_ms.max(0.0), curve };
    }
    fn json(&self) -> Value {
        json!([round(self.from), round(self.to), round(self.start), round(self.dur), self.curve])
    }
}

fn round(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// Silence, in dB.
pub const SILENT: f64 = -60.0;

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    Pre,
    Action,
    /// The action is over; waiting for the post-wait to start the next cue.
    Post,
}

#[derive(Clone, Debug)]
struct Inst {
    id: u64,
    cue: String,
    list: String,
    parent: Option<u64>,
    phase: Phase,
    started: f64,
    action_at: f64,
    paused: Option<f64>,
    /// Action length in seconds (infinite: until stopped).
    len: f64,
    /// One pass of looping media (s).
    pass: f64,
    continued: bool,
    level: Env,
    pan: Env,
    opacity: Env,
    x: Env,
    y: Env,
    scale: Env,
    stop_at: Option<f64>,
    armed: bool,
    /// Playlist groups: the next child to play.
    next_child: usize,
}

/// What to do once the lock is let go (it may start rules, which may start cues).
enum Effect {
    Perform(Vec<Value>),
    Net(Value),
    Theatre(Value),
    Midi(Value),
    Timecode(String, Option<f64>),
    Script(String, String),
    Lights,
}

#[derive(Default)]
struct Inner {
    lists: Vec<Value>,
    cues: HashMap<String, Value>,
    /// Cue id → (list id, the group it is in).
    place: HashMap<String, (String, Option<String>)>,
    /// "L:<list>" or "G:<group cue>" → the cue ids in it, in order.
    order: HashMap<String, Vec<String>>,
    playheads: HashMap<String, String>,
    active: Vec<Inst>,
    next_id: u64,
    armed: HashMap<String, bool>,
    targets: HashMap<String, String>,
    /// Light levels 0–255 by (universe, channel 1–512).
    lights: BTreeMap<(u16, u16), Env>,
    light_dest: (bool, String),
    last_go: f64,
    durations: HashMap<String, f64>,
    wall_fired: HashMap<String, String>,
    last_tc: Option<f64>,
    published: String,
    lights_sent: String,
}

#[derive(Default)]
pub struct Cues {
    inner: Mutex<Inner>,
}

fn container_of(i: &Inner, cue: &str) -> String {
    match i.place.get(cue) {
        Some((_, Some(g))) => format!("G:{g}"),
        Some((l, None)) => format!("L:{l}"),
        None => String::new(),
    }
}

/// The cue after `cue` in its list or group (past the group's end: none).
fn next_in(i: &Inner, cue: &str) -> Option<String> {
    let c = container_of(i, cue);
    let list = i.order.get(&c)?;
    let k = list.iter().position(|x| x == cue)?;
    list.get(k + 1).cloned()
}

/// Where the playhead goes after `cue`: the next cue, or after the group it ends.
fn after(i: &Inner, cue: &str) -> String {
    if let Some(n) = next_in(i, cue) {
        return n;
    }
    match i.place.get(cue) {
        Some((_, Some(g))) => after(i, g),
        _ => String::new(),
    }
}

fn kind(c: &Value) -> &str {
    s(c, "type")
}

fn curve_of(c: &Value) -> u8 {
    match s(c.get("fade").unwrap_or(&Value::Null), "curve") {
        "s-curve" => 1,
        "exponential" => 2,
        _ => 0,
    }
}

/// Media that cues play (sound, video, text): pages need them in the state.
fn is_media(k: &str) -> bool {
    matches!(k, "audio" | "video" | "text")
}

impl Inner {
    fn load(&mut self, doc: &Value) {
        self.lists = util::arr(doc, "cueLists").to_vec();
        self.cues.clear();
        self.place.clear();
        let old_order = std::mem::take(&mut self.order);
        fn walk(i: &mut Inner, list: &str, group: Option<&str>, cues: &[Value]) {
            let key = match group {
                Some(g) => format!("G:{g}"),
                None => format!("L:{list}"),
            };
            let mut ids = vec![];
            for c in cues {
                let id = s(c, "id").to_string();
                if id.is_empty() {
                    continue;
                }
                ids.push(id.clone());
                i.cues.insert(id.clone(), c.clone());
                i.place.insert(id.clone(), (list.to_string(), group.map(str::to_string)));
                if kind(c) == "group" {
                    walk(i, list, Some(&id), util::arr(c, "children"));
                }
            }
            i.order.insert(key, ids);
        }
        let lists = self.lists.clone();
        for l in &lists {
            walk(self, s(l, "id"), None, util::arr(l, "cues"));
        }
        // Playheads stay on their cue while it exists; otherwise the first cue.
        let mut heads = HashMap::new();
        for l in &lists {
            let id = s(l, "id").to_string();
            // An empty playhead (after the last cue) stays empty, unless the list had no cues before.
            let was_empty = old_order.get(&format!("L:{id}")).map(|v| v.is_empty()).unwrap_or(true);
            let keep = self.playheads.get(&id).filter(|c| self.cues.contains_key(*c) || (c.is_empty() && !was_empty)).cloned();
            let first = self.order.get(&format!("L:{id}")).and_then(|v| v.first()).cloned().unwrap_or_default();
            heads.insert(id, keep.unwrap_or(first));
        }
        self.playheads = heads;
        let known: HashSet<String> = self.cues.keys().cloned().collect();
        self.active.retain(|a| known.contains(&a.cue));
        self.durations = doc
            .get("assets")
            .and_then(Value::as_object)
            .map(|m| m.iter().filter_map(|(k, a)| a.get("duration").and_then(Value::as_f64).filter(|d| *d > 0.0).map(|d| (k.clone(), d))).collect())
            .unwrap_or_default();
        let out = doc.get("lighting").and_then(|l| l.get("outputs")).and_then(Value::as_array).and_then(|o| o.first()).cloned().unwrap_or(Value::Null);
        self.light_dest = (s(&out, "protocol") != "sacn", s(&out, "host").to_string());
    }

    fn target(&self, cue: &str) -> String {
        self.targets.get(cue).cloned().unwrap_or_else(|| self.cues.get(cue).map(|c| s(c, "target").to_string()).unwrap_or_default())
    }

    fn armed(&self, cue: &str) -> bool {
        self.armed.get(cue).copied().unwrap_or_else(|| self.cues.get(cue).and_then(|c| c.get("armed")).and_then(Value::as_bool).unwrap_or(true))
    }

    /// Instances of a cue and, for a group, of everything in it.
    fn instances_of(&self, cue: &str) -> Vec<u64> {
        let mut ids: Vec<u64> = self.active.iter().filter(|a| a.cue == cue).map(|a| a.id).collect();
        let mut k = 0;
        while k < ids.len() {
            let p = ids[k];
            ids.extend(self.active.iter().filter(|a| a.parent == Some(p)).map(|a| a.id));
            k += 1;
        }
        ids
    }

    fn inst(&mut self, id: u64) -> Option<&mut Inst> {
        self.active.iter_mut().find(|a| a.id == id)
    }

    /// Starts a cue (and its waits); returns its instance.
    fn start(&mut self, cue: &str, parent: Option<u64>, now: f64, fx: &mut Vec<Effect>) -> Option<u64> {
        let c = self.cues.get(cue)?.clone();
        let list = self.place.get(cue).map(|p| p.0.clone()).unwrap_or_default();
        self.next_id += 1;
        let id = self.next_id;
        let pre = f(&c, "preWait", 0.0).max(0.0) * 1000.0;
        self.active.push(Inst {
            id,
            cue: cue.to_string(),
            list,
            parent,
            phase: Phase::Pre,
            started: now,
            action_at: now + pre,
            paused: None,
            len: 0.0,
            pass: 0.0,
            continued: false,
            level: Env::hold(0.0),
            pan: Env::hold(0.0),
            opacity: Env::hold(1.0),
            x: Env::hold(0.0),
            y: Env::hold(0.0),
            scale: Env::hold(1.0),
            stop_at: None,
            armed: self.armed(cue),
            next_child: 0,
        });
        if pre <= 0.0 {
            self.begin(id, now + pre, fx);
        }
        Some(id)
    }

    /// The action of a cue starts.
    fn begin(&mut self, id: u64, at: f64, fx: &mut Vec<Effect>) {
        let Some(a) = self.inst(id) else { return };
        a.phase = Phase::Action;
        a.action_at = at;
        let (cue, armed) = (a.cue.clone(), a.armed);
        let Some(c) = self.cues.get(&cue).cloned() else { return };
        let k = kind(&c).to_string();
        let dur = f(&c, "duration", 0.0).max(0.0);
        if !armed {
            // Disarmed: the waits and the continue mode work; nothing happens.
            if let Some(a) = self.inst(id) {
                a.len = if k == "wait" { dur } else { 0.0 };
            }
            return;
        }
        let target = self.target(&cue);
        let mut len = 0.0;
        match k.as_str() {
            "audio" | "video" => {
                let media = self.durations.get(s(&c, "asset")).copied();
                let rate = f(&c, "rate", 1.0).clamp(0.05, 16.0);
                let start = f(&c, "start", 0.0).max(0.0);
                let pass = match media {
                    Some(d) => {
                        let end = f(&c, "end", 0.0);
                        let e = if end > 0.0 { end.min(d) } else { d };
                        ((e - start).max(0.0)) / rate
                    }
                    // A still picture (video cue) or an unknown length: its duration, or until stopped.
                    None => if dur > 0.0 { dur } else { f64::INFINITY },
                };
                let loops = f(&c, "loops", 1.0).max(0.0);
                len = if loops == 0.0 || !pass.is_finite() { f64::INFINITY } else { pass * loops };
                let level = f(&c, "level", 0.0);
                let fade_in = f(&c, "fadeIn", 0.0).max(0.0) * 1000.0;
                let a = self.inst(id).unwrap();
                a.pass = pass;
                a.level = if fade_in > 0.0 { Env { from: SILENT, to: level, start: at, dur: fade_in, curve: 0 } } else { Env::hold(level) };
                a.pan = Env::hold(f(&c, "pan", 0.0).clamp(-1.0, 1.0));
                let op = f(&c, "opacity", 1.0).clamp(0.0, 1.0);
                a.opacity = if fade_in > 0.0 && k == "video" { Env { from: 0.0, to: op, start: at, dur: fade_in, curve: 0 } } else { Env::hold(op) };
                a.x = Env::hold(f(&c, "x", 0.0));
                a.y = Env::hold(f(&c, "y", 0.0));
                a.scale = Env::hold(f(&c, "scale", 1.0));
            }
            "text" => {
                len = if dur > 0.0 { dur } else { f64::INFINITY };
                let fade_in = f(&c, "fadeIn", 0.0).max(0.0) * 1000.0;
                let op = f(&c, "opacity", 1.0).clamp(0.0, 1.0);
                let a = self.inst(id).unwrap();
                a.opacity = if fade_in > 0.0 { Env { from: 0.0, to: op, start: at, dur: fade_in, curve: 0 } } else { Env::hold(op) };
                a.x = Env::hold(f(&c, "x", 0.0));
                a.y = Env::hold(f(&c, "y", 0.0));
                a.scale = Env::hold(f(&c, "scale", 1.0));
            }
            "wait" => len = dur,
            "fade" => {
                len = dur;
                let fade = c.get("fade").cloned().unwrap_or(Value::Null);
                let curve = curve_of(&c);
                let ms = dur * 1000.0;
                let stop = fade.get("stopWhenDone").and_then(Value::as_bool).unwrap_or(false);
                for t in self.instances_of(&target) {
                    let Some(a) = self.inst(t) else { continue };
                    let num = |k: &str| fade.get(k).and_then(Value::as_f64);
                    if let Some(v) = num("level") {
                        a.level.ramp(at, v, ms, curve);
                    }
                    if let Some(v) = num("pan") {
                        a.pan.ramp(at, v.clamp(-1.0, 1.0), ms, curve);
                    }
                    if let Some(v) = num("opacity") {
                        a.opacity.ramp(at, v.clamp(0.0, 1.0), ms, curve);
                    }
                    if let Some(v) = num("x") {
                        a.x.ramp(at, v, ms, curve);
                    }
                    if let Some(v) = num("y") {
                        a.y.ramp(at, v, ms, curve);
                    }
                    if let Some(v) = num("scale") {
                        a.scale.ramp(at, v, ms, curve);
                    }
                    if stop {
                        a.stop_at = Some(at + ms);
                    }
                }
            }
            "light" => {
                len = dur;
                let ms = dur * 1000.0;
                for l in util::arr(&c, "levels") {
                    let u = f(l, "universe", 1.0).clamp(0.0, 32767.0) as u16;
                    let ch = f(l, "channel", 1.0).clamp(1.0, 512.0) as u16;
                    let v = (f(l, "value", 0.0).clamp(0.0, 100.0) * 2.55).round();
                    let e = self.lights.entry((u, ch)).or_insert(Env::hold(0.0));
                    e.ramp(at, v, ms, 0);
                }
                fx.push(Effect::Lights);
            }
            "network" => fx.push(Effect::Net(c.clone())),
            "theatre" => fx.push(Effect::Theatre(c.get("theatre").cloned().unwrap_or(Value::Null))),
            "midi" => fx.push(Effect::Midi(c.clone())),
            "timecode" => {
                let tc = c.get("tc").cloned().unwrap_or(Value::Null);
                fx.push(Effect::Timecode(s(&tc, "op").to_string(), tc.get("at").and_then(Value::as_f64)));
            }
            "script" => fx.push(Effect::Script(s(&c, "code").to_string(), s(&c, "name").to_string())),
            "exhibit" => fx.push(Effect::Perform(util::arr(&c, "actions").to_vec())),
            "start" => {
                if !target.is_empty() {
                    self.start(&target, None, at, fx);
                }
            }
            "stop" => self.stop_cue(&target),
            "pause" => self.pause_cue(&target, at),
            "load" => self.load_cue(&target, f(&c, "loadAt", 0.0), at),
            "reset" => {
                self.armed.remove(&target);
                self.targets.remove(&target);
            }
            "goto" => {
                if let Some((list, _)) = self.place.get(&target).cloned() {
                    self.playheads.insert(list, target.clone());
                }
            }
            "target" => {
                let nt = s(&c, "newTarget").to_string();
                if !target.is_empty() {
                    self.targets.insert(target.clone(), nt);
                }
            }
            "arm" | "disarm" => {
                if !target.is_empty() {
                    self.armed.insert(target.clone(), k == "arm");
                }
            }
            "devamp" => self.devamp(&target, at),
            "group" => {
                len = f64::INFINITY;
                let children = self.order.get(&format!("G:{cue}")).cloned().unwrap_or_default();
                match s(&c, "mode") {
                    "first-enter" | "first-go" => {
                        if let Some(first) = children.first() {
                            self.start(first, Some(id), at, fx);
                        }
                        if s(&c, "mode") == "first-enter" {
                            if let Some((list, _)) = self.place.get(&cue).cloned() {
                                let next = children.get(1).cloned().unwrap_or_else(|| after(self, &cue));
                                self.playheads.insert(list, next);
                            }
                        }
                    }
                    "random" => {
                        use rand::Rng;
                        if !children.is_empty() {
                            let k = rand::thread_rng().gen_range(0..children.len());
                            self.start(&children[k], Some(id), at, fx);
                        }
                    }
                    "playlist" => {
                        if let Some(first) = children.first() {
                            self.start(first, Some(id), at, fx);
                            if let Some(a) = self.inst(id) {
                                a.next_child = 1;
                            }
                        }
                    }
                    _ => {
                        for ch in &children {
                            self.start(ch, Some(id), at, fx);
                        }
                    }
                }
            }
            _ => {}
        }
        if let Some(a) = self.inst(id) {
            a.len = len;
        }
    }

    /// Starts the cue after `inst`'s cue (auto-continue, auto-follow); the playhead moves past it.
    fn continue_after(&mut self, inst: &Inst, now: f64, fx: &mut Vec<Effect>) {
        let Some(next) = next_in(self, &inst.cue) else { return };
        if inst.parent.is_none() && self.playheads.get(&inst.list) == Some(&next) {
            let past = after(self, &next);
            self.playheads.insert(inst.list.clone(), past);
        }
        self.start(&next, inst.parent, now, fx);
    }

    fn remove_tree(&mut self, id: u64) {
        let mut gone = vec![id];
        let mut k = 0;
        while k < gone.len() {
            let p = gone[k];
            gone.extend(self.active.iter().filter(|a| a.parent == Some(p)).map(|a| a.id));
            k += 1;
        }
        self.active.retain(|a| !gone.contains(&a.id));
    }

    /// A looping sound or video finishes the pass it is in, then stops.
    fn devamp(&mut self, cue: &str, now: f64) {
        for t in self.instances_of(cue) {
            if let Some(a) = self.inst(t) {
                if a.pass.is_finite() && a.pass > 0.0 {
                    let elapsed = a.paused.unwrap_or(now) - a.action_at;
                    a.len = a.pass * ((elapsed / 1000.0 / a.pass).floor() + 1.0);
                }
            }
        }
    }

    fn stop_cue(&mut self, cue: &str) {
        for id in self.instances_of(cue) {
            self.remove_tree(id);
        }
    }

    fn pause_ids(&mut self, ids: &[u64], now: f64) {
        for a in self.active.iter_mut().filter(|a| ids.contains(&a.id)) {
            if a.paused.is_none() {
                a.paused = Some(now);
            }
        }
    }

    fn resume_ids(&mut self, ids: &[u64], now: f64) {
        for a in self.active.iter_mut().filter(|a| ids.contains(&a.id)) {
            if let Some(p) = a.paused.take() {
                let by = now - p;
                a.started += by;
                a.action_at += by;
                for e in [&mut a.level, &mut a.pan, &mut a.opacity, &mut a.x, &mut a.y, &mut a.scale] {
                    if e.dur > 0.0 {
                        e.start += by;
                    }
                }
                if let Some(s) = a.stop_at.as_mut() {
                    *s += by;
                }
            }
        }
    }

    fn pause_cue(&mut self, cue: &str, now: f64) {
        let ids = self.instances_of(cue);
        self.pause_ids(&ids, now);
    }

    /// Loads a cue to a time (s into its action), paused: GO or resume plays it from there.
    fn load_cue(&mut self, cue: &str, at_s: f64, now: f64) {
        self.stop_cue(cue);
        let mut fx = vec![];
        let c = self.cues.get(cue).cloned().unwrap_or(Value::Null);
        let pre = f(&c, "preWait", 0.0).max(0.0);
        if let Some(id) = self.start(cue, None, now - (at_s + pre) * 1000.0, &mut fx) {
            if let Some(a) = self.inst(id) {
                if a.phase == Phase::Pre {
                    // begin() runs on the next tick (the pre-wait is already over).
                }
                a.paused = Some(now);
            }
        }
        // Loading does not run actions (sending messages is left to the real start).
        drop(fx);
    }

    /// Light levels now, by universe.
    fn light_frame(&self, now: f64) -> HashMap<u16, [u8; 512]> {
        let mut out: HashMap<u16, [u8; 512]> = HashMap::new();
        for ((u, ch), e) in &self.lights {
            let v = e.at(now).round().clamp(0.0, 255.0) as u8;
            let d = out.entry(*u).or_insert([0u8; 512]);
            d[(*ch as usize - 1).min(511)] = v;
        }
        out
    }

    fn lights_moving(&self, now: f64) -> bool {
        self.lights.values().any(|e| e.dur > 0.0 && now < e.start + e.dur + 50.0)
    }

    fn state(&self, now: f64) -> Value {
        let lists: serde_json::Map<String, Value> = self
            .lists
            .iter()
            .map(|l| {
                let id = s(l, "id").to_string();
                (id.clone(), json!({ "playhead": self.playheads.get(&id).cloned().unwrap_or_default() }))
            })
            .collect();
        let active: Vec<Value> = self
            .active
            .iter()
            .map(|a| {
                let c = self.cues.get(&a.cue);
                let k = c.map(kind).unwrap_or("");
                let mut v = json!({
                    "inst": a.id, "cue": a.cue, "list": a.list, "type": k, "parent": a.parent,
                    "phase": match a.phase { Phase::Pre => "pre", Phase::Action => "action", Phase::Post => "post" },
                    "started": round(a.started), "at": round(a.action_at), "paused": a.paused.map(round),
                    "len": if a.len.is_finite() { json!(round(a.len)) } else { Value::Null },
                    "armed": a.armed,
                });
                if is_media(k) {
                    v["pass"] = if a.pass.is_finite() { json!(round(a.pass)) } else { Value::Null };
                    v["level"] = a.level.json();
                    v["pan"] = a.pan.json();
                    v["opacity"] = a.opacity.json();
                    v["x"] = a.x.json();
                    v["y"] = a.y.json();
                    v["scale"] = a.scale.json();
                    v["stopAt"] = a.stop_at.map(|x| json!(round(x))).unwrap_or(Value::Null);
                }
                v
            })
            .collect();
        let lights: Vec<Value> = self.lights.iter().map(|((u, ch), e)| json!([u, ch, round(e.at(now))])).collect();
        json!({ "lists": lists, "active": active, "lights": lights })
    }

    /// Advances every cue to `now`.
    fn tick(&mut self, now: f64, fx: &mut Vec<Effect>) {
        // Pre-waits that are over.
        let starting: Vec<(u64, f64)> = self.active.iter().filter(|a| a.phase == Phase::Pre && a.paused.is_none() && now >= a.action_at).map(|a| (a.id, a.action_at)).collect();
        for (id, at) in starting {
            self.begin(id, at, fx);
        }
        // Auto-continue after the post-wait.
        let mut cont: Vec<Inst> = vec![];
        for a in self.active.iter_mut() {
            if a.paused.is_some() || a.phase == Phase::Pre || a.continued {
                continue;
            }
            let Some(c) = self.cues.get(&a.cue) else { continue };
            if s(c, "continue") == "auto-continue" && now >= a.action_at + f(c, "postWait", 0.0).max(0.0) * 1000.0 {
                a.continued = true;
                cont.push(a.clone());
            }
        }
        for a in cont {
            self.continue_after(&a, now, fx);
        }
        // Playlists: the next child when the current one is over.
        let groups: Vec<u64> = self.active.iter().filter(|a| a.phase == Phase::Action && a.paused.is_none() && self.cues.get(&a.cue).map(|c| kind(c) == "group" && s(c, "mode") == "playlist").unwrap_or(false)).map(|a| a.id).collect();
        for g in groups {
            if self.active.iter().any(|a| a.parent == Some(g)) {
                continue;
            }
            let (cue, next) = match self.inst(g) {
                Some(a) => (a.cue.clone(), a.next_child),
                None => continue,
            };
            let children = self.order.get(&format!("G:{cue}")).cloned().unwrap_or_default();
            let looped = self.cues.get(&cue).and_then(|c| c.get("loop")).and_then(Value::as_bool).unwrap_or(false);
            let k = if next < children.len() { Some(next) } else if looped && !children.is_empty() { Some(0) } else { None };
            if let Some(k) = k {
                self.start(&children[k], Some(g), now, fx);
                if let Some(a) = self.inst(g) {
                    a.next_child = k + 1;
                }
            }
        }
        // Actions that are over (again while groups end because their last child did).
        for _ in 0..8 {
            if !self.end_actions(now, fx) {
                break;
            }
        }
        // Post phases whose post-wait is over (the continue happened above).
        self.active.retain(|a| !(a.phase == Phase::Post && a.continued));
    }

    /// Ends the actions that are over; false when none was.
    fn end_actions(&mut self, now: f64, fx: &mut Vec<Effect>) -> bool {
        let mut ended: Vec<Inst> = vec![];
        for a in &self.active {
            if a.paused.is_some() || a.phase != Phase::Action {
                continue;
            }
            let stopped = a.stop_at.is_some_and(|t| now >= t);
            let done = if self.cues.get(&a.cue).map(|c| kind(c) == "group").unwrap_or(false) {
                let running_children = self.active.iter().any(|x| x.parent == Some(a.id));
                let playlist_more = self.cues.get(&a.cue).map(|c| s(c, "mode") == "playlist").unwrap_or(false) && {
                    let n = self.order.get(&format!("G:{}", a.cue)).map(Vec::len).unwrap_or(0);
                    a.next_child < n || self.cues.get(&a.cue).and_then(|c| c.get("loop")).and_then(Value::as_bool).unwrap_or(false)
                };
                a.phase == Phase::Action && !running_children && !playlist_more && now > a.action_at
            } else {
                a.len.is_finite() && now >= a.action_at + a.len * 1000.0
            };
            if stopped || done {
                ended.push(a.clone());
            }
        }
        let any = !ended.is_empty();
        for a in ended {
            let c = self.cues.get(&a.cue).cloned().unwrap_or(Value::Null);
            let stopped = a.stop_at.is_some_and(|t| now >= t);
            if !stopped && s(&c, "continue") == "auto-follow" {
                self.continue_after(&a, now, fx);
            }
            let waiting = !stopped && s(&c, "continue") == "auto-continue" && !a.continued;
            if waiting {
                // The post-wait is longer than the action: keep counting.
                let id = a.id;
                let kids: Vec<u64> = self.active.iter().filter(|x| x.parent == Some(id)).map(|x| x.id).collect();
                for k in kids {
                    self.remove_tree(k);
                }
                if let Some(x) = self.inst(id) {
                    x.phase = Phase::Post;
                }
            } else {
                self.remove_tree(a.id);
            }
        }
        any
    }
}

pub fn routes() -> Router<CoreRef> {
    Router::new().route("/api/cues", post(command))
}

async fn command(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    core.cues_command(&b);
    Ok(Json(core.cues_state()))
}

/// Starts the ticker (every 10 ms; the state is published when it changes).
pub fn start(core: &CoreRef) {
    let core = core.clone();
    tokio::spawn(async move {
        let mut iv = tokio::time::interval(Duration::from_millis(10));
        iv.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            iv.tick().await;
            if core.cluster.is_follower() {
                continue;
            }
            core.cues_tick();
        }
    });
}

impl crate::core::Core {
    /// Reads the cue lists of a newly opened (or edited) exhibit.
    pub fn cues_load(self: &CoreRef, doc: &Value) {
        self.cues.inner.lock().load(doc);
        self.cues_publish();
    }

    pub fn cues_state(&self) -> Value {
        let now = self.now();
        self.cues.inner.lock().state(now)
    }

    /// Cue lists as a phone remote shows them: number, name and type of each cue (group children indented).
    pub fn cues_remote(&self) -> Value {
        let i = self.cues.inner.lock();
        fn walk(cues: &[Value], depth: usize, out: &mut Vec<Value>) {
            for c in cues {
                let name = match s(c, "name") {
                    "" => match kind(c) {
                        "memo" => "Memo".to_string(),
                        k => {
                            let mut t = k.to_string();
                            if let Some(f) = t.get_mut(0..1) {
                                f.make_ascii_uppercase();
                            }
                            t
                        }
                    },
                    n => n.to_string(),
                };
                out.push(json!({ "id": s(c, "id"), "number": s(c, "number"), "name": name, "type": kind(c), "depth": depth, "color": s(c, "color") }));
                if depth < 4 {
                    walk(util::arr(c, "children"), depth + 1, out);
                }
            }
        }
        let lists: Vec<Value> = i
            .lists
            .iter()
            .map(|l| {
                let mut cues = vec![];
                walk(util::arr(l, "cues"), 0, &mut cues);
                json!({ "id": s(l, "id"), "name": s(l, "name"), "cues": cues })
            })
            .collect();
        Value::Array(lists)
    }

    fn cues_publish(self: &CoreRef) {
        let now = self.now();
        let v = {
            let mut i = self.cues.inner.lock();
            let v = i.state(now);
            // Light levels change every tick while they fade: pages need only the rest.
            let mut key = v.clone();
            key["lights"] = Value::Null;
            let k = key.to_string();
            if k == i.published {
                return;
            }
            i.published = k;
            v
        };
        self.session.set_cues(v);
    }

    fn cues_effects(self: &CoreRef, fx: Vec<Effect>) {
        for e in fx {
            match e {
                Effect::Perform(actions) => self.perform(&actions),
                Effect::Theatre(t) => {
                    let core = self.clone();
                    tokio::spawn(async move {
                        let command = s(&t, "command").to_string();
                        let value = if command == "black" { if t.get("on").and_then(Value::as_bool).unwrap_or(true) { 1.0 } else { 0.0 } } else { f(&t, "code", 0.0) };
                        core.hw.theatre(&core, s(&t, "device"), &command, value).await;
                    });
                }
                Effect::Net(c) => {
                    let core = self.clone();
                    tokio::spawn(async move {
                        if let Err(e) = send_net(&core, &c).await {
                            core.note("warn", format!("Cue {}: {e}", cue_label(&c)));
                        }
                    });
                }
                Effect::Midi(c) => {
                    let core = self.clone();
                    tokio::spawn(async move {
                        let m = c.get("midi").cloned().unwrap_or(Value::Null);
                        let msgs = midi_bytes(&m);
                        if msgs.is_empty() {
                            return;
                        }
                        if let Err(e) = crate::bridges::midi_out(s(&m, "port"), msgs).await {
                            core.note("warn", format!("Cue {}: {e}", cue_label(&c)));
                        }
                    });
                }
                Effect::Timecode(op, at) => {
                    let op = match op.as_str() {
                        "locate" => "locate",
                        "stop" => "stop",
                        _ => "start",
                    };
                    self.timecode.internal(self, op, at);
                }
                Effect::Script(code, name) => self.broadcast(json!({ "t": "cmd", "cmd": "script", "code": code, "cue": name, "at": self.now() })),
                Effect::Lights => self.cues_lights(true),
            }
        }
    }

    /// Sends the light levels (while they fade, and once when they settle).
    fn cues_lights(self: &CoreRef, force: bool) {
        let now = self.now();
        let (frame, dest, key) = {
            let mut i = self.cues.inner.lock();
            if !force && !i.lights_moving(now) {
                return;
            }
            let frame = i.light_frame(now);
            let key: String = frame.iter().map(|(u, d)| format!("{u}:{}", d.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","))).collect::<Vec<_>>().join(";");
            if key == i.lights_sent && !force {
                return;
            }
            i.lights_sent = key.clone();
            (frame, i.light_dest.clone(), key)
        };
        drop(key);
        // Universes at zero everywhere are no longer held.
        let frame: HashMap<u16, [u8; 512]> = frame.into_iter().filter(|(_, d)| d.iter().any(|x| *x > 0)).collect();
        self.lighting.cue_levels(frame, dest.0, &dest.1);
    }

    pub fn cues_tick(self: &CoreRef) {
        let now = self.now();
        let mut fx = vec![];
        {
            let mut i = self.cues.inner.lock();
            if i.lists.is_empty() && i.active.is_empty() {
                return;
            }
            i.tick(now, &mut fx);
        }
        self.cues_triggers(now, &mut fx);
        self.cues_effects(fx);
        self.cues_lights(false);
        self.cues_publish();
    }

    /// Time of day and timecode triggers.
    fn cues_triggers(self: &CoreRef, now: f64, fx: &mut Vec<Effect>) {
        let tc = self.timecode.position(self);
        let local = chrono::Local::now();
        let (date, hms, hm) = (local.format("%Y-%m-%d").to_string(), local.format("%H:%M:%S").to_string(), local.format("%H:%M").to_string());
        let mut i = self.cues.inner.lock();
        let mut start: Vec<String> = vec![];
        let prev_tc = i.last_tc;
        i.last_tc = tc.filter(|t| t.1).map(|t| t.0);
        for (id, c) in &i.cues {
            let Some(t) = c.get("triggers") else { continue };
            if let Some(w) = t.get("wallclock").and_then(Value::as_str).filter(|w| !w.is_empty()) {
                let hit = if w.len() <= 5 { hm == w && local.format("%S").to_string() == "00" } else { hms == w };
                if hit && i.wall_fired.get(id) != Some(&date) {
                    start.push(id.clone());
                }
            }
            if let (Some(at), Some((pos, true)), Some(p)) = (t.get("timecode").and_then(Value::as_f64), tc, prev_tc) {
                if p < at && at <= pos && pos - p < 1.0 {
                    start.push(id.clone());
                }
            }
        }
        for id in start {
            if i.cues.get(&id).and_then(|c| c.get("triggers")).and_then(|t| t.get("wallclock")).is_some() {
                i.wall_fired.insert(id.clone(), date.clone());
            }
            i.start(&id, None, now, fx);
        }
    }

    /// Commands from pages (the operator), OSC and the remote.
    pub fn cues_command(self: &CoreRef, b: &Value) {
        if self.cluster.is_follower() {
            return;
        }
        let now = self.now();
        let mut fx = vec![];
        {
            let mut i = self.cues.inner.lock();
            let list = {
                let l = s(b, "list");
                if l.is_empty() { i.lists.first().map(|x| s(x, "id").to_string()).unwrap_or_default() } else { l.to_string() }
            };
            let cue = s(b, "cue").to_string();
            match s(b, "cmd") {
                "go" => {
                    let gap = i.lists.iter().find(|l| s(l, "id") == list).map(|l| f(l, "doubleGo", 0.3)).unwrap_or(0.3) * 1000.0;
                    if now - i.last_go >= gap {
                        i.last_go = now;
                        let head = i.playheads.get(&list).cloned().unwrap_or_default();
                        if !head.is_empty() {
                            let next = after(&i, &head);
                            i.playheads.insert(list.clone(), next);
                            // A loaded (paused) cue at the playhead plays on.
                            if i.active.iter().any(|a| a.cue == head && a.paused.is_some()) {
                                let ids = i.instances_of(&head);
                                i.resume_ids(&ids, now);
                            } else {
                                i.start(&head, None, now, &mut fx);
                            }
                        }
                    }
                }
                "start" => {
                    if !cue.is_empty() {
                        i.start(&cue, None, now, &mut fx);
                    }
                }
                "stop" => {
                    i.active.clear();
                }
                "stop-cue" => i.stop_cue(&cue),
                "pause" => {
                    let ids: Vec<u64> = i.active.iter().map(|a| a.id).collect();
                    i.pause_ids(&ids, now);
                }
                "resume" => {
                    let ids: Vec<u64> = i.active.iter().map(|a| a.id).collect();
                    i.resume_ids(&ids, now);
                }
                "pause-cue" => i.pause_cue(&cue, now),
                "resume-cue" => {
                    let ids = i.instances_of(&cue);
                    i.resume_ids(&ids, now);
                }
                "load" => i.load_cue(&cue, f(b, "at", 0.0), now),
                "devamp" => i.devamp(&cue, now),
                "playhead" => {
                    if cue.is_empty() || i.cues.contains_key(&cue) {
                        let l = i.place.get(&cue).map(|p| p.0.clone()).unwrap_or(list);
                        i.playheads.insert(l, cue);
                    }
                }
                "panic" => {
                    let secs = i.lists.iter().find(|l| s(l, "id") == list).map(|l| f(l, "panic", 1.0)).unwrap_or(1.0).max(0.0);
                    let ms = secs * 1000.0;
                    let media: Vec<u64> = i.active.iter().filter(|a| i.cues.get(&a.cue).map(|c| is_media(kind(c))).unwrap_or(false)).map(|a| a.id).collect();
                    i.active.retain(|a| media.contains(&a.id));
                    for a in i.active.iter_mut() {
                        a.paused = None;
                        a.level.ramp(now, SILENT, ms, 0);
                        a.opacity.ramp(now, 0.0, ms, 0);
                        a.stop_at = Some(now + ms);
                        a.parent = None;
                    }
                    for e in i.lights.values_mut() {
                        e.ramp(now, 0.0, ms, 0);
                    }
                    fx.push(Effect::Lights);
                }
                "reset" => {
                    i.active.clear();
                    i.armed.clear();
                    i.targets.clear();
                    let lists: Vec<String> = i.lists.iter().map(|l| s(l, "id").to_string()).collect();
                    for l in lists {
                        let first = i.order.get(&format!("L:{l}")).and_then(|v| v.first()).cloned().unwrap_or_default();
                        i.playheads.insert(l, first);
                    }
                    i.lights.clear();
                    fx.push(Effect::Lights);
                }
                _ => {}
            }
        }
        self.cues_effects(fx);
        self.cues_publish();
    }

    /// Exhibit events that start cues (`triggers.event`).
    pub fn cues_on_event(self: &CoreRef, ev: &Event) {
        if ev.kind != "event" {
            return;
        }
        let ids: Vec<String> = {
            let i = self.cues.inner.lock();
            i.cues.iter().filter(|(_, c)| c.get("triggers").and_then(|t| t.get("event")).and_then(Value::as_str) == Some(ev.source.as_str())).map(|(id, _)| id.clone()).collect()
        };
        for id in ids {
            self.cues_command(&json!({ "cmd": "start", "cue": id }));
        }
    }

    /// MIDI input that starts cues (`triggers.midi`).
    pub fn cues_on_midi(self: &CoreRef, msg: &[u8]) {
        if msg.is_empty() {
            return;
        }
        let (st, ch) = (msg[0] & 0xF0, (msg[0] & 0x0F) as f64 + 1.0);
        let (k, n, v) = match (st, msg.len()) {
            (0x90, 3) if msg[2] > 0 => ("note", msg[1] as f64, msg[2] as f64),
            (0xB0, 3) => ("cc", msg[1] as f64, msg[2] as f64),
            (0xC0, 2) => ("pc", msg[1] as f64, 0.0),
            _ => return,
        };
        let ids: Vec<String> = {
            let i = self.cues.inner.lock();
            i.cues
                .iter()
                .filter(|(_, c)| {
                    let Some(m) = c.get("triggers").and_then(|t| t.get("midi")) else { return false };
                    s(m, "kind") == k && f(m, "channel", 1.0) == ch && f(m, "number", -1.0) == n && m.get("value").and_then(Value::as_f64).map(|x| x == v).unwrap_or(true)
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in ids {
            self.cues_command(&json!({ "cmd": "start", "cue": id }));
        }
    }

    /// OSC for cues; true when the address was one.
    pub fn cues_osc(self: &CoreRef, addr: &str, args: &[Value]) -> bool {
        let parts: Vec<&str> = addr.trim_matches('/').split('/').collect();
        let number = |n: &str| -> Option<String> {
            let i = self.cues.inner.lock();
            i.cues.iter().find(|(_, c)| s(c, "number") == n).map(|(id, _)| id.clone())
        };
        let cmd = |c: &str| json!({ "cmd": c });
        match parts.as_slice() {
            ["go"] => self.cues_command(&cmd("go")),
            ["stop"] => self.cues_command(&cmd("stop")),
            ["pause"] => self.cues_command(&cmd("pause")),
            ["resume"] => self.cues_command(&cmd("resume")),
            ["panic"] => self.cues_command(&cmd("panic")),
            ["reset"] => self.cues_command(&cmd("reset")),
            ["playhead", n] | ["select", n] => {
                if let Some(id) = number(n) {
                    self.cues_command(&json!({ "cmd": "playhead", "cue": id }));
                }
            }
            ["cue", "selected", "start"] => self.cues_command(&cmd("go")),
            ["cue", n, op] => {
                let Some(id) = number(n) else { return true };
                let c = match *op {
                    "start" => "start",
                    "stop" => "stop-cue",
                    "pause" => "pause-cue",
                    "resume" => "resume-cue",
                    "load" => "load",
                    "devamp" => "devamp",
                    _ => return true,
                };
                let at = args.first().and_then(Value::as_f64).unwrap_or(0.0);
                self.cues_command(&json!({ "cmd": c, "cue": id, "at": at }));
            }
            _ => {
                // A cue's own trigger address.
                let ids: Vec<String> = {
                    let i = self.cues.inner.lock();
                    i.cues.iter().filter(|(_, c)| c.get("triggers").and_then(|t| t.get("osc")).and_then(Value::as_str) == Some(addr)).map(|(id, _)| id.clone()).collect()
                };
                if ids.is_empty() {
                    return false;
                }
                for id in ids {
                    self.cues_command(&json!({ "cmd": "start", "cue": id }));
                }
            }
        }
        true
    }
}

fn cue_label(c: &Value) -> String {
    let (n, name) = (s(c, "number"), s(c, "name"));
    if n.is_empty() { name.to_string() } else { format!("{n} {name}") }
}

/// The bytes of a MIDI cue's message.
pub fn midi_bytes(m: &Value) -> Vec<Vec<u8>> {
    let ch = (f(m, "channel", 1.0).clamp(1.0, 16.0) as u8) - 1;
    let n = f(m, "number", 0.0).clamp(0.0, 127.0) as u8;
    let v = f(m, "value", 127.0).clamp(0.0, 127.0) as u8;
    match s(m, "kind") {
        "note-on" => vec![vec![0x90 | ch, n, v]],
        "note-off" => vec![vec![0x80 | ch, n, 0]],
        "cc" => vec![vec![0xB0 | ch, n, v]],
        "pc" => vec![vec![0xC0 | ch, n]],
        "msc" => {
            // MIDI Show Control: F0 7F <device> 02 <format: 0x01 lighting … 0x7F all> <command> <cue> [00 <list>] F7.
            let msc = m.get("msc").cloned().unwrap_or(Value::Null);
            let cmd: u8 = match s(&msc, "command") {
                "stop" => 0x02,
                "resume" => 0x03,
                "load" => 0x05,
                "all-off" => 0x08,
                "reset" => 0x0A,
                _ => 0x01,
            };
            let mut b = vec![0xF0, 0x7F, f(&msc, "device", 0.0).clamp(0.0, 127.0) as u8, 0x02, 0x7F, cmd];
            let cue = s(&msc, "cue");
            if !cue.is_empty() && matches!(cmd, 0x01 | 0x02 | 0x03 | 0x05) {
                b.extend(cue.bytes().filter(|c| c.is_ascii_digit() || *c == b'.'));
                let list = s(&msc, "list");
                if !list.is_empty() {
                    b.push(0x00);
                    b.extend(list.bytes().filter(|c| c.is_ascii_digit() || *c == b'.'));
                }
            }
            b.push(0xF7);
            vec![b]
        }
        "sysex" => {
            let bytes: Vec<u8> = s(m, "sysex").split(|c: char| c.is_whitespace() || c == ',').filter(|t| !t.is_empty()).filter_map(|t| u8::from_str_radix(t.trim_start_matches("0x"), 16).ok()).collect();
            if bytes.is_empty() {
                vec![]
            } else {
                vec![bytes]
            }
        }
        _ => vec![],
    }
}

async fn send_net(core: &CoreRef, c: &Value) -> anyhow::Result<()> {
    let n = c.get("net").cloned().unwrap_or(Value::Null);
    let port = f(&n, "port", 0.0).clamp(0.0, 65535.0) as u16;
    let ev = Event::new("cue", s(c, "id"), "", Value::Null);
    match s(&n, "kind") {
        "osc" => {
            let args: Vec<Value> = util::arr(&n, "args").to_vec();
            let packets = crate::bridges::osc_packets(&[json!({ "address": core.interpolate(s(&n, "address"), &ev), "args": args })])?;
            crate::bridges::udp_out(s(&n, "host"), port, packets).await
        }
        "udp" => {
            let data = crate::bridges::payload(&core.interpolate(s(&n, "data"), &ev), "text")?;
            crate::bridges::udp_out(s(&n, "host"), port, vec![data]).await
        }
        "tcp" => {
            use tokio::io::AsyncWriteExt;
            let host = if s(&n, "host").is_empty() { "127.0.0.1" } else { s(&n, "host") };
            let mut sock = tokio::time::timeout(Duration::from_secs(5), tokio::net::TcpStream::connect((host, port))).await??;
            sock.write_all(core.interpolate(s(&n, "data"), &ev).as_bytes()).await?;
            sock.flush().await?;
            Ok(())
        }
        "http" => {
            let a = json!({ "type": "webhook", "url": s(&n, "url"), "method": if s(&n, "method").is_empty() { "POST" } else { s(&n, "method") }, "body": s(&n, "body") });
            crate::data::act(core, &a, &ev);
            Ok(())
        }
        other => anyhow::bail!("unknown network cue kind {other:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(id: &str, ty: &str, extra: Value) -> Value {
        let mut c = json!({ "id": id, "type": ty, "number": id, "name": id, "preWait": 0, "postWait": 0, "continue": "none" });
        if let Value::Object(m) = extra {
            for (k, v) in m {
                c[k] = v;
            }
        }
        c
    }

    fn inner(cues: Vec<Value>) -> Inner {
        let mut i = Inner::default();
        i.load(&json!({ "cueLists": [{ "id": "L", "name": "Main", "cues": cues }], "assets": { "A": { "duration": 2.0 } } }));
        i
    }

    fn go(i: &mut Inner, now: f64) {
        let mut fx = vec![];
        let head = i.playheads["L"].clone();
        let next = after(i, &head);
        i.playheads.insert("L".into(), next);
        i.start(&head, None, now, &mut fx);
    }

    fn running(i: &Inner) -> Vec<String> {
        let mut v: Vec<String> = i.active.iter().filter(|a| a.phase == Phase::Action).map(|a| a.cue.clone()).collect();
        v.sort();
        v
    }

    #[test]
    fn go_waits_and_continues() {
        let mut i = inner(vec![
            cue("1", "wait", json!({ "duration": 1.0, "continue": "auto-follow" })),
            cue("2", "wait", json!({ "duration": 1.0, "preWait": 0.5, "continue": "auto-continue", "postWait": 0.2 })),
            cue("3", "audio", json!({ "asset": "A" })),
            cue("4", "memo", json!({})),
        ]);
        assert_eq!(i.playheads["L"], "1");
        go(&mut i, 0.0);
        assert_eq!(i.playheads["L"], "2");
        let mut fx = vec![];
        i.tick(500.0, &mut fx);
        assert_eq!(running(&i), vec!["1"]);
        // 1 ends at 1 s and follows into 2 (pre-wait 0.5 s); the playhead moves past 2.
        i.tick(1000.0, &mut fx);
        assert_eq!(i.playheads["L"], "3");
        assert!(running(&i).is_empty());
        i.tick(1500.0, &mut fx);
        assert_eq!(running(&i), vec!["2"]);
        // 2's post-wait (0.2 s after its action started) starts 3.
        i.tick(1700.0, &mut fx);
        assert_eq!(running(&i), vec!["2", "3"]);
        assert_eq!(i.playheads["L"], "4");
        // The sound plays 2 s.
        i.tick(3600.0, &mut fx);
        assert_eq!(running(&i), vec!["3"]);
        i.tick(3800.0, &mut fx);
        assert!(i.active.is_empty());
    }

    #[test]
    fn fades_pause_and_groups() {
        let mut i = inner(vec![
            cue("1", "audio", json!({ "asset": "A", "loops": 0, "level": -6.0 })),
            cue("2", "fade", json!({ "target": "1", "duration": 1.0, "fade": { "level": -26.0, "stopWhenDone": true } })),
            cue("G", "group", json!({ "mode": "timeline", "children": [cue("g1", "wait", json!({ "duration": 0.5 })), cue("g2", "wait", json!({ "duration": 1.0, "preWait": 0.2 }))] })),
        ]);
        go(&mut i, 0.0);
        let mut fx = vec![];
        i.tick(10_000.0, &mut fx);
        assert_eq!(running(&i), vec!["1"], "a looping sound plays on");
        go(&mut i, 10_000.0);
        let a = i.active.iter().find(|a| a.cue == "1").unwrap();
        assert!((a.level.at(10_500.0) + 16.0).abs() < 1e-9, "half way down");
        // Paused for 2 s: the fade waits.
        let ids: Vec<u64> = i.active.iter().map(|a| a.id).collect();
        i.pause_ids(&ids, 10_500.0);
        i.tick(12_000.0, &mut fx);
        assert!(i.active.iter().any(|a| a.cue == "1"));
        i.resume_ids(&ids, 12_500.0);
        let a = i.active.iter().find(|a| a.cue == "1").unwrap();
        assert!((a.level.at(12_750.0) + 21.0).abs() < 1e-9);
        i.tick(13_000.0, &mut fx);
        assert!(!i.active.iter().any(|a| a.cue == "1"), "stopped when the fade ended");
        // A timeline group: both children; the group ends with the last.
        go(&mut i, 20_000.0);
        i.tick(20_300.0, &mut fx);
        assert_eq!(running(&i), vec!["G", "g1", "g2"]);
        i.tick(20_600.0, &mut fx);
        assert_eq!(running(&i), vec!["G", "g2"]);
        i.tick(21_250.0, &mut fx);
        assert!(i.active.is_empty());
    }

    #[test]
    fn devamp_lights_and_control_cues() {
        let mut i = inner(vec![
            cue("1", "audio", json!({ "asset": "A", "loops": 0 })),
            cue("2", "devamp", json!({ "target": "1" })),
            cue("3", "light", json!({ "duration": 2.0, "levels": [{ "universe": 1, "channel": 5, "value": 100 }] })),
            cue("4", "disarm", json!({ "target": "5" })),
            cue("5", "exhibit", json!({ "actions": [{ "type": "set", "var": "x", "value": { "value": 1 } }] })),
        ]);
        go(&mut i, 0.0);
        go(&mut i, 4_500.0);
        let a = i.active.iter().find(|a| a.cue == "1").unwrap();
        assert_eq!(a.len, 6.0, "finishes the third pass");
        go(&mut i, 5_000.0);
        let f = i.light_frame(6_000.0);
        assert_eq!(f[&1][4], 128);
        assert_eq!(i.light_frame(7_000.0)[&1][4], 255);
        go(&mut i, 7_000.0);
        assert!(!i.armed("5"));
        let mut fx = vec![];
        let head = i.playheads["L"].clone();
        assert_eq!(head, "5");
        i.start(&head, None, 7_100.0, &mut fx);
        assert!(fx.iter().all(|e| !matches!(e, Effect::Perform(_))), "a disarmed cue does nothing");
    }

    #[test]
    fn midi_show_control_bytes() {
        let m = json!({ "kind": "msc", "msc": { "device": 1, "command": "go", "cue": "12.5", "list": "2" } });
        assert_eq!(midi_bytes(&m), vec![vec![0xF0, 0x7F, 1, 2, 0x7F, 1, b'1', b'2', b'.', b'5', 0, b'2', 0xF7]]);
        assert_eq!(midi_bytes(&json!({ "kind": "note-on", "channel": 2, "number": 60, "value": 100 })), vec![vec![0x91, 60, 100]]);
    }
}
