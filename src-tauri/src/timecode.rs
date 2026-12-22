//! Timecode: the show's position as SMPTE hours:minutes:seconds:frames.
//!
//! It comes from MIDI timecode (MTC) sent by a DAW, a lighting desk or a show controller, from LTC
//! (an audio signal, decoded by the page that runs the exhibit, see engine/live/ltc.ts), or from
//! the internal generator (play, pause, stop, locate). Exhibit setting `timecode`:
//! `{ source: "" | "internal" | "mtc" | "ltc", fps: 24 | 25 | 29.97 | 30 }`.
//!
//! Pages get the live value `timecode` = `{ src, run, tc, at, fps, df }`: the position `tc` (real
//! seconds) at show time `at` (ms), moving while `run`. Mixer clips in timecode mode play locked to
//! it; clips that follow it start when it reaches them and stop when it leaves them; rules can fire
//! at timecode positions (trigger `timecode`).

use crate::core::CoreRef;
use crate::session::Event;
use crate::util::{self, f, s};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Timecode {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// MTC quarter frames of the current cycle and which pieces have arrived.
    qf: [u8; 8],
    qf_have: u8,
    /// Last position from MTC or LTC.
    ext: Option<Ext>,
    /// Internal generator: running, position at `int_at` (show ms).
    int_run: bool,
    int_tc: f64,
    int_at: f64,
    /// What pages were last told: (source, running, tc, at, fps, df).
    told: Option<(String, bool, f64, f64, f64, bool)>,
    /// Position and running state at the last rules check.
    prev: Option<(f64, bool)>,
}

struct Ext {
    src: &'static str,
    tc: f64,
    /// Show ms when the position was `tc`.
    at: f64,
    /// Show ms of the last message (quarter frame, LTC report).
    last_at: f64,
    last: Instant,
    running: bool,
    fps: f64,
    df: bool,
}

// ---------------------------------------------------------------- SMPTE arithmetic

/// Frames counted in a second of timecode labels (30 for 29.97).
pub fn nominal(fps: f64) -> u32 {
    fps.round().max(1.0) as u32
}

/// Frame number of a timecode (drop-frame skips labels 0 and 1 each minute but every tenth).
pub fn to_frames(h: u32, m: u32, s: u32, fr: u32, fps: f64, df: bool) -> i64 {
    let n = nominal(fps) as i64;
    let total = (((h as i64 * 60 + m as i64) * 60 + s as i64) * n) + fr as i64;
    if df {
        let minutes = h as i64 * 60 + m as i64;
        total - 2 * (minutes - minutes / 10)
    } else {
        total
    }
}

/// Timecode of a frame number.
pub fn from_frames(frames: i64, fps: f64, df: bool) -> (u32, u32, u32, u32) {
    let n = nominal(fps) as i64;
    let mut f = frames.max(0);
    if df {
        // 17982 frames in ten minutes, 1798 in a minute after the first.
        let d = f / 17982;
        let m = f % 17982;
        f += 18 * d + if m > 1 { 2 * ((m - 2) / 1798) } else { 0 };
    }
    let fr = (f % n) as u32;
    let secs = f / n;
    ((secs / 3600) as u32 % 24, ((secs / 60) % 60) as u32, (secs % 60) as u32, fr)
}

/// Real seconds of a timecode.
pub fn to_seconds(h: u32, m: u32, s: u32, fr: u32, fps: f64, df: bool) -> f64 {
    to_frames(h, m, s, fr, fps, df) as f64 / fps
}

/// "01:02:03:04" (";" before the frames for drop-frame).
pub fn label(seconds: f64, fps: f64, df: bool) -> String {
    let (h, m, s, fr) = from_frames((seconds * fps + 1e-6).floor() as i64, fps, df);
    format!("{h:02}:{m:02}:{s:02}{}{fr:02}", if df { ';' } else { ':' })
}

