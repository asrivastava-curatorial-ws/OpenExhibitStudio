//! Tempo from outside the exhibit, and to it: MIDI clock in (24 pulses a beat, start, stop, song
//! position), MIDI clock out, Ableton Link (Link's own C extension, compiled from native/link) and
//! beats found in sound (the primary page listens and sends them as the mixer op `bpm-sync`).
//!
//! A composition chooses where its tempo comes from with `sync.source` (`internal`, `midi`,
//! `link`, `audio`). The leader computer follows that source and moves the composition's tempo
//! and beat grid (`<comp>.bpm` = `{bpm, at}`, `at` being the show-clock time of a bar's first
//! beat), so every page and follower computer stays on the same beat. `sync.clockOut` names a MIDI
//! output port that gets the composition's tempo as MIDI clock.

use crate::core::CoreRef;
use crate::util::{f, s};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::time::Duration;

#[derive(Default)]
pub struct Tempo {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    clock: MidiClock,
    /// When MIDI clock was last applied (tick count), so each beat is applied once.
    applied_tick: u64,
    link: LinkStatus,
    out: OutStatus,
}

#[derive(Default, Clone)]
struct LinkStatus {
    enabled: bool,
    peers: u64,
    bpm: f64,
    playing: bool,
}

#[derive(Default, Clone)]
struct OutStatus {
    port: String,
    error: String,
}

// ---------------------------------------------------------------- MIDI clock in

/// MIDI clock as it arrives: pulse times (show clock, ms) counted from the last Start.
#[derive(Default)]
pub struct MidiClock {
    pub port: String,
    ticks: VecDeque<(u64, f64)>,
    /// The count of the next pulse (a Start makes the next pulse the first beat of a bar).
    next: u64,
    pub running: bool,
    pub last: f64,
}

impl MidiClock {
    /// One MIDI message from `port` at show-clock time `now`; true when it was clock.
    pub fn feed(&mut self, port: &str, msg: &[u8], now: f64) -> bool {
        match msg {
            [0xF8, ..] => {
                if now - self.last > 1500.0 {
                    // After a pause the old pulses say nothing about the new tempo.
                    self.ticks.clear();
                }
                if self.port != port {
                    self.port = port.to_string();
                    self.ticks.clear();
                }
                self.ticks.push_back((self.next, now));
                while self.ticks.len() > 97 {
                    self.ticks.pop_front();
                }
                self.next += 1;
                self.last = now;
                self.running = true;
                true
            }
            [0xFA, ..] => {
                self.next = 0;
                self.ticks.clear();
                self.running = true;
                true
            }
            [0xFB, ..] => {
                self.running = true;
                true
            }
            [0xFC, ..] => {
                self.running = false;
                true
            }
            [0xF2, lsb, msb, ..] => {
                // Song position in sixteenth notes (six pulses each).
                self.next = ((*msb as u64) << 7 | *lsb as u64) * 6;
                self.ticks.clear();
                true
            }
            _ => false,
        }
    }

    /// The count of the last pulse.
    pub fn count(&self) -> Option<u64> {
        self.ticks.back().map(|t| t.0)
    }

    /// Tempo and the show-clock time of the current bar's first beat, from a straight-line fit of
    /// the last pulses (at least half a beat of them).
    pub fn estimate(&self, beats_per_bar: f64) -> Option<(f64, f64)> {
        if self.ticks.len() < 12 {
            return None;
        }
        let n = self.ticks.len() as f64;
        let (mut sx, mut sy, mut sxx, mut sxy) = (0.0, 0.0, 0.0, 0.0);
        let x0 = self.ticks[0].0 as f64;
        for (c, t) in &self.ticks {
            let x = *c as f64 - x0;
            sx += x;
            sy += t;
            sxx += x * x;
            sxy += x * t;
        }
        let den = n * sxx - sx * sx;
        if den <= 0.0 {
            return None;
        }
        let per_tick = (n * sxy - sx * sy) / den;
        if !(per_tick > 0.5 && per_tick < 200.0) {
            return None;
        }
        let a = (sy - per_tick * sx) / n;
        let bpm = 60000.0 / (per_tick * 24.0);
        let last = self.ticks.back()?.0;
        let bar = (24.0 * beats_per_bar.max(1.0)).round() as u64;
        let bar_start = last - last % bar;
        let at = a + per_tick * (bar_start as f64 - x0);
        Some((bpm, at))
    }
}

