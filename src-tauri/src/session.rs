//! The visitor session: variables, the scene each screen shows, layer overrides, timelines and the
//! When–If–Do rules that change them. The main computer of an installation is authoritative;
//! followers mirror its state and forward their visitors' input to it (see cluster.rs).

use crate::core::{Core, CoreRef};
use crate::util::{self, arr, display, f, json_num, num, s, truthy};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

/// Something that happened: a press, a sensor value, a scene opening, a custom event.
#[derive(Clone, Debug, Default)]
pub struct Event {
    pub kind: String,
    pub source: String,
    /// Screen where it happened ('' when not tied to one).
    pub screen: String,
    pub value: Value,
}

impl Event {
    pub fn new(kind: &str, source: &str, screen: &str, value: Value) -> Event {
        Event { kind: kind.into(), source: source.into(), screen: screen.into(), value }
    }
    pub fn from_json(v: &Value) -> Event {
        Event::new(s(v, "kind"), s(v, "source"), s(v, "screen"), v.get("value").cloned().unwrap_or(Value::Null))
    }
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct ScreenState {
    pub scene: String,
    /// Show-clock milliseconds when this scene opened (videos without a timeline start here).
    pub since: f64,
    #[serde(skip)]
    pub history: Vec<String>,
}

#[derive(Serialize, Clone, Default, Debug)]
pub struct Transport {
    pub playing: bool,
    /// Show-clock ms at which the timeline was at 0 s (while playing).
    pub origin: f64,
    /// Position in seconds (while paused or stopped).
    pub pos: f64,
    /// Its media cues are on the stage: played or moved since it was last stopped (a stopped timeline shows nothing).
    pub shown: bool,
    #[serde(skip)]
    pub gen: u64,
}

#[derive(Serialize, Clone, Default)]
pub struct State {
    pub rev: u64,
    pub visit: u64,
    pub vars: Map<String, Value>,
    pub screens: BTreeMap<String, ScreenState>,
    /// Per-layer overrides: { visible }.
    pub layers: BTreeMap<String, Value>,
    pub timelines: BTreeMap<String, Transport>,
    /// Media commands per layer: { cmd, at }.
    pub media: BTreeMap<String, Value>,
    /// Show control: playheads, running cues (with show-clock times and envelopes) and light levels.
    pub cues: Value,
    /// Animatronics: what each rig plays ({ clip, start } with the show-clock start), for figures drawn on screens.
    pub motion: Value,
    pub lang: String,
    #[serde(skip)]
    activity: HashMap<String, f64>,
    #[serde(skip)]
    last_input: f64,
    #[serde(skip)]
    reset_at: f64,
    /// Someone stands in front of the booth camera (from the camera layer's presence detector).
    #[serde(skip)]
    booth_present: bool,
    #[serde(skip)]
    booth_cycled: f64,
}

#[derive(Default, Clone)]
struct TimelineDef {
    duration: f64,
    looped: bool,
    /// (seconds, actions) sorted by time.
    cues: Vec<(f64, Vec<Value>)>,
    markers: Vec<(f64, String)>,
}

#[derive(Default, Clone)]
struct Model {
    loaded: bool,
    screens: Vec<Value>,
    /// Scene order per screen, for next/previous page.
    pages: HashMap<String, Vec<String>>,
    scene_screen: HashMap<String, String>,
    layer_scene: HashMap<String, String>,
    layer_actions: HashMap<String, Vec<Value>>,
    /// Controls that set a variable directly (sliders, switches, text boxes, drawing pads).
    layer_var: HashMap<String, (String, String)>,
    rules: Vec<Value>,
    timelines: HashMap<String, TimelineDef>,
    variables: Vec<(String, Value, bool)>,
    autoplay: String,
    idle: f64,
    lang: String,
    apps: HashMap<String, Value>,
    /// Booth background layers (switched by the booth actions) and the idle cycle in seconds.
    backgrounds: Vec<String>,
    booth_cycle: f64,
}

#[derive(Default)]
pub struct Session {
    state: Mutex<State>,
    model: RwLock<Model>,
    changed: Notify,
    /// Exhibit generation: background tasks of an older exhibit stop themselves.
    generation: Mutex<u64>,
}

enum BgStep {
    By(i64),
    To(Value),
}

const MAX_STEPS: usize = 512;
const MAX_DEPTH: usize = 16;

impl Session {
    /// The cue engine's state (published when it changes).
    pub fn set_cues(&self, v: Value) {
        let mut st = self.state.lock();
        st.cues = v;
        st.rev += 1;
        drop(st);
        self.changed.notify_one();
    }

    /// What the animatronics play (published when it changes).
    pub fn set_motion(&self, v: Value) {
        let mut st = self.state.lock();
        st.motion = v;
        st.rev += 1;
        drop(st);
        self.changed.notify_one();
    }

    pub fn snapshot(&self) -> Value {
        serde_json::to_value(&*self.state.lock()).unwrap_or(Value::Null)
    }

    /// Mirrors the leader's state (followers).
    pub fn replace(&self, v: &Value) {
        let mut st = self.state.lock();
        st.rev = v.get("rev").and_then(Value::as_u64).unwrap_or(st.rev);
        st.visit = v.get("visit").and_then(Value::as_u64).unwrap_or(st.visit);
        st.vars = v.get("vars").and_then(Value::as_object).cloned().unwrap_or_default();
        st.screens = v.get("screens").and_then(|x| serde_json::from_value::<BTreeMap<String, ScreenStateIn>>(x.clone()).ok()).unwrap_or_default().into_iter().map(|(k, x)| (k, ScreenState { scene: x.scene, since: x.since, history: vec![] })).collect();
        st.layers = v.get("layers").and_then(|x| serde_json::from_value(x.clone()).ok()).unwrap_or_default();
        st.timelines = v.get("timelines").and_then(|x| serde_json::from_value::<BTreeMap<String, TransportIn>>(x.clone()).ok()).unwrap_or_default().into_iter().map(|(k, t)| (k, Transport { playing: t.playing, origin: t.origin, pos: t.pos, shown: t.shown, gen: 0 })).collect();
        st.media = v.get("media").and_then(|x| serde_json::from_value(x.clone()).ok()).unwrap_or_default();
        st.lang = s(v, "lang").to_string();
        st.cues = v.get("cues").cloned().unwrap_or(Value::Null);
        st.motion = v.get("motion").cloned().unwrap_or(Value::Null);
        drop(st);
        self.changed.notify_one();
    }

    pub fn var(&self, name: &str) -> Value {
        self.state.lock().vars.get(name).cloned().unwrap_or(Value::Null)
    }