/// MTC rate code (bits 5–6 of the hours byte): 24, 25, 29.97 drop-frame, 30.
pub fn mtc_rate(code: u8) -> (f64, bool) {
    match code & 3 {
        0 => (24.0, false),
        1 => (25.0, false),
        2 => (30000.0 / 1001.0, true),
        _ => (30.0, false),
    }
}

/// The position (seconds) eight quarter frames give, when the last one arrives: they took two
/// frames to send, so it is two frames on from the time they carry. Also the frame rate.
pub fn mtc_assemble(q: &[u8; 8]) -> (f64, f64, bool) {
    let (fps, df) = mtc_rate(q[7] >> 1);
    let fr = (q[0] | (q[1] & 1) << 4) as u32;
    let sec = (q[2] | (q[3] & 3) << 4) as u32;
    let min = (q[4] | (q[5] & 3) << 4) as u32;
    let hr = (q[6] | (q[7] & 1) << 4) as u32;
    (to_seconds(hr, min, sec, fr, fps, df) + 2.0 / fps, fps, df)
}

fn setting_fps(core: &CoreRef) -> (f64, bool) {
    let st = core.live.setting("timecode");
    let fps = f(&st, "fps", 25.0);
    if (fps - 29.97).abs() < 0.01 {
        (30000.0 / 1001.0, true)
    } else if [24.0, 25.0, 30.0].contains(&fps) {
        (fps, false)
    } else {
        (25.0, false)
    }
}

fn source(core: &CoreRef) -> String {
    let st = core.live.setting("timecode");
    match s(&st, "source") {
        "internal" | "mtc" | "ltc" => s(&st, "source").to_string(),
        _ => String::new(),
    }
}

impl Timecode {
    // ------------------------------------------------------------ inputs

    /// An MTC quarter frame (the data byte after 0xF1).
    pub fn mtc_quarter(&self, core: &CoreRef, data: u8) {
        let now = core.now();
        let mut i = self.inner.lock();
        let piece = (data >> 4) as usize & 7;
        i.qf[piece] = data & 0x0F;
        i.qf_have |= 1 << piece;
        if let Some(e) = i.ext.as_mut().filter(|e| e.src == "mtc") {
            e.last = Instant::now();
            e.last_at = now;
        }
        if piece == 7 && i.qf_have == 0xFF {
            let (tc, fps, df) = mtc_assemble(&i.qf);
            i.ext = Some(Ext { src: "mtc", tc, at: now, last_at: now, last: Instant::now(), running: true, fps, df });
            i.qf_have = 0;
        } else if piece == 0 {
            i.qf_have = 1;
        }
    }

    /// An MTC full frame (SysEx F0 7F 7F 01 01 hh mm ss ff F7): a locate, not moving.
    pub fn mtc_full(&self, core: &CoreRef, hh: u8, mm: u8, ss: u8, ff: u8) {
        let now = core.now();
        let (fps, df) = mtc_rate(hh >> 5);
        let tc = to_seconds((hh & 0x1F) as u32, mm as u32, ss as u32, ff as u32, fps, df);
        let mut i = self.inner.lock();
        i.ext = Some(Ext { src: "mtc", tc, at: now, last_at: now, last: Instant::now(), running: false, fps, df });
        i.qf_have = 0;
    }

    /// LTC decoded by a page: the position `tc` at show time `at`.
    pub fn ltc(&self, core: &CoreRef, tc: f64, at: f64, fps: f64, df: bool) {
        if !tc.is_finite() || !at.is_finite() {
            return;
        }
        let now = core.now();
        let fps = if fps > 1.0 { fps } else { 25.0 };
        self.inner.lock().ext = Some(Ext { src: "ltc", tc, at: at.min(now), last_at: now, last: Instant::now(), running: true, fps, df });
    }

