//! Live performance state shared by every page and every computer of an installation: what each
//! mixer layer plays and since when, faders and the crossfader, tempo, and any parameter that
//! operators, MIDI/OSC controllers or rules change while the show runs.
//!
//! Values are addressed `<id>.<property>`, where `<id>` is an exhibit-wide unique id (composition,
//! mixer layer, clip, effect, node operator). Pages draw `live value ?? document value`. The leader
//! owns the values; followers mirror them and forward changes to it. Clip timing is in show-clock
//! milliseconds, so every output on every computer shows the same frame.

use crate::core::CoreRef;
use crate::util::{arr, b, f, num, s};
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Default)]
pub struct Live {
    params: Mutex<Map<String, Value>>,
    model: RwLock<Model>,
    taps: Mutex<HashMap<String, Vec<f64>>>,
}

/// The parts of the exhibit the live services need: compositions, control mappings, media lengths.
#[derive(Default, Clone)]
pub struct Model {
    pub compositions: Vec<Value>,
    pub controls: Vec<Value>,
    /// Media length in seconds by asset id.
    pub durations: HashMap<String, f64>,
    pub settings: Value,
}

impl Model {
    pub fn from_doc(doc: &Value) -> Model {
        let mut durations = HashMap::new();
        if let Some(assets) = doc.get("assets").and_then(Value::as_object) {
            for (id, a) in assets {
                if let Some(d) = a.get("duration").and_then(Value::as_f64) {
                    durations.insert(id.clone(), d);
                }
            }
        }
        Model {
            compositions: arr(doc, "compositions").to_vec(),
            controls: arr(doc, "controls").to_vec(),
            durations,
            settings: doc.get("settings").cloned().unwrap_or(Value::Null),
        }
    }

    /// A composition by id ('' or unknown id with a single composition: the first one).
    pub fn comp(&self, id: &str) -> Option<&Value> {
        self.compositions.iter().find(|c| s(c, "id") == id).or_else(|| if id.is_empty() { self.compositions.first() } else { None })
    }
}

/// Every clip of a composition with its deck, column index and layer id.
fn clips(comp: &Value) -> impl Iterator<Item = (&Value, usize, &String, &Value)> {
    arr(comp, "decks").iter().flat_map(|deck| {
        arr(deck, "columns").iter().enumerate().flat_map(move |(ci, col)| {
            col.get("clips").and_then(Value::as_object).into_iter().flat_map(move |m| m.iter().map(move |(layer, clip)| (deck, ci, layer, clip)))
        })
    })
}

fn find_clip<'a>(comp: &'a Value, clip_id: &str) -> Option<(&'a String, &'a Value)> {
    clips(comp).find(|(_, _, _, c)| s(c, "id") == clip_id).map(|(_, _, l, c)| (l, c))
}

impl Live {
    pub fn snapshot(&self) -> Value {
        Value::Object(self.params.lock().clone())
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        self.params.lock().get(key).cloned()
    }

    pub fn set_model(&self, m: Model) {
        *self.model.write() = m;
    }

    pub fn controls(&self) -> Vec<Value> {
        self.model.read().controls.clone()
    }

    /// Id of the n-th composition (0-based).
    pub fn comp_id(&self, n: usize) -> String {
        self.model.read().compositions.get(n).map(|c| s(c, "id").to_string()).unwrap_or_default()
    }

    pub fn setting(&self, key: &str) -> Value {
        self.model.read().settings.get(key).cloned().unwrap_or(Value::Null)
    }

    /// Applies changes on this computer (null removes a value) and tells its pages.
    pub fn apply(&self, core: &CoreRef, changes: Map<String, Value>, reset: bool) {
        {
            let mut p = self.params.lock();
            if reset {
                p.clear();
            }
            for (k, v) in &changes {
                if v.is_null() {
                    p.remove(k);
                } else {
                    p.insert(k.clone(), v.clone());
                }
            }
        }
        core.broadcast(json!({ "t": "params", "set": changes, "reset": reset }));
    }

    /// Changes values for the whole installation (a follower asks the leader).
    pub fn set(&self, core: &CoreRef, changes: Map<String, Value>) {
        if changes.is_empty() {
            return;
        }
        if core.cluster.is_follower() {
            core.cluster.forward(&json!({ "t": "p", "set": changes }));
            return;
        }
        self.apply(core, changes, false);
    }