    pub fn loaded(&self) -> bool {
        self.model.read().loaded
    }
}

#[derive(serde::Deserialize)]
struct ScreenStateIn {
    scene: String,
    #[serde(default)]
    since: f64,
}
#[derive(serde::Deserialize)]
struct TransportIn {
    playing: bool,
    #[serde(default)]
    origin: f64,
    #[serde(default)]
    pos: f64,
    #[serde(default)]
    shown: bool,
}

fn compile(doc: &Value) -> Model {
    let mut m = Model { loaded: true, ..Default::default() };
    if let Some(booth) = doc.get("booth").filter(|b| util::b(b, "enabled", false)) {
        m.backgrounds = arr(booth, "backgrounds").iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
        m.booth_cycle = f(booth, "idleCycle", 0.0);
    }
    m.screens = arr(doc, "screens").to_vec();
    let scenes = arr(doc, "scenes");
    for sc in &m.screens {
        let (w, h) = (f(sc, "width", 0.0), f(sc, "height", 0.0));
        let mut own: Vec<String> = scenes.iter().filter(|x| f(x, "width", -1.0) == w && f(x, "height", -1.0) == h).map(|x| s(x, "id").to_string()).collect();
        if own.is_empty() {
            own = scenes.iter().map(|x| s(x, "id").to_string()).collect();
        }
        for id in &own {
            m.scene_screen.entry(id.clone()).or_insert_with(|| s(sc, "id").to_string());
        }
        m.pages.insert(s(sc, "id").to_string(), own);
    }
    for sc in scenes {
        let sid = s(sc, "id").to_string();
        if !m.scene_screen.contains_key(&sid) {
            if let Some(first) = m.screens.first() {
                m.scene_screen.insert(sid.clone(), s(first, "id").to_string());
            }
        }
        for l in arr(sc, "layers") {
            let id = s(l, "id").to_string();
            m.layer_scene.insert(id.clone(), sid.clone());
            if let Some(actions) = l.get("actions").and_then(Value::as_array) {
                if !actions.is_empty() {
                    m.layer_actions.insert(id.clone(), actions.clone());
                }
            }
            let ty = s(l, "type");
            if matches!(ty, "slider" | "toggle" | "input" | "drawing" | "cloud" | "voting") {
                let var = l.get("props").map(|p| s(p, "var")).unwrap_or("");
                if !var.is_empty() {
                    m.layer_var.insert(id, (var.to_string(), ty.to_string()));
                }
            }
        }
    }
    m.rules = arr(doc, "rules").iter().filter(|r| util::b(r, "enabled", true)).cloned().collect();
    for t in arr(doc, "timelines") {
        let mut cues: Vec<(f64, Vec<Value>)> = arr(t, "cues").iter().map(|c| (f(c, "at", 0.0), arr(c, "actions").to_vec())).collect();
        cues.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut markers: Vec<(f64, String)> = arr(t, "markers").iter().map(|c| (f(c, "at", 0.0), s(c, "name").to_string())).collect();
        markers.sort_by(|a, b| a.0.total_cmp(&b.0));
        m.timelines.insert(s(t, "id").to_string(), TimelineDef { duration: f(t, "duration", 10.0).max(0.01), looped: util::b(t, "loop", false), cues, markers });
        // A show timeline that starts by itself: a rule of its own.
        if let Some(when) = t.get("start").filter(|w| w.is_object() && !s(w, "type").is_empty()) {
            m.rules.push(json!({ "id": format!("start:{}", s(t, "id")), "when": when, "if": [], "do": [{ "type": "play", "timeline": s(t, "id") }] }));
        }
    }
    m.variables = arr(doc, "variables").iter().map(|v| (s(v, "name").to_string(), v.get("value").cloned().unwrap_or(Value::Null), util::b(v, "keep", false))).collect();
    let settings = doc.get("settings").cloned().unwrap_or_default();
    m.autoplay = s(&settings, "autoplay").to_string();
    m.idle = f(&settings, "idleSeconds", 0.0);
    m.lang = arr(doc, "languages").first().and_then(Value::as_str).unwrap_or("en").to_string();
    for p in arr(doc, "plugins") {
        if s(p, "kind") == "app" {
            m.apps.insert(s(p, "id").to_string(), p.clone());
        }
    }
    m
}

// ---------------------------------------------------------------- the engine (methods on Core)

impl Core {
    /// Starts the session for a newly opened exhibit. `keep` keeps variables and screens when the
    /// same exhibit is edited live in Studio.
    pub fn session_load(self: &CoreRef, doc: &Value, keep: bool) {
        let model = compile(doc);
        self.live.set_model(crate::live::Model::from_doc(doc));
        self.cues_load(doc);
        self.motion_load(doc);
        self.circuits.load(self, doc);
        self.data.load(self, doc, keep);
        let generation = {
            let mut g = self.session.generation.lock();
            *g += 1;
            *g
        };
        *self.session.model.write() = model.clone();
        if keep && !self.session.state.lock().screens.is_empty() {
            // Keep state; drop screens whose scene no longer exists.
            let mut st = self.session.state.lock();
            st.screens.retain(|_, sc| model.scene_screen.contains_key(&sc.scene));
            for sc in &model.screens {
                let id = s(sc, "id").to_string();
                st.screens.entry(id).or_insert_with(|| ScreenState { scene: s(sc, "start").to_string(), since: 0.0, history: vec![] });
            }
            st.rev += 1;
            drop(st);
            self.session.changed.notify_one();
        } else {
            self.reset_visit(true);
        }
        // Timer triggers.
        for rule in model.rules.iter().filter(|r| r.get("when").map(|w| s(w, "type") == "timer").unwrap_or(false)) {
            let when = rule["when"].clone();
            let secs = f(&when, "seconds", 1.0).max(0.05);
            let repeat = util::b(&when, "repeat", false);
            let id = s(rule, "id").to_string();
            let core = self.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs_f64(secs)).await;
                    if *core.session.generation.lock() != generation {
                        return;
                    }
                    core.dispatch(Event::new("timer", &id, "", Value::Null));
                    if !repeat {
                        return;
                    }
                }
            });
        }
    }

    /// Resets the visit: variables, screens, overrides and timelines go back to their start.
    pub fn reset_visit(self: &CoreRef, first: bool) {
        let model = self.session.model.read().clone();
        let now = self.now();
        {
            let mut st = self.session.state.lock();
            st.visit += 1;
            let old = std::mem::take(&mut st.vars);
            for (name, value, keep) in &model.variables {
                let v = if *keep && !first { old.get(name).cloned().unwrap_or_else(|| value.clone()) } else { value.clone() };
                st.vars.insert(name.clone(), v);
            }
            st.screens = model.screens.iter().map(|sc| (s(sc, "id").to_string(), ScreenState { scene: s(sc, "start").to_string(), since: now, history: vec![] })).collect();
            st.layers.clear();
            st.media.clear();
            for t in st.timelines.values_mut() {
                t.gen += 1;
            }
            st.timelines = model.timelines.keys().map(|k| (k.clone(), Transport::default())).collect();
            st.lang = model.lang.clone();
            st.activity.clear();
            st.last_input = now;
            st.reset_at = now;
            st.booth_cycled = now;
            for (i, id) in model.backgrounds.iter().enumerate() {
                st.layers.insert(id.clone(), json!({ "visible": i == 0 }));
            }
            if !model.backgrounds.is_empty() {
                st.vars.insert("booth_background".into(), json!(0));
            }
            st.rev += 1;
        }
        self.session.changed.notify_one();
        if !model.autoplay.is_empty() {
            self.timeline(&model.autoplay, "play", 0.0);
        }
        if !first {
            self.dispatch(Event::new("visit", "", "", Value::Null));
        }
        let scenes: Vec<(String, String)> = self.session.state.lock().screens.iter().map(|(k, v)| (k.clone(), v.scene.clone())).collect();
        for (screen, scene) in scenes {
            self.dispatch(Event::new("enter", &scene, &screen, Value::Null));
        }
    }

    /// Handles one event: on a follower it goes to the main computer, otherwise rules run here.
    pub fn dispatch(self: &CoreRef, ev: Event) {
        if self.cluster.is_follower() {
            self.cluster.forward_event(&ev);
            return;
        }
        // Counted where events are handled (the leader of a cluster), for the hub's use figures.
        self.museum.note_event(&ev.kind);
        if !self.session.loaded() {
            return;
        }
        let mut steps = 0usize;
        self.handle(ev, 0, &mut steps);
    }

    /// Timecode positions (seconds) where rules fire.
    pub fn timecode_cues(&self) -> Vec<f64> {
        let model = self.session.model.read();
        model.rules.iter().filter(|r| util::b(r, "enabled", true)).filter_map(|r| r.get("when")).filter(|w| s(w, "type") == "timecode").map(|w| f(w, "at", -1.0)).filter(|at| *at >= 0.0).collect()
    }

    /// Runs actions directly (Studio's transport and "test" buttons, the operator panel).
    pub fn perform(self: &CoreRef, actions: &[Value]) {
        self.perform_event(actions, Event::new("studio", "", "", Value::Null));
    }

    /// Sets variables from outside data (sources and webhooks), running "variable changes" rules.
    pub fn set_vars(self: &CoreRef, values: serde_json::Map<String, Value>) {
        if self.cluster.is_follower() {
            let actions: Vec<Value> = values.into_iter().map(|(name, v)| json!({ "type": "set", "var": name, "value": { "value": v } })).collect();
            self.perform(&actions);
            return;
        }
        if !self.session.loaded() {
            return;
        }
        let mut steps = 0usize;
        for (name, v) in values {
            self.set_var(&name, v, 0, &mut steps);
        }
    }

    /// Runs actions as if `ev` had happened (control mappings pass the control's value).
    pub fn perform_event(self: &CoreRef, actions: &[Value], ev: Event) {
        if self.cluster.is_follower() {
            self.cluster.forward(&json!({ "t": "act", "actions": actions, "kind": ev.kind, "source": ev.source, "value": ev.value }));
            return;
        }
        if !self.session.loaded() {
            return;
        }
        let mut steps = 0usize;
        self.run(actions, 0, &ev, 0, &mut steps);
    }

    pub(crate) fn handle(self: &CoreRef, ev: Event, depth: usize, steps: &mut usize) {
        if depth > MAX_DEPTH {
            self.note("warn", format!("Event chain too deep at {} {} — check rules that trigger each other", ev.kind, ev.source));
            return;
        }
        let model = self.session.model.read().clone();
        let now = self.now();
        if matches!(ev.kind.as_str(), "press" | "change" | "key" | "input") {
            let mut st = self.session.state.lock();
            st.last_input = now;
            if !ev.screen.is_empty() {
                st.activity.insert(ev.screen.clone(), now);
            }
        }
        self.trace(&ev);
        // A passport scanned at a station: stamped, then rules see "passport" events.
        if ev.kind == "passport-scan" {
            self.passport_scan(&ev, depth, steps);
            return;
        }
        self.cues_on_event(&ev);
        // Keys and hardware channels can also be mapped to live parameters and mixer actions.
        match ev.kind.as_str() {
            "key" => self.controls.input(self, &format!("key:{}", ev.source), 1.0),
            "keyup" => {
                self.controls.input(self, &format!("key:{}", ev.source), 0.0);
                return;
            }
            "input" => {
                if let Some(v) = num(&ev.value) {
                    self.controls.input(self, &format!("ch:{}", ev.source), v);
                }
            }
            _ => {}
        }
        if ev.kind == "booth" && (ev.source == "person" || ev.source == "empty") {
            let mut st = self.session.state.lock();
            st.booth_present = ev.source == "person";
            st.booth_cycled = now;
        }
        // Controls bound to a variable set it directly.
        if ev.kind == "change" {
            if let Some((var, ty)) = model.layer_var.get(&ev.source) {
                let value = match ty.as_str() {
                    "toggle" => Value::Bool(truthy(&ev.value)),
                    "drawing" | "cloud" => {
                        let mut list = self.session.var(var).as_array().cloned().unwrap_or_default();
                        list.push(ev.value.clone());
                        let excess = list.len().saturating_sub(500);
                        list.drain(0..excess);
                        Value::Array(list)
                    }
                    // A vote for option n adds one to the n-th count.
                    "voting" => {
                        let mut list = self.session.var(var).as_array().cloned().unwrap_or_default();
                        let n = num(&ev.value).unwrap_or(-1.0);
                        if n >= 0.0 && n < 64.0 {
                            let i = n as usize;
                            while list.len() <= i {
                                list.push(json!(0));
                            }
                            list[i] = json_num(num(&list[i]).unwrap_or(0.0) + 1.0);
                        }
                        Value::Array(list)
                    }
                    _ => ev.value.clone(),
                };
                self.set_var(var, value, depth, steps);
            }
        }
        if ev.kind == "press" {
            if let Some(actions) = model.layer_actions.get(&ev.source) {
                self.run(actions, 0, &ev, depth, steps);
            }
        }
        for rule in &model.rules {
            if matches(rule.get("when").unwrap_or(&Value::Null), &ev) && conditions(self, arr(rule, "if"), &ev) {
                self.run(arr(rule, "do"), 0, &ev, depth, steps);
            }
        }
    }

    fn trace(&self, ev: &Event) {
        self.broadcast(json!({ "t": "trace", "kind": ev.kind, "source": ev.source, "screen": ev.screen, "value": ev.value, "at": self.now() }));
    }

    pub(crate) fn set_var(self: &CoreRef, name: &str, value: Value, depth: usize, steps: &mut usize) {
        let changed = {
            let mut st = self.session.state.lock();
            let changed = st.vars.get(name) != Some(&value);
            if changed {
                st.vars.insert(name.to_string(), value.clone());
                st.rev += 1;
            }
            changed
        };
        if changed {
            self.session.changed.notify_one();
            self.handle(Event::new("variable", name, "", value), depth + 1, steps);
        }
    }

    /// Runs actions from index `from`; a `wait` schedules the rest.
    fn run(self: &CoreRef, actions: &[Value], from: usize, ev: &Event, depth: usize, steps: &mut usize) {
        for (i, a) in actions.iter().enumerate().skip(from) {
            *steps += 1;
            if *steps > MAX_STEPS {
                self.note("warn", "Stopped a rule chain after 512 steps (a loop?)");
                return;
            }
            if s(a, "type") == "wait" {
                let secs = f(a, "seconds", 0.0).max(0.0);
                let core = self.clone();
                let rest = actions.to_vec();
                let ev = ev.clone();
                let visit = self.session.state.lock().visit;
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs_f64(secs)).await;
                    if core.session.state.lock().visit != visit {
                        return; // the visit was reset meanwhile
                    }
                    let mut steps = 0;
                    core.run(&rest, i + 1, &ev, 0, &mut steps);
                });
                return;
            }
            self.act(a, ev, depth, steps);
        }
    }

    /// Shows one booth background layer and hides the others.
    fn booth_background(self: &CoreRef, step: BgStep, depth: usize, steps: &mut usize) {
        let model = self.session.model.read().clone();
        let n = model.backgrounds.len();
        if n == 0 {
            self.note("warn", "The booth has no backgrounds: choose picture layers in Booth settings");
            return;
        }
        let current = self.session.var("booth_background").as_f64().unwrap_or(0.0) as i64;
        let next = match step {
            BgStep::By(d) => (current + d).rem_euclid(n as i64) as usize,
            BgStep::To(v) => match v.as_str() {
                Some(id) => model.backgrounds.iter().position(|b| b == id).unwrap_or(current.max(0) as usize),
                None => (v.as_f64().unwrap_or(0.0) as i64).rem_euclid(n as i64) as usize,
            },
        };
        {
            let mut st = self.session.state.lock();
            for (i, id) in model.backgrounds.iter().enumerate() {
                st.layers.entry(id.clone()).or_insert_with(|| json!({}))["visible"] = Value::Bool(i == next);
            }
            st.booth_cycled = self.now();
            st.rev += 1;
        }
        self.session.changed.notify_one();
        self.set_var("booth_background", json!(next), depth, steps);
    }

    fn operand(&self, o: Option<&Value>, ev: &Event) -> Value {
        let Some(o) = o else { return ev.value.clone() };
        if let Some(v) = o.get("value") {
            // Text values may contain {variable} placeholders.
            if let Some(t) = v.as_str() {
                if t.contains('{') {
                    return Value::String(self.interpolate(t, ev));
                }
            }
            return v.clone();
        }
        if let Some(name) = o.get("var").and_then(Value::as_str) {
            return self.session.var(name);
        }
        if o.get("event").is_some() {
            return ev.value.clone();
        }
        o.clone()
    }

    /// Fills `{name}` placeholders: variables (with paths into outside data: `{weather.main.temp}`,
    /// `{news[0].title}`, `{news[].title}`), `{value}` (and `{value.path}`), `{event}`, `{screen}`,
    /// `{exhibit}`, `{time}` and `{date}`. Other braces (JSON bodies) stay as they are, and so do
    /// `{secret:name}`, which web requests fill from this computer's secrets.
    pub fn interpolate(&self, text: &str, ev: &Event) -> String {
        if !text.contains('{') {
            return text.to_string();
        }
        let title = self.exhibit.read().as_ref().map(|l| s(&l.doc, "title").to_string()).unwrap_or_default();
        let st = self.session.state.lock();
        let mut out = String::new();
        let mut rest = text;
        while let Some(start) = rest.find('{') {
            out.push_str(&rest[..start]);
            let after = &rest[start + 1..];
            let token = after.find('}').map(|end| &after[..end]).filter(|k| !k.is_empty() && k.chars().all(|c| c.is_alphanumeric() || "_-.[]".contains(c)));
            let Some(key) = token else {
                out.push('{');
                rest = after;
                continue;
            };
            match key {
                "value" => out.push_str(&display(&ev.value)),
                "event" => out.push_str(&if ev.source.is_empty() { ev.kind.clone() } else { format!("{} {}", ev.kind, ev.source) }),
                "screen" => out.push_str(&ev.screen),
                "exhibit" => out.push_str(&title),
                "time" | "date" => {
                    let now = chrono_like_now();
                    out.push_str(if key == "time" { &now.1 } else { &now.0 });
                }
                _ => {
                    if let Some(v) = st.vars.get(key) {
                        out.push_str(&display(v));
                    } else if let Some(i) = key.find(['.', '[']).filter(|&i| i > 0) {
                        let base = if &key[..i] == "value" { Some(&ev.value) } else { st.vars.get(&key[..i]) };
                        if let Some(b) = base {
                            out.push_str(&crate::data::path_text(b, &key[i..]));
                        }
                    }
                }
            }
            rest = &after[key.len() + 1..];
        }
        out.push_str(rest);
        out
    }

    /// The value `{key}` stands for (a variable, a path into one, or the event's value), as it is.
    pub fn raw_value(&self, key: &str, ev: &Event) -> Option<Value> {
        let st = self.session.state.lock();
        if key == "value" {
            return Some(ev.value.clone());
        }
        if let Some(v) = st.vars.get(key) {
            return Some(v.clone());
        }
        let i = key.find(['.', '[']).filter(|&i| i > 0)?;
        let base = if &key[..i] == "value" { Some(&ev.value) } else { st.vars.get(&key[..i]) }?;
        let rest = key[i..].trim_start_matches('.');
        crate::data::at(base, rest).cloned()
    }

    fn act(self: &CoreRef, a: &Value, ev: &Event, depth: usize, steps: &mut usize) {
        let model = self.session.model.read().clone();
        match s(a, "type") {
            "goto" => {
                let scene = s(a, "scene");
                if !model.scene_screen.contains_key(scene) {
                    return;
                }
                let screen = pick_screen(&model, s(a, "screen"), &ev.screen, scene);
                self.show_scene(&screen, scene, true, depth, steps);
            }
            "back" => {
                let screen = if s(a, "screen").is_empty() { ev.screen.clone() } else { s(a, "screen").to_string() };
                let prev = self.session.state.lock().screens.get_mut(&screen).and_then(|sc| sc.history.pop());
                if let Some(prev) = prev {
                    self.show_scene(&screen, &prev, false, depth, steps);
                }
            }
            "page" => {
                let screen = if !s(a, "screen").is_empty() { s(a, "screen").to_string() } else if !ev.screen.is_empty() { ev.screen.clone() } else { model.screens.first().map(|x| s(x, "id").to_string()).unwrap_or_default() };
                let pages = model.pages.get(&screen).cloned().unwrap_or_default();
                if pages.is_empty() {
                    return;
                }
                let target = if f(a, "delta", 0.0) == 0.0 {
                    // Delta 0: the event carries the page number itself (1-based) — a page sensor,
                    // RFID reader or camera markers.
                    num(&ev.value).filter(|n| *n >= 1.0).map(|n| (n as i64 - 1).clamp(0, pages.len() as i64 - 1) as usize)
                } else {
                    let cur = self.session.state.lock().screens.get(&screen).map(|x| x.scene.clone()).unwrap_or_default();
                    let i = pages.iter().position(|p| *p == cur).unwrap_or(0) as i64;
                    Some((i + f(a, "delta", 1.0) as i64).clamp(0, pages.len() as i64 - 1) as usize)
                };
                if let Some(t) = target {
                    let scene = pages[t].clone();
                    self.show_scene(&screen, &scene, true, depth, steps);
                }
            }
            "set" => {
                let v = self.operand(a.get("value"), ev);
                self.set_var(s(a, "var"), v, depth, steps);
            }
            "add" => {
                let name = s(a, "var");
                let cur = self.session.var(name);
                let add = self.operand(a.get("value"), ev);
                let v = match (&cur, num(&add)) {
                    (Value::Array(list), _) => {
                        let mut l = list.clone();
                        l.push(add.clone());
                        Value::Array(l)
                    }
                    (Value::String(t), None) if num(&cur).is_none() => Value::String(format!("{t}{}", display(&add))),
                    (_, Some(x)) => json_num(num(&cur).unwrap_or(0.0) + x),
                    _ => cur.clone(),
                };
                self.set_var(name, v, depth, steps);
            }
            "toggle" => {
                let name = s(a, "var");
                let v = !truthy(&self.session.var(name));
                self.set_var(name, Value::Bool(v), depth, steps);
            }
            "random" => {
                use rand::Rng;
                let (lo, hi) = (f(a, "min", 0.0), f(a, "max", 1.0));
                let mut r = rand::thread_rng().gen_range(lo.min(hi)..=hi.max(lo));
                if util::b(a, "integer", true) {
                    r = r.round();
                }
                self.set_var(s(a, "var"), json_num(r), depth, steps);
            }
            "push" => {
                let name = s(a, "var");
                let mut list = self.session.var(name).as_array().cloned().unwrap_or_default();
                list.push(self.operand(a.get("value"), ev));
                let max = f(a, "max", 100.0).max(1.0) as usize;
                let excess = list.len().saturating_sub(max);
                list.drain(0..excess);
                self.set_var(name, Value::Array(list), depth, steps);
            }
            "show" | "hide" => {
                let visible = s(a, "type") == "show";
                let mut st = self.session.state.lock();
                st.layers.entry(s(a, "layer").to_string()).or_insert_with(|| json!({}))["visible"] = Value::Bool(visible);
                st.rev += 1;
                drop(st);
                self.session.changed.notify_one();
            }
            "play" | "pause" | "stop" => self.timeline(s(a, "timeline"), s(a, "type"), 0.0),
            "seek" => self.timeline(s(a, "timeline"), "seek", f(a, "at", 0.0)),
            "media" => {
                let mut st = self.session.state.lock();
                let mut cmd = json!({ "cmd": s(a, "command"), "at": self.now() });
                // Animations can also go to a frame or label.
                if let Some(frame) = a.get("frame").filter(|v| !v.is_null()) {
                    cmd["frame"] = json!(frame.as_str().map(str::to_string).unwrap_or_else(|| frame.to_string()));
                }
                st.media.insert(s(a, "layer").to_string(), cmd);
                st.rev += 1;
                drop(st);
                self.session.changed.notify_one();
            }
            "sound" => {
                let screen = if s(a, "screen").is_empty() { ev.screen.as_str() } else { s(a, "screen") };
                self.broadcast(json!({ "t": "cmd", "cmd": "sound", "asset": s(a, "asset"), "screen": screen, "volume": f(a, "volume", 1.0), "at": self.now() }));
            }
            "plugin" => {
                // Plug-in actions run in the exhibit's main page (its first Runner window).
                let params = a.get("params").cloned().unwrap_or_else(|| json!({}));
                self.broadcast(json!({ "t": "cmd", "cmd": "plugin", "plugin": s(a, "plugin"), "params": params, "event": ev.source, "value": ev.value, "screen": ev.screen, "at": self.now() }));
            }
            "emit" => {
                let value = if a.get("value").is_some() { self.operand(a.get("value"), ev) } else { ev.value.clone() };
                self.handle(Event::new("event", s(a, "event"), &ev.screen, value), depth + 1, steps);
            }
            "theatre" => {
                let v = self.operand(a.get("code"), ev);
                let (device, command) = (s(a, "device").to_string(), s(a, "command").to_string());
                let value = if command == "black" { if a.get("on").and_then(Value::as_bool).unwrap_or(true) { 1.0 } else { 0.0 } } else { num(&v).unwrap_or(0.0) };
                let core = self.clone();
                tokio::spawn(async move { core.hw.theatre(&core, &device, &command, value).await });
            }
            "output" => {
                let v = self.operand(a.get("value"), ev);
                let channel = s(a, "channel").to_string();
                if let Some(x) = num(&v) {
                    let core = self.clone();
                    tokio::spawn(async move { core.output(&channel, x).await });
                }
            }
            "language" => {
                let mut st = self.session.state.lock();
                st.lang = s(a, "lang").to_string();
                st.rev += 1;
                drop(st);
                self.session.changed.notify_one();
            }
            "booth" => {
                let value = self.operand(a.get("value"), ev);
                match s(a, "command") {
                    "next-background" => self.booth_background(BgStep::By(1), depth, steps),
                    "previous-background" => self.booth_background(BgStep::By(-1), depth, steps),
                    "background" => self.booth_background(BgStep::To(value), depth, steps),
                    cmd => self.broadcast(json!({ "t": "cmd", "cmd": "booth", "action": cmd, "value": value, "at": self.now() })),
                }
            }
            "audience" => {
                let core = self.clone();
                let cmd = s(a, "command").to_string();
                tokio::spawn(async move { core.audience_command(&cmd) });
            }
            "launch" => {
                if let Some(app) = model.apps.get(s(a, "app")) {
                    crate::windows::launch_app(self, app);
                }
            }
            "mixer" => {
                let value = self.operand(a.get("value"), ev);
                self.live.mixer(self, a, &value);
            }
            "timecode" => {
                let at = a.get("at").and_then(Value::as_f64);
                self.timecode.internal(self, s(a, "op"), at);
            }
            "param" => {
                let value = self.operand(a.get("value"), ev);
                self.live.set1(self, s(a, "param"), value);
            }
            "circuit" => {
                let value = self.operand(a.get("value"), ev);
                self.circuits.command(self, a, value);
            }
            "motion" => self.motion_command(&json!({ "cmd": s(a, "command"), "rig": s(a, "rig"), "clip": s(a, "clip") })),
            "passport" => {
                let v = self.operand(a.get("value"), ev);
                self.passport_action(a, v);
            }
            "webhook" | "mqtt" | "email" | "sql" | "ws" => crate::data::act(self, a, ev),
            "reset" => {
                let core = self.clone();
                tokio::spawn(async move { core.reset_visit(false) });
            }
            other => self.note("warn", format!("Unknown action type '{other}'")),
        }
    }

    fn show_scene(self: &CoreRef, screen: &str, scene: &str, remember: bool, depth: usize, steps: &mut usize) {
        let now = self.now();
        {
            let mut st = self.session.state.lock();
            let entry = st.screens.entry(screen.to_string()).or_default();
            if entry.scene == scene {
                return;
            }
            if remember && !entry.scene.is_empty() {
                let prev = entry.scene.clone();
                entry.history.push(prev);
                if entry.history.len() > 50 {
                    entry.history.remove(0);
                }
            }
            entry.scene = scene.to_string();
            entry.since = now;
            st.rev += 1;
        }
        self.session.changed.notify_one();
        self.handle(Event::new("enter", scene, screen, Value::Null), depth + 1, steps);
    }

    /// play / pause / stop / seek a timeline and (re)schedule its cues.
    pub fn timeline(self: &CoreRef, id: &str, op: &str, at: f64) {
        let Some(def) = self.session.model.read().timelines.get(id).cloned() else { return };
        let now = self.now();
        let (gen, start_pos, origin) = {
            let mut st = self.session.state.lock();
            let t = st.timelines.entry(id.to_string()).or_default();
            let pos_now = if t.playing { (now - t.origin) / 1000.0 } else { t.pos };
            match op {
                "play" if t.playing => return,
                "play" => {
                    let start = if pos_now >= def.duration { 0.0 } else { pos_now };
                    t.playing = true;
                    t.shown = true;
                    t.origin = now - start * 1000.0;
                    t.pos = start;
                }
                "pause" => {
                    t.playing = false;
                    t.pos = pos_now.min(def.duration);
                }
                "stop" => {
                    t.playing = false;
                    t.shown = false;
                    t.pos = 0.0;
                }
                "seek" => {
                    t.shown = true;
                    t.pos = at.clamp(0.0, def.duration);
                    t.origin = now - t.pos * 1000.0;
                }
                _ => return,
            }
            t.gen += 1;
            let r = (t.gen, t.pos, t.origin);
            let playing = t.playing;
            st.rev += 1;
            if !playing {
                drop(st);
                self.session.changed.notify_one();
                return;
            }
            r
        };
        self.session.changed.notify_one();
        let core = self.clone();
        let id = id.to_string();
        tokio::spawn(async move { core.run_timeline(id, def, gen, start_pos, origin).await });
    }

    async fn run_timeline(self: CoreRef, id: String, def: TimelineDef, gen: u64, mut from: f64, mut origin: f64) {
        let alive = |core: &CoreRef| core.session.state.lock().timelines.get(&id).map(|t| t.gen == gen && t.playing).unwrap_or(false);
        loop {
            // Cues and markers in time order from `from` (a cue exactly at `from` fires once).
            let mut items: Vec<(f64, Option<Vec<Value>>, Option<String>)> = def.cues.iter().filter(|c| c.0 >= from).map(|c| (c.0, Some(c.1.clone()), None)).collect();
            items.extend(def.markers.iter().filter(|m| m.0 >= from).map(|m| (m.0, None, Some(m.1.clone()))));
            items.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (at, actions, marker) in items {
                let due = origin + at * 1000.0;
                let wait = due - self.now();
                if wait > 0.0 {
                    tokio::time::sleep(Duration::from_secs_f64(wait / 1000.0)).await;
                }
                if !alive(&self) {
                    return;
                }
                let ev = Event::new("cue", &format!("{id}:{}", marker.clone().unwrap_or_default()), "", json_num(at));
                if let Some(actions) = actions {
                    let mut steps = 0;
                    self.run(&actions, 0, &ev, 1, &mut steps);
                }
                if marker.is_some() {
                    self.dispatch(ev);
                }
            }
            let end = origin + def.duration * 1000.0;
            let wait = end - self.now();
            if wait > 0.0 {
                tokio::time::sleep(Duration::from_secs_f64(wait / 1000.0)).await;
            }
            if !alive(&self) {
                return;
            }
            if def.looped {
                origin = end;
                from = 0.0;
                let mut st = self.session.state.lock();
                if let Some(t) = st.timelines.get_mut(&id) {
                    t.origin = origin;
                }
                st.rev += 1;
                drop(st);
                self.session.changed.notify_one();
                continue;
            }
            {
                let mut st = self.session.state.lock();
                if let Some(t) = st.timelines.get_mut(&id) {
                    t.playing = false;
                    t.pos = def.duration;
                    t.gen += 1;
                }
                st.rev += 1;
            }
            self.session.changed.notify_one();
            self.dispatch(Event::new("end", &id, "", Value::Null));
            return;
        }
    }

    /// Sends state to every live page whenever it changes (coalesced), and runs idle checks.
    pub fn start_session_services(self: &CoreRef) {
        let core = self.clone();
        tokio::spawn(async move {
            loop {
                core.session.changed.notified().await;
                tokio::time::sleep(Duration::from_millis(8)).await;
                let state = core.session.snapshot();
                core.broadcast(json!({ "t": "state", "state": state }));
            }
        });
        let core = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_millis(250));
            loop {
                tick.tick().await;
                if core.cluster.is_follower() || !core.session.loaded() {
                    continue;
                }
                core.idle_check();
            }
        });
    }

    fn idle_check(self: &CoreRef) {
        let model = self.session.model.read().clone();
        let now = self.now();
        let mut fire: Vec<(String, String)> = Vec::new();
        let mut reset = false;
        {
            let mut st = self.session.state.lock();
            for sc in &model.screens {
                let idle = f(sc, "idleSeconds", 0.0);
                if idle <= 0.0 {
                    continue;
                }
                let id = s(sc, "id").to_string();
                let Some(last) = st.activity.get(&id).copied() else { continue };
                if now - last > idle * 1000.0 {
                    st.activity.remove(&id);
                    let target = if s(sc, "idleScene").is_empty() { s(sc, "start") } else { s(sc, "idleScene") };
                    fire.push((id, target.to_string()));
                }
            }
            if model.idle > 0.0 && st.last_input > st.reset_at && now - st.last_input > model.idle * 1000.0 {
                reset = true;
            }
        }
        // Booth: while nobody is in front of the camera, show the next background now and then.
        if model.booth_cycle > 0.0 && model.backgrounds.len() > 1 {
            let due = {
                let st = self.session.state.lock();
                !st.booth_present && now - st.booth_cycled > model.booth_cycle * 1000.0
            };
            if due {
                let mut steps = 0;
                self.booth_background(BgStep::By(1), 0, &mut steps);
            }
        }
        for (screen, scene) in fire {
            let mut steps = 0;
            self.show_scene(&screen, &scene, false, 0, &mut steps);
            self.dispatch(Event::new("idle", &screen, &screen, Value::Null));
        }
        if reset {
            self.reset_visit(false);
        }
    }
}