    /// The internal generator: play, pause, toggle, stop (back to the start) or locate (seconds).
    pub fn internal(&self, core: &CoreRef, op: &str, at: Option<f64>) {
        let now = core.now();
        let mut i = self.inner.lock();
        let pos = if i.int_run { i.int_tc + (now - i.int_at) / 1000.0 } else { i.int_tc };
        match op {
            "play" if !i.int_run => {
                i.int_tc = pos;
                i.int_at = now;
                i.int_run = true;
            }
            "pause" => {
                i.int_tc = pos;
                i.int_at = now;
                i.int_run = false;
            }
            "toggle" => {
                i.int_tc = pos;
                i.int_at = now;
                i.int_run = !i.int_run;
            }
            "stop" => {
                i.int_tc = 0.0;
                i.int_at = now;
                i.int_run = false;
            }
            "locate" => {
                i.int_tc = at.unwrap_or(0.0).max(0.0);
                i.int_at = now;
            }
            _ => {}
        }
        // Rules do not fire for a jump.
        i.prev = None;
        drop(i);
        self.publish(core);
    }

    // ------------------------------------------------------------ state

    /// (source, running, position now, fps, drop-frame, has a position).
    fn current(&self, core: &CoreRef) -> (String, bool, f64, f64, bool, bool) {
        let src = source(core);
        let now = core.now();
        let (sfps, sdf) = setting_fps(core);
        let i = self.inner.lock();
        match src.as_str() {
            "internal" => {
                let pos = if i.int_run { i.int_tc + (now - i.int_at) / 1000.0 } else { i.int_tc };
                (src, i.int_run, pos.max(0.0), sfps, sdf, true)
            }
            "mtc" | "ltc" => match i.ext.as_ref().filter(|e| e.src == src) {
                Some(e) => {
                    // Quarter frames come every few ms; LTC reports about five times a second.
                    let gap = if e.src == "mtc" { Duration::from_millis(150) } else { Duration::from_millis(600) };
                    let running = e.running && e.last.elapsed() < gap;
                    let until = if running { now } else { e.last_at.max(e.at) };
                    let pos = if e.running { e.tc + (until - e.at) / 1000.0 } else { e.tc };
                    (src, running, pos.max(0.0), e.fps, e.df, true)
                }
                None => (src, false, 0.0, sfps, sdf, false),
            },
            _ => (String::new(), false, 0.0, sfps, sdf, false),
        }
    }

    /// Tells pages the timecode when it starts, stops, jumps or drifts by half a frame.
    fn publish(&self, core: &CoreRef) {
        let (src, run, pos, fps, df, has) = self.current(core);
        let now = core.now();
        let mut i = self.inner.lock();
        let stale = match &i.told {
            None => true,
            Some((tsrc, trun, ttc, tat, tfps, tdf)) => {
                let predicted = if *trun { ttc + (now - tat) / 1000.0 } else { *ttc };
                *tsrc != src || *trun != run || (tfps - fps).abs() > 1e-6 || *tdf != df || (predicted - pos).abs() > 0.5 / fps
            }
        };
        if !stale {
            return;
        }
        i.told = Some((src.clone(), run, pos, now, fps, df));
        drop(i);
        let v = if src.is_empty() || !has {
            if src.is_empty() { Value::Null } else { json!({ "src": src, "run": false, "tc": 0, "at": now, "fps": fps, "df": df, "none": true }) }
        } else {
            json!({ "src": src, "run": run, "tc": util::json_num((pos * 1e6).round() / 1e6), "at": util::json_num(now.round()), "fps": fps, "df": df })
        };
        core.live.set1(core, "timecode", v);
    }

    /// The show timecode now: (seconds, running), or None without a source or signal.
    pub fn position(&self, core: &CoreRef) -> Option<(f64, bool)> {
        let (src, run, pos, _, _, has) = self.current(core);
        if src.is_empty() || !has {
            return None;
        }
        Some((pos, run))
    }

    pub fn status(&self, core: &CoreRef) -> Value {
        let (src, run, pos, fps, df, has) = self.current(core);
        json!({ "source": src, "running": run, "seconds": pos, "label": label(pos, fps, df), "fps": fps, "df": df, "signal": has })
    }