    pub fn set1(&self, core: &CoreRef, key: &str, value: Value) {
        let mut m = Map::new();
        m.insert(key.to_string(), value);
        self.set(core, m);
    }

    /// A new exhibit starts from its own document values.
    pub fn reset(&self, core: &CoreRef) {
        self.taps.lock().clear();
        self.apply(core, Map::new(), true);
    }

    // ------------------------------------------------------------ tempo

    /// (beats per minute, show time of a downbeat) of a composition.
    pub fn tempo(&self, comp: &Value) -> (f64, f64) {
        let id = s(comp, "id");
        match self.get(&format!("{id}.bpm")) {
            Some(v) => (f(&v, "bpm", f(comp, "bpm", 120.0)).clamp(20.0, 400.0), f(&v, "at", 0.0)),
            None => (f(comp, "bpm", 120.0).clamp(20.0, 400.0), 0.0),
        }
    }

    /// Every composition of the exhibit (for services that follow their settings).
    pub fn compositions(&self) -> Vec<Value> {
        self.model.read().compositions.clone()
    }

    /// (beats per minute, show time of a bar's first beat) of a composition by id.
    pub fn tempo_of(&self, comp_id: &str) -> (f64, f64) {
        match self.model.read().comp(comp_id) {
            Some(c) => self.tempo(c),
            None => (120.0, 0.0),
        }
    }

    pub fn beats_per_bar(&self, comp_id: &str) -> f64 {
        self.model.read().comp(comp_id).map(|c| f(c, "beatsPerBar", 4.0).max(1.0)).unwrap_or(4.0)
    }

    /// Tempo from outside (MIDI clock, Link, beats found in sound). `at` is the show time of a bar's
    /// first beat, or with `beat_only` of any beat: then the bar keeps its place. Small differences
    /// (a hundredth of a BPM, 2 ms) are left alone, so steady sources do not flood the pages.
    pub fn external_tempo(&self, core: &CoreRef, comp_id: &str, bpm: f64, at: f64, beat_only: bool) {
        let Some(comp) = self.model.read().comp(comp_id).cloned() else { return };
        let bpm = bpm.clamp(20.0, 400.0);
        let (cur, cur_at) = self.tempo(&comp);
        let beat = 60000.0 / bpm;
        let bar = beat * f(&comp, "beatsPerBar", 4.0).max(1.0);
        let at = if beat_only {
            // The beat nearest to where the bar was.
            at + ((cur_at - at) / beat).round() * beat
        } else {
            at
        };
        let unit = if beat_only { beat } else { bar };
        let off = (at - cur_at).rem_euclid(unit);
        let off = off.min(unit - off);
        if (bpm - cur).abs() < 0.01 && off < 2.0 {
            return;
        }
        let now = core.now();
        // Keep the anchor near now, so it stays exact in floating point.
        let at = at + ((now - at) / bar).floor() * bar;
        let mut ch = Map::new();
        self.set_tempo(&comp, (bpm * 1000.0).round() / 1000.0, at, now, &mut ch);
        self.set(core, ch);
    }

    /// The next beat or bar line at or after `now` (`mode` off: now).
    pub fn snap_time(&self, comp: &Value, mode: &str, now: f64) -> f64 {
        if mode != "beat" && mode != "bar" {
            return now;
        }
        let (bpm, at) = self.tempo(comp);
        let beat = 60000.0 / bpm;
        let unit = if mode == "bar" { beat * f(comp, "beatsPerBar", 4.0).max(1.0) } else { beat };
        let k = ((now - at) / unit).floor();
        let last = at + k * unit;
        // Pressed just after a line (late hand): play from that line.
        if now - last < 40.0 {
            return last;
        }
        last + unit
    }

    // ------------------------------------------------------------ clip timing

    /// Length in media seconds between the clip's in and out points.
    pub fn clip_len(&self, clip: &Value) -> f64 {
        let model = self.model.read();
        clip_len(&model, clip)
    }

    /// Media seconds per real second at speed 1 (BPM-synced clips stretch to their beats).
    fn rate(&self, comp: &Value, clip: &Value) -> f64 {
        let tr = &clip["transport"];
        if s(tr, "mode") == "bpm" {
            let (bpm, _) = self.tempo(comp);
            let beats = f(tr, "beats", 4.0).max(0.25);
            self.clip_len(clip) / (beats * 60.0 / bpm)
        } else {
            1.0
        }
    }