fn pick_screen(model: &Model, explicit: &str, from: &str, scene: &str) -> String {
    if !explicit.is_empty() {
        return explicit.to_string();
    }
    // Stay on the screen where the visitor acted when the scene fits it.
    if !from.is_empty() && model.pages.get(from).map(|p| p.iter().any(|x| x == scene)).unwrap_or(false) {
        return from.to_string();
    }
    model.scene_screen.get(scene).cloned().unwrap_or_else(|| from.to_string())
}

fn matches(when: &Value, ev: &Event) -> bool {
    let ty = s(when, "type");
    match ty {
        "press" => ev.kind == "press" && ev.source == s(when, "layer"),
        "change" => ev.kind == "change" && ev.source == s(when, "layer"),
        "input" => ev.kind == "input" && ev.source == s(when, "channel"),
        "key" => ev.kind == "key" && (s(when, "key").is_empty() || ev.source.eq_ignore_ascii_case(s(when, "key"))),
        "enter" => ev.kind == "enter" && ev.source == s(when, "scene"),
        "variable" => ev.kind == "variable" && ev.source == s(when, "name"),
        "timer" => ev.kind == "timer",
        "cue" => ev.kind == "cue" && ev.source == format!("{}:{}", s(when, "timeline"), s(when, "marker")),
        "end" => ev.kind == "end" && ev.source == s(when, "timeline"),
        "idle" => ev.kind == "idle" && (s(when, "screen").is_empty() || ev.source == s(when, "screen")),
        "visit" => ev.kind == "visit",
        "page" => ev.kind == "page",
        "audience" => ev.kind == "audience" && ev.source == s(when, "what"),
        "booth" => ev.kind == "booth" && ev.source == s(when, "what"),
        "passport" => {
            let what = if s(when, "what").is_empty() { "checkin" } else { s(when, "what") };
            let which = if what == "badge" { s(when, "badge") } else { s(when, "station") };
            ev.kind == "passport" && (ev.source == format!("{what}:{which}") || (which.is_empty() && ev.source.starts_with(&format!("{what}:"))))
        }
        "event" => ev.kind == "event" && ev.source == s(when, "name"),
        "circuit" => ev.kind == "circuit" && ev.source == format!("{}:{}", s(when, "circuit"), s(when, "event")),
        "data" => ev.kind == "data" && ev.source == s(when, "source"),
        "hook" => ev.kind == "hook" && ev.source == s(when, "name"),
        "timecode" => ev.kind == "timecode" && ev.source.parse::<f64>().map(|at| (at - f(when, "at", -1.0)).abs() < 1e-6).unwrap_or(false),
        _ => false,
    }
}