    /// Every 40 ms: tells pages, fires rules at timecode positions and lets clips follow.
    fn tick(&self, core: &CoreRef) {
        if core.cluster.is_follower() {
            return;
        }
        self.publish(core);
        let (src, run, pos, _, _, has) = self.current(core);
        if src.is_empty() || !has {
            self.inner.lock().prev = None;
            return;
        }
        let prev = self.inner.lock().prev.replace((pos, run));
        if let Some((p, prun)) = prev {
            // Played through (not a jump): rules whose position was passed.
            if run && prun && pos > p && pos - p < 1.0 {
                for at in core.timecode_cues() {
                    if p < at && at <= pos {
                        core.dispatch(Event::new("timecode", &format!("{at}"), "", util::json_num(pos)));
                    }
                }
            }
        }
        core.live.follow_timecode(core, pos);
    }
}

// ---------------------------------------------------------------- services

pub fn start(core: &CoreRef) {
    let c = core.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_millis(40));
        loop {
            t.tick().await;
            c.timecode.tick(&c);
        }
    });
}

pub fn midi_is_mtc(msg: &[u8]) -> bool {
    matches!(msg, [0xF1, _, ..] | [0xF0, 0x7F, _, 0x01, 0x01, _, _, _, _, 0xF7, ..])
}

/// MIDI from a controller port: MTC quarter frames and full frames.
pub fn midi(core: &CoreRef, msg: &[u8]) -> bool {
    match msg {
        [0xF1, d, ..] => {
            core.timecode.mtc_quarter(core, *d);
            true
        }
        [0xF0, 0x7F, _, 0x01, 0x01, hh, mm, ss, ff, 0xF7, ..] => {
            core.timecode.mtc_full(core, *hh, *mm, *ss, *ff);
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drop_frame_arithmetic() {
        let df = 30000.0 / 1001.0;
        // 00:01:00;02 is the 1800th frame (labels ;00 and ;01 are skipped at minute 1).
        assert_eq!(to_frames(0, 1, 0, 2, df, true), 1800);
        assert_eq!(from_frames(1800, df, true), (0, 1, 0, 2));
        assert_eq!(from_frames(1799, df, true), (0, 0, 59, 29));
        // Minute 10 keeps its labels.
        assert_eq!(to_frames(0, 10, 0, 0, df, true), 17982);
        assert_eq!(from_frames(17982, df, true), (0, 10, 0, 0));
        for n in [0i64, 1, 1799, 1800, 1801, 17981, 17982, 107892, 2589407] {
            let (h, m, s, fr) = from_frames(n, df, true);
            assert_eq!(to_frames(h, m, s, fr, df, true), n, "{n}");
        }
        // One hour of 29.97 drop-frame is (almost exactly) an hour.
        assert!((to_seconds(1, 0, 0, 0, df, true) - 3600.0).abs() < 0.01);
        assert_eq!(label(3723.0 + 4.0 / 25.0, 25.0, false), "01:02:03:04");
        assert_eq!(label(60.06, df, true), "00:01:00;02");
    }

    #[test]
    fn mtc_quarter_frames() {
        // 01:02:03:04 at 25 fps: frames 4 (0x04), seconds 3, minutes 2, hours 1 with rate code 1.
        let q = [0x4, 0x0, 0x3, 0x0, 0x2, 0x0, 0x1, 0x1 << 1];
        let (tc, fps, df) = mtc_assemble(&q);
        assert_eq!((fps, df), (25.0, false));
        assert!((tc - (3723.0 + 6.0 / 25.0)).abs() < 1e-9);
        assert!(midi_is_mtc(&[0xF1, 0x23]) && midi_is_mtc(&[0xF0, 0x7F, 0x7F, 0x01, 0x01, 0x21, 2, 3, 4, 0xF7]) && !midi_is_mtc(&[0xB0, 7, 100]));
    }

    #[test]
    fn mtc_rates() {
        assert_eq!(mtc_rate(1), (25.0, false));
        assert!(mtc_rate(2).1);
        assert_eq!(mtc_rate(3), (30.0, false));
    }
}