    /// Unwrapped playhead in media seconds from the in point.
    fn position(&self, comp: &Value, clip: &Value, play: &Value, now: f64) -> f64 {
        let dt = ((now - f(play, "at", now)) / 1000.0).max(0.0);
        f(play, "pos", 0.0) + dt * self.rate(comp, clip) * f(play, "speed", 1.0) * f(play, "dir", 1.0)
    }

    // ------------------------------------------------------------ mixer actions

    /// Runs one mixer action: `{ type: 'mixer', comp, op, layer?, clip?, column?, deck? }`.
    /// `value` is the action's value (button pressed = true/1, released = 0, fader position …).
    pub fn mixer(&self, core: &CoreRef, a: &Value, value: &Value) {
        let comp = match self.model.read().comp(s(a, "comp")) {
            Some(c) => c.clone(),
            None => return,
        };
        let cid = s(&comp, "id").to_string();
        let now = core.now();
        let op = s(a, "op");
        let press = !matches!(value, Value::Bool(false)) && num(value).map(|x| x > 0.0).unwrap_or(true);
        let layer = self.resolve_layer(&comp, a);
        let mut ch = Map::new();
        match op {
            "launch" => {
                let clip = if !s(a, "clip").is_empty() {
                    find_clip(&comp, s(a, "clip")).map(|(l, c)| (l.clone(), c.clone()))
                } else {
                    let col = self.resolve_column(&comp, a);
                    col.and_then(|ci| self.deck(&comp).and_then(|d| arr(&d, "columns").get(ci).cloned())).and_then(|col| {
                        let l = layer.clone()?;
                        col.get("clips").and_then(|m| m.get(&l)).cloned().map(|c| (l, c))
                    })
                };
                if let Some((l, clip)) = clip {
                    self.launch(&comp, &l, &clip, press, now, &mut ch);
                }
            }
            "release" => {
                if let Some((l, clip)) = find_clip(&comp, s(a, "clip")) {
                    self.launch(&comp, &l.clone(), &clip.clone(), false, now, &mut ch);
                }
            }
            "clear" => {
                if let Some(l) = layer {
                    // A layer group: each of its layers.
                    let members: Vec<String> = arr(&comp, "layers").iter().filter(|x| s(x, "group") == l).map(|x| s(x, "id").to_string()).collect();
                    if members.is_empty() {
                        self.clear(&l, now, &mut ch);
                    }
                    for m in members {
                        self.clear(&m, now, &mut ch);
                    }
                }
            }
            "cue" => {
                // Jump to a cue point (1-based) of the clip the layer plays.
                let Some(l) = layer else { return };
                if !press {
                    return;
                }
                let key = format!("{l}.play");
                let Some(mut play) = self.get(&key) else { return };
                let Some((_, clip)) = find_clip(&comp, s(&play, "clip")) else { return };
                let i = a.get("cue").and_then(num).unwrap_or(1.0).round().max(1.0) as usize;
                let Some(t) = arr(clip, "cues").get(i - 1).and_then(num) else { return };
                let pos = (t - f(&clip["transport"], "in", 0.0)).clamp(0.0, self.clip_len(clip));
                play["pos"] = json!(pos);
                play["start"] = json!(pos);
                play["at"] = json!(now);
                ch.insert(key, play);
            }
            "clear-all" => {
                for l in arr(&comp, "layers") {
                    self.clear(s(l, "id"), now, &mut ch);
                }
                ch.insert(format!("{cid}.column"), Value::Null);
            }
            "column" => {
                if !press {
                    return;
                }
                let Some(ci) = self.resolve_column(&comp, a) else { return };
                let Some(deck) = self.deck(&comp) else { return };
                let Some(col) = arr(&deck, "columns").get(ci).cloned() else { return };
                let clears = b(&comp, "columnClears", true);
                for l in arr(&comp, "layers") {
                    let lid = s(l, "id");
                    match col.get("clips").and_then(|m| m.get(lid)) {
                        Some(clip) => self.launch(&comp, lid, clip, true, now, &mut ch),
                        None if clears => self.clear(lid, now, &mut ch),
                        None => {}
                    }
                }
                ch.insert(format!("{cid}.column"), json!(s(&col, "id")));
            }
            "deck" => {
                let decks = arr(&comp, "decks");
                let id = match value {
                    Value::String(x) if decks.iter().any(|d| s(d, "id") == x) => x.clone(),
                    _ => {
                        let want = s(a, "deck");
                        if decks.iter().any(|d| s(d, "id") == want) {
                            want.to_string()
                        } else {
                            let i = num(value).unwrap_or(1.0).round() as usize;
                            decks.get(i.saturating_sub(1)).map(|d| s(d, "id").to_string()).unwrap_or_default()
                        }
                    }
                };
                if !id.is_empty() {
                    ch.insert(format!("{cid}.deck"), json!(id));
                }
            }
            "next" | "previous" | "random" | "first" => {
                if let Some(l) = layer {
                    if press {
                        self.advance(&comp, &l, op, now, &mut ch);
                    }
                }
            }
            "speed" | "dir" | "seek" => {
                let Some(l) = layer else { return };
                let key = format!("{l}.play");
                let Some(mut play) = self.get(&key) else { return };
                let Some((_, clip)) = find_clip(&comp, s(&play, "clip")) else { return };
                let v = num(value).unwrap_or(if op == "speed" { 1.0 } else { 0.0 });
                let pos = if op == "seek" {
                    if b(a, "fraction", false) { v.clamp(0.0, 1.0) * self.clip_len(clip) } else { v }
                } else {
                    self.position(&comp, clip, &play, now)
                };
                play["pos"] = json!(pos);
                play["at"] = json!(now);
                match op {
                    "speed" => play["speed"] = json!(v.clamp(0.0, 10.0)),
                    "dir" => play["dir"] = json!(v.clamp(-1.0, 1.0).round()),
                    _ => {}
                }
                ch.insert(key, play);
            }
            "bpm-sync" => {
                // Beats found in sound by the primary page: {bpm, at (show time of a beat)}.
                if s(&comp["sync"], "source") == "audio" {
                    let (bpm, at) = (f(value, "bpm", 0.0), f(value, "at", 0.0));
                    if bpm >= 20.0 {
                        self.external_tempo(core, &cid, bpm, at + f(&comp["sync"], "offsetMs", 0.0), true);
                        return;
                    }
                }
            }
            "tap" => {
                if !press {
                    return;
                }
                let mut taps = self.taps.lock();
                let list = taps.entry(cid.clone()).or_default();
                if list.last().map(|t| now - t > 2000.0).unwrap_or(false) {
                    list.clear();
                }
                list.push(now);
                if list.len() > 8 {
                    list.remove(0);
                }
                let (bpm, _) = self.tempo(&comp);
                let n = list.len();
                let new_bpm = if n >= 2 { (60000.0 * (n - 1) as f64 / (list[n - 1] - list[0])).clamp(20.0, 400.0) } else { bpm };
                drop(taps);
                self.set_tempo(&comp, (new_bpm * 100.0).round() / 100.0, now, now, &mut ch);
            }
            "resync" => {
                let (bpm, _) = self.tempo(&comp);
                self.set_tempo(&comp, bpm, now, now, &mut ch);
            }
            "bpm" | "bpm-double" | "bpm-half" | "bpm-nudge" => {
                let (bpm, at) = self.tempo(&comp);
                let new_bpm = match op {
                    "bpm-double" => bpm * 2.0,
                    "bpm-half" => bpm / 2.0,
                    "bpm-nudge" => bpm + num(value).unwrap_or(0.0),
                    _ => num(value).unwrap_or(bpm),
                }
                .clamp(20.0, 400.0);
                // Keep the beat phase.
                let phase = ((now - at) / (60000.0 / bpm)).rem_euclid(1.0);
                let new_at = now - phase * 60000.0 / new_bpm;
                self.set_tempo(&comp, new_bpm, new_at, now, &mut ch);
            }
            "xfade" => {
                ch.insert(format!("{cid}.xfade"), json!(num(value).unwrap_or(0.5).clamp(0.0, 1.0)));
            }
            "opacity" => {
                let target = layer.unwrap_or_else(|| cid.clone());
                ch.insert(format!("{target}.opacity"), json!(num(value).unwrap_or(1.0).clamp(0.0, 1.0)));
            }
            "bypass" | "solo" => {
                if let Some(l) = layer {
                    let key = format!("{l}.{op}");
                    let cur = self.get(&key).map(|v| crate::util::truthy(&v)).unwrap_or_else(|| {
                        arr(&comp, "layers").iter().chain(arr(&comp, "groups").iter()).find(|x| s(x, "id") == l).map(|x| b(x, op, false)).unwrap_or(false)
                    });
                    // A button press toggles; a value sets.
                    let on = match value { Value::Bool(x) => *x, Value::Null => !cur, _ if b(a, "toggle", true) => if press { !cur } else { return }, _ => press };
                    ch.insert(key, json!(on));
                }
            }
            _ => {}
        }
        self.set(core, ch);
    }