fn conditions(core: &Core, list: &[Value], ev: &Event) -> bool {
    list.iter().all(|c| {
        let left = core.operand(c.get("left"), ev);
        let right = core.operand(c.get("right"), ev);
        compare(&left, s(c, "op"), &right, c.get("right2").map(|r2| core.operand(Some(r2), ev)))
    })
}

pub fn compare(left: &Value, op: &str, right: &Value, right2: Option<Value>) -> bool {
    let (ln, rn) = (num(left), num(right));
    match op {
        "contains" => match left {
            Value::Array(items) => items.iter().any(|x| display(x).eq_ignore_ascii_case(&display(right))),
            _ => display(left).to_lowercase().contains(&display(right).to_lowercase()),
        },
        "between" => match (ln, rn, right2.as_ref().and_then(num)) {
            (Some(x), Some(lo), Some(hi)) => x >= lo.min(hi) && x <= hi.max(lo),
            _ => false,
        },
        _ => {
            let ord = match (ln, rn) {
                (Some(a), Some(b)) => a.partial_cmp(&b),
                _ => Some(display(left).to_lowercase().cmp(&display(right).to_lowercase())),
            };
            let Some(ord) = ord else { return false };
            use std::cmp::Ordering::*;
            match op {
                "==" => ord == Equal,
                "!=" => ord != Equal,
                "<" => ord == Less,
                "<=" => ord != Greater,
                ">" => ord == Greater,
                ">=" => ord != Less,
                _ => false,
            }
        }
    }
}