// ---------------------------------------------------------------- Ableton Link

mod link {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AblLink {
        imp: *mut c_void,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AblState {
        imp: *mut c_void,
    }

    extern "C" {
        fn abl_link_create(bpm: f64) -> AblLink;
        fn abl_link_destroy(link: AblLink);
        fn abl_link_enable(link: AblLink, enable: bool);
        fn abl_link_enable_start_stop_sync(link: AblLink, enabled: bool);
        fn abl_link_num_peers(link: AblLink) -> u64;
        fn abl_link_clock_micros(link: AblLink) -> i64;
        fn abl_link_create_session_state() -> AblState;
        fn abl_link_destroy_session_state(state: AblState);
        fn abl_link_capture_app_session_state(link: AblLink, state: AblState);
        fn abl_link_commit_app_session_state(link: AblLink, state: AblState);
        fn abl_link_tempo(state: AblState) -> f64;
        fn abl_link_set_tempo(state: AblState, bpm: f64, at_time: i64);
        fn abl_link_phase_at_time(state: AblState, time: i64, quantum: f64) -> f64;
        fn abl_link_is_playing(state: AblState) -> bool;
    }

    /// One Link participant (Link's own implementation, through its C extension).
    pub struct Session {
        link: AblLink,
        state: AblState,
        enabled: bool,
    }

    // Link's app-thread functions may be called from any one thread at a time; the session is
    // only used by the tempo service thread (and tests).
    unsafe impl Send for Session {}

    impl Session {
        pub fn new(bpm: f64) -> Session {
            unsafe {
                let link = abl_link_create(bpm);
                abl_link_enable_start_stop_sync(link, true);
                Session { link, state: abl_link_create_session_state(), enabled: false }
            }
        }

        pub fn enable(&mut self, on: bool) {
            if on != self.enabled {
                unsafe { abl_link_enable(self.link, on) };
                self.enabled = on;
            }
        }

        pub fn enabled(&self) -> bool {
            self.enabled
        }

        pub fn peers(&self) -> u64 {
            unsafe { abl_link_num_peers(self.link) }
        }

        /// Link's clock in microseconds.
        pub fn now(&self) -> i64 {
            unsafe { abl_link_clock_micros(self.link) }
        }

        /// Tempo, phase within `quantum` beats, and whether the session plays, at Link time `time`.
        pub fn read(&mut self, time: i64, quantum: f64) -> (f64, f64, bool) {
            unsafe {
                abl_link_capture_app_session_state(self.link, self.state);
                (abl_link_tempo(self.state), abl_link_phase_at_time(self.state, time, quantum), abl_link_is_playing(self.state))
            }
        }

        /// Proposes a new tempo to everyone in the session.
        pub fn set_tempo(&mut self, bpm: f64, time: i64) {
            unsafe {
                abl_link_capture_app_session_state(self.link, self.state);
                abl_link_set_tempo(self.state, bpm, time);
                abl_link_commit_app_session_state(self.link, self.state);
            }
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            unsafe {
                abl_link_enable(self.link, false);
                abl_link_destroy_session_state(self.state);
                abl_link_destroy(self.link);
            }
        }
    }
}

pub use link::Session as LinkSession;

// ---------------------------------------------------------------- the service

impl Tempo {
    /// MIDI from a controller port; true when it was clock (and so is not a control input).
    pub fn midi(&self, core: &CoreRef, port: &str, msg: &[u8]) -> bool {
        if !matches!(msg.first(), Some(0xF8 | 0xFA | 0xFB | 0xFC | 0xF2)) {
            return false;
        }
        let now = core.now();
        self.inner.lock().clock.feed(port, msg, now)
    }