    fn resolve_layer(&self, comp: &Value, a: &Value) -> Option<String> {
        let want = s(a, "layer");
        let layers = arr(comp, "layers");
        if want.is_empty() {
            return None;
        }
        if layers.iter().any(|l| s(l, "id") == want) || arr(comp, "groups").iter().any(|g| s(g, "id") == want) {
            return Some(want.to_string());
        }
        // 1-based number from the bottom (Layer 1), as OSC and controllers name them.
        want.parse::<usize>().ok().and_then(|n| layers.get(n.saturating_sub(1))).map(|l| s(l, "id").to_string())
    }

    fn resolve_column(&self, comp: &Value, a: &Value) -> Option<usize> {
        let deck = self.deck(comp)?;
        let cols = arr(&deck, "columns");
        match a.get("column") {
            Some(Value::String(id)) => cols.iter().position(|c| s(c, "id") == id).or_else(|| id.parse::<usize>().ok().map(|n| n.saturating_sub(1))),
            Some(v) => num(v).map(|n| (n.round() as usize).saturating_sub(1)),
            None => None,
        }
        .filter(|i| *i < cols.len())
    }

    /// The deck on show (first deck unless switched).
    fn deck(&self, comp: &Value) -> Option<Value> {
        let decks = arr(comp, "decks");
        let cur = self.get(&format!("{}.deck", s(comp, "id"))).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        decks.iter().find(|d| s(d, "id") == cur).or_else(|| decks.first()).cloned()
    }