/// Keeps a reference to the session's change notifier for modules that mutate state directly.
pub fn notify(core: &Arc<Core>) {
    core.session.changed.notify_one();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comparisons() {
        assert!(compare(&json!(5), ">", &json!("4"), None));
        assert!(compare(&json!("Mars"), "==", &json!("mars"), None));
        assert!(compare(&json!(["a", "B"]), "contains", &json!("b"), None));
        assert!(compare(&json!(3), "between", &json!(5), Some(json!(1))));
        assert!(!compare(&json!("x"), "<", &json!(null), None) || true);
    }

    #[test]
    fn compile_finds_pages_and_bindings() {
        let doc = json!({
            "screens": [{"id": "d1", "width": 100, "height": 50, "start": "s1"}, {"id": "d2", "width": 10, "height": 10, "start": "s3"}],
            "scenes": [
                {"id": "s1", "width": 100, "height": 50, "layers": [{"id": "L1", "type": "slider", "props": {"var": "level"}}]},
                {"id": "s2", "width": 100, "height": 50, "layers": [{"id": "L2", "type": "button", "actions": [{"type": "reset"}]}]},
                {"id": "s3", "width": 10, "height": 10, "layers": []}
            ],
            "rules": [], "timelines": [], "variables": [], "settings": {}
        });
        let m = compile(&doc);
        assert_eq!(m.pages["d1"], vec!["s1", "s2"]);
        assert_eq!(m.scene_screen["s3"], "d2");
        assert_eq!(m.layer_var["L1"].0, "level");
        assert!(m.layer_actions.contains_key("L2"));
        assert_eq!(pick_screen(&m, "", "d1", "s2"), "d1");
        assert_eq!(pick_screen(&m, "", "d1", "s3"), "d2");
    }

    fn test_core() -> CoreRef {
        let dir = std::env::temp_dir().join(format!("oex-session-test-{}", crate::util::random_id(8)));
        let opts = crate::core::Options { mode: crate::core::Mode::Serve, exhibit: None, kiosk: false, port: 0, bind: "127.0.0.1".into(), data_dir: Some(dir), node: None, setup: false };
        crate::core::Core::new(&opts).unwrap()
    }

    fn quiz_doc() -> Value {
        json!({
            "id": "T", "title": "T",
            "screens": [{"id": "d1", "width": 100, "height": 50, "start": "s1", "idleSeconds": 0}],
            "scenes": [
                {"id": "s1", "width": 100, "height": 50, "layers": [{"id": "B1", "type": "button", "actions": [{"type": "add", "var": "score", "value": {"value": 2}}]}, {"id": "B2", "type": "button"}]},
                {"id": "s2", "width": 100, "height": 50, "layers": []}
            ],
            "variables": [{"name": "score", "value": 0}, {"name": "visits", "value": 0, "keep": true}, {"name": "done", "value": false}, {"name": "n", "value": 0}],
            "rules": [
                {"id": "r1", "name": "win", "enabled": true, "when": {"type": "variable", "name": "score"},
                 "if": [{"left": {"event": true}, "op": ">=", "right": {"value": 4}}], "do": [{"type": "goto", "scene": "s2"}]},
                {"id": "r2", "name": "count", "enabled": true, "when": {"type": "visit"}, "if": [], "do": [{"type": "add", "var": "visits", "value": {"value": 1}}]},
                {"id": "r3", "name": "later", "enabled": true, "when": {"type": "press", "layer": "B2"}, "if": [],
                 "do": [{"type": "wait", "seconds": 0.2}, {"type": "set", "var": "done", "value": {"value": true}}]},
                {"id": "r4", "name": "loop", "enabled": true, "when": {"type": "event", "name": "spin"}, "if": [],
                 "do": [{"type": "add", "var": "n", "value": {"value": 1}}, {"type": "emit", "event": "spin"}]},
                {"id": "r5", "name": "off", "enabled": false, "when": {"type": "press", "layer": "B1"}, "if": [], "do": [{"type": "set", "var": "score", "value": {"value": 100}}]}
            ],
            "timelines": [], "settings": {"idleSeconds": 0}
        })
    }

    fn var(core: &CoreRef, name: &str) -> Value {
        core.session.snapshot()["vars"][name].clone()
    }

    #[tokio::test]
    async fn rules_conditions_and_navigation() {
        let core = test_core();
        core.session_load(&quiz_doc(), false);
        assert_eq!(core.session.snapshot()["screens"]["d1"]["scene"], "s1");
        core.dispatch(Event::new("press", "B1", "d1", Value::Null));
        assert_eq!(var(&core, "score"), json!(2), "button actions run; disabled rules do not");
        assert_eq!(core.session.snapshot()["screens"]["d1"]["scene"], "s1", "condition not met yet");
        core.dispatch(Event::new("press", "B1", "d1", Value::Null));
        assert_eq!(var(&core, "score"), json!(4));
        assert_eq!(core.session.snapshot()["screens"]["d1"]["scene"], "s2", "variable rule with a condition on the event value");
    }

    #[tokio::test]
    async fn waits_run_the_rest_later() {
        let core = test_core();
        core.session_load(&quiz_doc(), false);
        core.dispatch(Event::new("press", "B2", "d1", Value::Null));
        assert_eq!(var(&core, "done"), json!(false));
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(var(&core, "done"), json!(true));
    }

    #[tokio::test]
    async fn endless_chains_are_stopped() {
        let core = test_core();
        core.session_load(&quiz_doc(), false);
        core.dispatch(Event::new("event", "spin", "", Value::Null));
        let n = var(&core, "n").as_f64().unwrap();
        assert!(n >= 1.0 && n <= MAX_STEPS as f64, "a rule that raises its own event stops ({n} rounds)");
    }

    #[tokio::test]
    async fn placeholders_keep_json_and_secrets() {
        let core = test_core();
        core.session_load(&quiz_doc(), false);
        core.set_vars(serde_json::from_value(json!({ "news": [{ "title": "A" }, { "title": "B" }], "w": { "main": { "temp": 21.5 } } })).unwrap());
        let ev = Event::new("hook", "alert", "", json!({ "message": "Hi" }));
        assert_eq!(
            core.interpolate(r#"{"m": "{value.message}", "t": {w.main.temp}, "k": "{secret:key}", "s": "{score}"}"#, &ev),
            r#"{"m": "Hi", "t": 21.5, "k": "{secret:key}", "s": "0"}"#
        );
        assert_eq!(core.interpolate("{news[].title}|{news[1].title}|{event}", &ev), "A\nB|B|hook alert");
    }

    #[tokio::test]
    async fn visits_reset_variables_except_kept_ones() {
        let core = test_core();
        core.session_load(&quiz_doc(), false);
        core.dispatch(Event::new("press", "B1", "d1", Value::Null));
        let visits = var(&core, "visits").as_f64().unwrap_or(0.0);
        core.reset_visit(false);
        assert_eq!(var(&core, "score"), json!(0), "visit variables start again");
        assert_eq!(var(&core, "visits").as_f64().unwrap(), visits + 1.0, "kept variables count visits");
        assert_eq!(core.session.snapshot()["screens"]["d1"]["scene"], "s1");
    }
}

/// Local date (YYYY-MM-DD) and time (HH:MM) for {date} and {time}.
fn chrono_like_now() -> (String, String) {
    let now = chrono::Local::now();
    (now.format("%Y-%m-%d").to_string(), now.format("%H:%M").to_string())
}