    /// What the mixer shows next to the tempo.
    pub fn status(&self, core: &CoreRef) -> Value {
        let i = self.inner.lock();
        let midi_bpm = i.clock.estimate(4.0).map(|x| (x.0 * 100.0).round() / 100.0);
        json!({
            "midi": {
                "port": i.clock.port,
                "running": i.clock.running && core.now() - i.clock.last < 1500.0,
                "bpm": midi_bpm,
            },
            "link": { "enabled": i.link.enabled, "peers": i.link.peers, "bpm": (i.link.bpm * 100.0).round() / 100.0, "playing": i.link.playing },
            "clockOut": { "port": i.out.port, "error": i.out.error },
            "inputs": core.controls.midi_ports(),
            "outputs": midi_outputs(),
        })
    }
}

fn midi_outputs() -> Vec<String> {
    let Ok(out) = midir::MidiOutput::new("OpenExhibit clock") else { return vec![] };
    out.ports().iter().filter_map(|p| out.port_name(p).ok()).filter(|n| !n.to_lowercase().contains("openexhibit")).collect()
}

/// Compositions that follow `source`, with their sync settings and beats per bar.
fn following(core: &CoreRef, source: &str) -> Vec<(String, Value, f64)> {
    core.live.compositions().into_iter().filter(|c| s(&c["sync"], "source") == source).map(|c| (s(&c, "id").to_string(), c["sync"].clone(), f(&c, "beatsPerBar", 4.0))).collect()
}

pub fn start(core: &CoreRef) {
    let c = core.clone();
    std::thread::Builder::new().name("tempo-sync".into()).spawn(move || follow_loop(c)).ok();
    let c = core.clone();
    std::thread::Builder::new().name("midi-clock-out".into()).spawn(move || clock_out_loop(c)).ok();
}

/// Every 10 ms: MIDI clock and Link into the compositions that follow them (leader only).
fn follow_loop(core: CoreRef) {
    let mut session: Option<LinkSession> = None;
    // What this service last gave each composition, to tell its own changes from the operator's.
    let mut given: std::collections::HashMap<String, f64> = Default::default();
    loop {
        std::thread::sleep(Duration::from_millis(10));
        if core.cluster.is_follower() {
            session = None;
            continue;
        }
        // ---- MIDI clock
        let midi = following(&core, "midi");
        if !midi.is_empty() {
            let (count, port) = {
                let i = core.tempo.inner.lock();
                (i.clock.count().unwrap_or(0), i.clock.port.clone())
            };
            // Once a beat is enough (the fit already smooths the pulses).
            let applied = core.tempo.inner.lock().applied_tick;
            if count > 0 && (count / 24 != applied / 24 || applied == 0) {
                core.tempo.inner.lock().applied_tick = count;
                for (id, sync, bpb) in &midi {
                    let want = s(sync, "midiPort").to_lowercase();
                    if !want.is_empty() && !port.to_lowercase().contains(&want) {
                        continue;
                    }
                    let est = core.tempo.inner.lock().clock.estimate(*bpb);
                    if let Some((bpm, at)) = est {
                        core.live.external_tempo(&core, id, bpm, at + f(sync, "offsetMs", 0.0), false);
                    }
                }
            }
        }
        // ---- Ableton Link
        let linked = following(&core, "link");
        if linked.is_empty() {
            if let Some(s) = session.as_mut() {
                s.enable(false);
            }
            core.tempo.inner.lock().link = LinkStatus::default();
            continue;
        }
        let first_bpm = core.live.tempo_of(&linked[0].0).0;
        let link = session.get_or_insert_with(|| LinkSession::new(first_bpm));
        link.enable(true);
        let t = link.now();
        let show = core.now();
        for (n, (id, sync, bpb)) in linked.iter().enumerate() {
            let quantum = f(sync, "quantum", *bpb).max(1.0);
            let (lbpm, phase, playing) = link.read(t, quantum);
            let (cur, _) = core.live.tempo_of(id);
            // The operator changed the tempo here (tap, typed, MIDI): tell the session.
            if let Some(g) = given.get(id) {
                if (cur - g).abs() > 0.005 && (cur - lbpm).abs() > 0.005 {
                    link.set_tempo(cur, t);
                    given.insert(id.clone(), cur);
                    continue;
                }
            }
            let beat = 60000.0 / lbpm;
            let at = show - phase * beat + f(sync, "offsetMs", 0.0);
            core.live.external_tempo(&core, id, lbpm, at, false);
            given.insert(id.clone(), core.live.tempo_of(id).0);
            if n == 0 {
                core.tempo.inner.lock().link = LinkStatus { enabled: true, peers: link.peers(), bpm: lbpm, playing };
            }
        }
    }
}

/// Sleeps until the show clock reaches `target` (ms): coarse sleeps, then a short spin.
fn wait_until(core: &CoreRef, target: f64) {
    loop {
        let d = target - core.now();
        if d <= 0.0 {
            return;
        }
        if d > 2.0 {
            std::thread::sleep(Duration::from_secs_f64((d - 1.5) / 1000.0));
        } else {
            std::thread::yield_now();
        }
    }
}

#[cfg(windows)]
#[link(name = "winmm")]
extern "system" {
    fn timeBeginPeriod(period: u32) -> u32;
}

/// MIDI clock out: 24 pulses a beat on the composition's beat grid, Start on a bar's first beat.
fn clock_out_loop(core: CoreRef) {
    #[cfg(windows)]
    unsafe {
        timeBeginPeriod(1);
    }
    let mut conn: Option<(String, midir::MidiOutputConnection)> = None;
    loop {
        let want = core.live.compositions().into_iter().find(|c| !s(&c["sync"], "clockOut").is_empty()).map(|c| (s(&c, "id").to_string(), s(&c["sync"], "clockOut").to_string()));
        let Some((comp, port_want)) = want.filter(|_| !core.cluster.is_follower()) else {
            if conn.take().is_some() {
                core.tempo.inner.lock().out = OutStatus::default();
            }
            std::thread::sleep(Duration::from_millis(300));
            continue;
        };
        if conn.as_ref().map(|c| c.0 != port_want).unwrap_or(true) {
            conn = None;
            match open_output(&port_want) {
                Ok((name, mut c)) => {
                    // Start on the next bar's first beat, so devices count bars with us.
                    let (bpm, at) = core.live.tempo_of(&comp);
                    let bar = 60000.0 / bpm * core.live.beats_per_bar(&comp);
                    let next_bar = at + ((core.now() - at) / bar).floor() * bar + bar;
                    wait_until(&core, next_bar - 1.0);
                    let _ = c.send(&[0xFA]);
                    core.tempo.inner.lock().out = OutStatus { port: name.clone(), error: String::new() };
                    conn = Some((port_want.clone(), c));
                    let _ = name;
                }
                Err(e) => {
                    core.tempo.inner.lock().out = OutStatus { port: String::new(), error: e };
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
            }
        }
        let (bpm, at) = core.live.tempo_of(&comp);
        let period = 60000.0 / bpm.clamp(20.0, 400.0) / 24.0;
        let now = core.now();
        let target = at + (((now - at) / period).floor() + 1.0) * period;
        wait_until(&core, target);
        if let Some((_, c)) = conn.as_mut() {
            if c.send(&[0xF8]).is_err() {
                conn = None;
            }
        }
    }
}

fn open_output(want: &str) -> Result<(String, midir::MidiOutputConnection), String> {
    let out = midir::MidiOutput::new("OpenExhibit clock").map_err(|e| format!("MIDI is not available: {e}"))?;
    let w = want.to_lowercase();
    let ports = out.ports();
    let port = ports.iter().find(|p| out.port_name(p).map(|n| n.to_lowercase().contains(&w)).unwrap_or(false)).ok_or_else(|| format!("no MIDI output called {want}"))?;
    let name = out.port_name(port).unwrap_or_default();
    let c = out.connect(port, "OpenExhibit clock").map_err(|e| format!("cannot open {name}: {e}"))?;
    Ok((name, c))
}

pub fn routes() -> Router<CoreRef> {
    Router::new().route("/api/tempo", get(status))
}

async fn status(State(core): State<CoreRef>) -> Json<Value> {
    let c = core.clone();
    Json(tokio::task::spawn_blocking(move || c.tempo.status(&c)).await.unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pulses(clock: &mut MidiClock, bpm: f64, from: f64, n: usize, jitter: f64) -> f64 {
        let per = 60000.0 / bpm / 24.0;
        let mut t = from;
        for i in 0..n {
            let j = if i % 2 == 0 { jitter } else { -jitter };
            clock.feed("Deck", &[0xF8], t + j);
            t += per;
        }
        t
    }

    #[test]
    fn midi_clock_tempo_and_bars() {
        let mut c = MidiClock::default();
        assert!(c.feed("Deck", &[0xFA], 0.0));
        // Start: the next pulse is the first beat of a bar.
        pulses(&mut c, 128.0, 1000.0, 24 * 5 + 3, 0.4);
        let (bpm, at) = c.estimate(4.0).unwrap();
        assert!((bpm - 128.0).abs() < 0.05, "{bpm}");
        // The bar started at pulse 96 (4 beats after the start at 1000 ms).
        let beat = 60000.0 / 128.0;
        assert!((at - (1000.0 + 4.0 * beat)).abs() < 1.0, "{at}");
        // Not clock: left to the controls.
        assert!(!c.feed("Deck", &[0x90, 60, 100], 0.0));
        // Song position: 16 sixteenths = one bar in; pulses then count from there.
        assert!(c.feed("Deck", &[0xF2, 16, 0], 0.0));
        let end = pulses(&mut c, 90.0, 100_000.0, 30, 0.0);
        let (bpm, at) = c.estimate(4.0).unwrap();
        assert!((bpm - 90.0).abs() < 0.05);
        // Pulse 96 (the second bar) was the first one after the song position: at 100 s.
        assert!((at - 100_000.0).abs() < 1.0, "{at} {end}");
        // A long pause forgets the old pulses.
        pulses(&mut c, 140.0, 200_000.0, 12, 0.0);
        let (bpm, _) = c.estimate(4.0).unwrap();
        assert!((bpm - 140.0).abs() < 0.05, "{bpm}");
    }

    #[test]
    fn link_session_keeps_tempo_and_phase() {
        // Not enabled: no network, only Link's own timeline.
        let mut s = LinkSession::new(120.0);
        let t0 = s.now();
        s.set_tempo(128.0, t0);
        let (bpm, p0, _) = s.read(t0, 4.0);
        assert!((bpm - 128.0).abs() < 1e-6);
        let beat_us = (60_000_000.0 / 128.0) as i64;
        let (_, p1, _) = s.read(t0 + beat_us, 4.0);
        assert!(((p1 - p0).rem_euclid(4.0) - 1.0).abs() < 1e-3, "{p0} {p1}");
        assert_eq!(s.peers(), 0);
    }

    #[test]
    #[ignore = "needs multicast on the network (run with --ignored)"]
    fn two_link_sessions_meet() {
        let mut a = LinkSession::new(100.0);
        let mut b = LinkSession::new(140.0);
        a.enable(true);
        b.enable(true);
        let mut met = false;
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            if a.peers() > 0 && b.peers() > 0 {
                met = true;
                break;
            }
        }
        assert!(met, "the sessions did not find each other");
        let t = a.now();
        a.set_tempo(123.0, t);
        std::thread::sleep(std::time::Duration::from_millis(500));
        let (bpm, _, _) = b.read(b.now(), 4.0);
        assert!((bpm - 123.0).abs() < 1e-3, "{bpm}");
        let (pa, pb) = (a.read(a.now(), 4.0).1, b.read(b.now(), 4.0).1);
        let d = (pa - pb).rem_euclid(4.0);
        assert!(d.min(4.0 - d) < 0.05, "phases {pa} {pb}");
    }
}