    fn launch(&self, comp: &Value, layer_id: &str, clip: &Value, press: bool, now: f64, ch: &mut Map<String, Value>) {
        let key = format!("{layer_id}.play");
        let cur = ch.get(&key).cloned().or_else(|| self.get(&key));
        let cur_clip = cur.as_ref().map(|c| s(c, "clip").to_string()).unwrap_or_default();
        let clip_id = s(clip, "id");
        let trigger = s(clip, "trigger");
        if !press {
            if trigger == "piano" && cur_clip == clip_id {
                self.clear(layer_id, now, ch);
            }
            return;
        }
        if trigger == "toggle" && cur_clip == clip_id {
            self.clear(layer_id, now, ch);
            return;
        }
        let layer = arr(comp, "layers").iter().find(|l| s(l, "id") == layer_id).cloned().unwrap_or(Value::Null);
        let snap = match s(clip, "snap") {
            "" | "layer" => s(&layer, "snap").to_string(),
            other => other.to_string(),
        };
        let at = self.snap_time(comp, &snap, now);
        self.start(comp, layer_id, clip, at, cur.filter(|c| s(c, "clip") != clip_id), ch);
    }

    fn start(&self, _comp: &Value, layer_id: &str, clip: &Value, at: f64, prev: Option<Value>, ch: &mut Map<String, Value>) {
        let tr = &clip["transport"];
        let dir = if f(tr, "dir", 1.0) < 0.0 { -1.0 } else { 1.0 };
        let pos = if dir < 0.0 { self.clip_len(clip) } else { 0.0 };
        let mut play = json!({ "clip": s(clip, "id"), "at": at, "pos": pos, "start": pos, "speed": f(tr, "speed", 1.0), "dir": dir, "tr": at });
        if let Some(mut p) = prev.filter(|p| !s(p, "clip").is_empty()) {
            if let Some(o) = p.as_object_mut() {
                o.remove("prev");
            }
            play["prev"] = p;
        }
        ch.insert(format!("{layer_id}.play"), play);
    }

    fn clear(&self, layer_id: &str, now: f64, ch: &mut Map<String, Value>) {
        let key = format!("{layer_id}.play");
        let cur = ch.get(&key).cloned().or_else(|| self.get(&key));
        let mut play = json!({ "clip": "", "at": now, "tr": now });
        if let Some(mut p) = cur.filter(|p| !s(p, "clip").is_empty()) {
            if let Some(o) = p.as_object_mut() {
                o.remove("prev");
            }
            play["prev"] = p;
        }
        ch.insert(key, play);
    }

    /// Autopilot and the next/previous/random buttons: another clip of the layer in the deck on show.
    fn advance(&self, comp: &Value, layer_id: &str, how: &str, at: f64, ch: &mut Map<String, Value>) {
        let Some(deck) = self.deck(comp) else { return };
        let cols = arr(&deck, "columns");
        let options: Vec<(usize, &Value)> = cols.iter().enumerate().filter_map(|(i, c)| c.get("clips").and_then(|m| m.get(layer_id)).map(|clip| (i, clip))).collect();
        if options.is_empty() {
            return;
        }
        let key = format!("{layer_id}.play");
        let cur = ch.get(&key).cloned().or_else(|| self.get(&key));
        let cur_clip = cur.as_ref().map(|c| s(c, "clip").to_string()).unwrap_or_default();
        let pos = options.iter().position(|(_, c)| s(c, "id") == cur_clip);
        let n = options.len();
        let pick = match (how, pos) {
            ("first", _) => 0,
            ("previous", Some(p)) => (p + n - 1) % n,
            ("previous", None) => n - 1,
            ("random", Some(p)) if n > 1 => {
                // Any other clip.
                let r = rand::random::<usize>() % (n - 1);
                if r >= p { r + 1 } else { r }
            }
            ("random", _) => rand::random::<usize>() % n,
            (_, Some(p)) => (p + 1) % n,
            _ => 0,
        };
        let clip = options[pick].1.clone();
        self.start(comp, layer_id, &clip, at, cur.filter(|c| s(c, "clip") != s(&clip, "id")), ch);
    }

    fn set_tempo(&self, comp: &Value, bpm: f64, at: f64, now: f64, ch: &mut Map<String, Value>) {
        // Re-anchor BPM-synced clips so they continue from where they are.
        for l in arr(comp, "layers") {
            let key = format!("{}.play", s(l, "id"));
            let Some(mut play) = self.get(&key) else { continue };
            let Some((_, clip)) = find_clip(comp, s(&play, "clip")) else { continue };
            if s(&clip["transport"], "mode") != "bpm" {
                continue;
            }
            play["pos"] = json!(self.position(comp, clip, &play, now));
            play["at"] = json!(now.max(f(&play, "at", now)));
            ch.insert(key, play);
        }
        ch.insert(format!("{}.bpm", s(comp, "id")), json!({ "bpm": bpm, "at": at }));
    }

    /// Clips that play once, and layers on autopilot, move on when their clip ends (leader only).
    pub fn tick(&self, core: &CoreRef) {
        if core.cluster.is_follower() {
            return;
        }
        if !self.params.lock().keys().any(|k| k.ends_with(".play")) {
            return;
        }
        let now = core.now();
        let comps = self.model.read().compositions.clone();
        let mut ch = Map::new();
        for comp in &comps {
            for layer in arr(comp, "layers") {
                let lid = s(layer, "id");
                let Some(play) = self.get(&format!("{lid}.play")) else { continue };
                let Some((_, clip)) = find_clip(comp, s(&play, "clip")) else { continue };
                // Timecode clips go where the timecode takes them (see follow_timecode).
                if s(&clip["transport"], "mode") == "timecode" && !core.live.setting("timecode").is_null() {
                    continue;
                }
                let dir = f(&play, "dir", 1.0);
                let speed = f(&play, "speed", 1.0);
                if dir == 0.0 || speed <= 0.0 || f(&play, "at", 0.0) > now {
                    continue;
                }
                let len = self.clip_len(clip);
                let u = self.position(comp, clip, &play, now);
                let progress = (u - f(&play, "start", 0.0)).abs();
                let auto = s(layer, "autopilot");
                let auto = if auto.is_empty() { "off" } else { auto };
                let once = s(&clip["transport"], "loop") == "once";
                let loops = if once { 1.0 } else { f(layer, "autopilotLoops", 1.0).max(1.0) };
                if (auto == "off" && !once) || progress < len * loops {
                    continue;
                }
                // Exact end time, so the next clip starts seamlessly.
                let per_ms = self.rate(comp, clip) * speed / 1000.0;
                let end = f(&play, "at", now) + (len * loops - (f(&play, "pos", 0.0) - f(&play, "start", 0.0)).abs()) / per_ms.max(1e-9);
                let end = end.min(now);
                if auto == "off" {
                    self.clear(lid, end, &mut ch);
                } else {
                    self.advance(comp, lid, auto, end, &mut ch);
                }
            }
        }
        if !ch.is_empty() {
            self.set(core, ch);
        }
    }
}

impl Live {
    /// Clips that follow the timecode: on each layer, the one whose span holds the position plays
    /// (from where the timecode is), and a following clip stops when the position leaves it.
    pub fn follow_timecode(&self, core: &CoreRef, tc: f64) {
        let now = core.now();
        let comps = self.model.read().compositions.clone();
        let mut ch = Map::new();
        for comp in &comps {
            let Some(deck) = self.deck(comp) else { continue };
            for layer in arr(comp, "layers") {
                let lid = s(layer, "id");
                let followers: Vec<&Value> = arr(&deck, "columns")
                    .iter()
                    .filter_map(|col| col.get("clips").and_then(|m| m.get(lid)))
                    .filter(|c| s(&c["transport"], "mode") == "timecode" && b(&c["transport"], "tcFollow", false))
                    .collect();
                if followers.is_empty() {
                    continue;
                }
                let key = format!("{lid}.play");
                let cur = ch.get(&key).cloned().or_else(|| self.get(&key));
                let cur_clip = cur.as_ref().map(|c| s(c, "clip").to_string()).unwrap_or_default();
                let inside = followers.iter().find(|c| {
                    let tr = &c["transport"];
                    let start = f(tr, "tcOffset", 0.0);
                    let span = self.clip_len(c) / f(tr, "speed", 1.0).abs().max(1e-3);
                    tc >= start && tc < start + span
                });
                match inside {
                    Some(c) if s(c, "id") != cur_clip => self.start(comp, lid, c, now, cur.clone().filter(|p| !s(p, "clip").is_empty()), &mut ch),
                    None if followers.iter().any(|c| s(c, "id") == cur_clip) => self.clear(lid, now, &mut ch),
                    _ => {}
                }
            }
        }
        if !ch.is_empty() {
            self.set(core, ch);
        }
    }
}

fn clip_len(model: &Model, clip: &Value) -> f64 {
    let tr = &clip["transport"];
    let src = &clip["source"];
    let media = if s(src, "type") == "media" { model.durations.get(s(src, "asset")).copied().filter(|d| *d > 0.0) } else { None };
    let full = media.unwrap_or_else(|| f(tr, "duration", 10.0).max(0.04));
    let inp = f(tr, "in", 0.0).clamp(0.0, full);
    let out = f(tr, "out", 0.0);
    let out = if out <= inp || out > full { full } else { out };
    (out - inp).max(0.04)
}

/// Autopilot and play-once clips (every 50 ms on the leader).
pub fn start(core: &CoreRef) {
    let core = core.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(50));
        loop {
            tick.tick().await;
            core.live.tick(&core);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn comp() -> Value {
        json!({
            "id": "c1", "bpm": 120, "beatsPerBar": 4,
            "layers": [ { "id": "L1", "autopilot": "next" }, { "id": "L2" } ],
            "decks": [ { "id": "d1", "columns": [
                { "id": "k1", "clips": { "L1": { "id": "a", "transport": { "duration": 2 } }, "L2": { "id": "x", "trigger": "toggle", "transport": { "duration": 5 } } } },
                { "id": "k2", "clips": { "L1": { "id": "b", "transport": { "duration": 3, "mode": "bpm", "beats": 4 } } } }
            ] } ]
        })
    }

    #[test]
    fn snapping_to_beats_and_bars() {
        let live = Live::default();
        let c = comp();
        // 120 bpm: a beat every 500 ms, a bar every 2000 ms, downbeat at 0.
        assert_eq!(live.snap_time(&c, "off", 1234.0), 1234.0);
        assert_eq!(live.snap_time(&c, "beat", 1234.0), 1500.0);
        assert_eq!(live.snap_time(&c, "bar", 1234.0), 2000.0);
        // A late press plays from the line just passed.
        assert_eq!(live.snap_time(&c, "beat", 1510.0), 1500.0);
    }

    #[test]
    fn clip_lengths_and_bpm_rate() {
        let live = Live::default();
        live.set_model(Model { compositions: vec![comp()], ..Default::default() });
        let c = comp();
        let (_, b) = find_clip(&c, "b").unwrap();
        assert_eq!(live.clip_len(b), 3.0);
        // 4 beats at 120 bpm = 2 s for 3 s of media: 1.5× rate.
        assert!((live.rate(&c, b) - 1.5).abs() < 1e-9);
        let play = json!({ "at": 1000.0, "pos": 0.0, "speed": 1.0, "dir": 1.0 });
        assert!((live.position(&c, b, &play, 2000.0) - 1.5).abs() < 1e-9);
    }

    #[test]
    fn groups_and_cue_points() {
        let dir = std::env::temp_dir().join(format!("oex-live-test-{}", crate::util::random_id(8)));
        let opts = crate::core::Options { mode: crate::core::Mode::Serve, exhibit: None, kiosk: false, port: 0, bind: "127.0.0.1".into(), data_dir: Some(dir), node: None, setup: false };
        let core = crate::core::Core::new(&opts).unwrap();
        let c = json!({
            "id": "C", "bpm": 120, "layers": [{ "id": "L1", "group": "G" }, { "id": "L2", "group": "G" }, { "id": "L3" }],
            "groups": [{ "id": "G", "bypass": false }],
            "decks": [{ "id": "k", "columns": [{ "id": "c1", "clips": {
                "L1": { "id": "a", "transport": { "duration": 10, "in": 1 }, "cues": [3.5, null, 6] },
                "L2": { "id": "b", "transport": { "duration": 4 } } } }] }]
        });
        core.live.set_model(Model { compositions: vec![c], ..Default::default() });
        core.live.mixer(&core, &json!({ "comp": "C", "op": "column", "column": 1 }), &json!(1));
        assert_eq!(core.live.get("L1.play").unwrap()["clip"], "a");
        // Cue 1 at media 3.5 s with the in point at 1 s: 2.5 s into the clip; cue 2 is not set.
        core.live.mixer(&core, &json!({ "comp": "C", "op": "cue", "layer": "L1", "cue": 1 }), &json!(1));
        assert_eq!(core.live.get("L1.play").unwrap()["pos"], json!(2.5));
        core.live.mixer(&core, &json!({ "comp": "C", "op": "cue", "layer": "L1", "cue": 2 }), &json!(1));
        assert_eq!(core.live.get("L1.play").unwrap()["pos"], json!(2.5));
        // A group: bypass toggles its own value; clear stops its layers, not the others.
        core.live.mixer(&core, &json!({ "comp": "C", "op": "bypass", "layer": "G" }), &Value::Null);
        assert_eq!(core.live.get("G.bypass"), Some(json!(true)));
        core.live.mixer(&core, &json!({ "comp": "C", "op": "clear", "layer": "G" }), &json!(1));
        assert_eq!(core.live.get("L1.play").unwrap()["clip"], "");
        assert_eq!(core.live.get("L2.play").unwrap()["clip"], "");
    }

    #[test]
    fn toggles_columns_and_autopilot() {
        let live = Live::default();
        live.set_model(Model { compositions: vec![comp()], ..Default::default() });
        let c = comp();
        let mut ch = Map::new();
        let (_, x) = find_clip(&c, "x").unwrap();
        live.launch(&c, "L2", x, true, 0.0, &mut ch);
        live.apply_local(ch.clone());
        assert_eq!(s(&live.get("L2.play").unwrap(), "clip"), "x");
        // Toggle clips stop on the second press.
        let mut ch = Map::new();
        live.launch(&c, "L2", x, true, 10.0, &mut ch);
        assert_eq!(s(&ch["L2.play"], "clip"), "");
        // Autopilot: clip a (2 s) moves on to b at exactly 2 s.
        let (_, a) = find_clip(&c, "a").unwrap();
        let mut ch = Map::new();
        live.start(&c, "L1", a, 0.0, None, &mut ch);
        live.apply_local(ch);
        let mut ch = Map::new();
        live.advance(&c, "L1", "next", 2000.0, &mut ch);
        let p = &ch["L1.play"];
        assert_eq!(s(p, "clip"), "b");
        assert_eq!(f(p, "at", 0.0), 2000.0);
        assert_eq!(s(&p["prev"], "clip"), "a");
    }

    impl Live {
        fn apply_local(&self, changes: Map<String, Value>) {
            let mut p = self.params.lock();
            for (k, v) in changes {
                p.insert(k, v);
            }
        }
    }
}
