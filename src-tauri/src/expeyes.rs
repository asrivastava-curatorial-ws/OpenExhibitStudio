//! ExpEYES-17 / SEELab3 (https://expeyes.in): open hardware that turns a computer into a science
//! lab. This is a Rust port of the parts of the eyes17 library that exhibits use (voltages,
//! resistance, frequency, the PV1/PV2/WG/SQ1/OD1/CCS outputs and oscilloscope traces), from
//! expeyes-programs (https://github.com/expeyes/expeyes-programs, GPL-3.0-or-later,
//! © Jithin B.P., Ajith Kumar B.P. and the ExpEYES project). Calibration stored in the device's
//! flash is used when present.
//!
//! The port name "sim" opens a simulated device (WG on A1, SQ1 on A2, PV1 on A3) for designing
//! exhibits without the hardware.

use crate::core::CoreRef;
use crate::server::ApiResult;
use crate::util::{self, s};
use anyhow::{anyhow, bail, Result};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

// Command bytes (commands_proto.py).
const ADC: u8 = 2;
const CAPTURE_ONE: u8 = 1;
const CAPTURE_TWO: u8 = 2;
const CAPTURE_FOUR: u8 = 4;
const CONFIGURE_TRIGGER: u8 = 5;
const GET_CAPTURE_STATUS: u8 = 6;
const GET_CAPTURE_CHANNEL: u8 = 7;
const SET_PGA_GAIN: u8 = 8;
const GET_VOLTAGE_SUMMED: u8 = 10;
const FLASH: u8 = 1;
const READ_BULK_FLASH: u8 = 4;
const DAC: u8 = 6;
const SET_DAC: u8 = 1;
const WAVEGEN: u8 = 7;
const SET_SQR1: u8 = 3;
const SET_SINE1: u8 = 13;
const LOAD_WAVEFORM1: u8 = 15;
const SET_SINE_AMP: u8 = 16;
const DOUT: u8 = 8;
const SET_STATE: u8 = 1;
const DIN: u8 = 9;
const GET_STATES: u8 = 1;
const COMMON: u8 = 11;
const GET_FREQUENCY: u8 = 3;
const GET_VERSION: u8 = 5;
const WRITE_DATA_ADDRESS: u8 = 15;

const ADC_POLYNOMIALS_PAGE: u8 = 3;
const CAP_AND_PCS_PAGE: u8 = 0;
const DATA_SPLITTING: usize = 200;
pub const MAX_SAMPLES: usize = 10000;

/// Analogue inputs: multiplexer number, voltage at raw 0 and raw 4095, programmable gain amplifier.
fn channel(name: &str) -> Option<(u8, f64, f64, Option<u8>)> {
    Some(match name {
        "A1" => (3, 16.5, -16.5, Some(1)),
        "A2" => (0, 16.5, -16.5, Some(2)),
        "A3" => (1, -3.3, 3.3, None),
        "MIC" => (2, -3.3, 3.3, None),
        "IN1" => (5, 0.0, 3.3, None),
        "CCS" => (6, 0.0, 3.3, None),
        "SEN" => (7, 0.0, 3.3, None),
        "AN8" => (8, 0.0, 3.3, None),
        _ => return None,
    })
}

pub const INPUTS: [&str; 6] = ["A1", "A2", "A3", "MIC", "IN1", "SEN"];
const GAINS: [f64; 9] = [1.0, 2.0, 4.0, 5.0, 8.0, 10.0, 16.0, 32.0, 1.0 / 11.0];
/// Oscilloscope ranges (±V) and the gain that gives them on A1/A2.
pub const RANGES: [(f64, u8); 8] = [(16.0, 0), (8.0, 1), (4.0, 2), (2.5, 3), (1.5, 4), (1.0, 5), (0.5, 6), (0.25, 7)];

/// numpy's round: halves go to the even neighbour.
fn round_even(x: f64) -> f64 {
    let r = x.round();
    if (x - x.trunc()).abs() == 0.5 && r % 2.0 != 0.0 {
        r - x.signum()
    } else {
        r
    }
}

#[derive(Default, Clone)]
struct Calibration {
    /// Per channel, per gain: polynomial a·x² + b·x + c on the raw 12-bit reading.
    adc: HashMap<String, Vec<[f64; 3]>>,
    /// PV1, PV2: polynomial from the ideal code to the code to send.
    dac: HashMap<String, [f64; 3]>,
    resistance_scaling: f64,
}

trait Link: Send {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()>;
    fn read_exact_timeout(&mut self, n: usize, timeout: Duration) -> Result<Vec<u8>>;
    fn read_line(&mut self, timeout: Duration) -> Result<Vec<u8>>;
    fn clear(&mut self);
}

struct SerialLink(Box<dyn serialport::SerialPort>);

impl Link for SerialLink {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.0.write_all(b)
    }
    fn read_exact_timeout(&mut self, n: usize, timeout: Duration) -> Result<Vec<u8>> {
        let mut out = vec![0u8; n];
        let mut got = 0;
        let start = Instant::now();
        while got < n {
            match self.0.read(&mut out[got..]) {
                Ok(k) => got += k,
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => return Err(e.into()),
            }
            if start.elapsed() > timeout {
                bail!("ExpEYES did not answer");
            }
        }
        Ok(out)
    }
    fn read_line(&mut self, timeout: Duration) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        let start = Instant::now();
        let mut b = [0u8; 1];
        while start.elapsed() < timeout {
            match self.0.read(&mut b) {
                Ok(1) => {
                    out.push(b[0]);
                    if b[0] == b'\n' {
                        return Ok(out);
                    }
                }
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(out)
    }
    fn clear(&mut self) {
        let _ = self.0.clear(serialport::ClearBuffer::Input);
        let mut sink = [0u8; 256];
        let t = self.0.timeout();
        let _ = self.0.set_timeout(Duration::from_millis(20));
        while matches!(self.0.read(&mut sink), Ok(k) if k > 0) {}
        let _ = self.0.set_timeout(t);
    }
}

/// One ExpEYES on a serial port.
pub struct Eyes {
    link: Box<dyn Link>,
    pub port: String,
    pub version: String,
    version_number: f64,
    gains: HashMap<String, usize>,
    cal: Calibration,
    pub calibrated: bool,
    /// Last values set, for status and the simulator.
    pub outputs: HashMap<String, f64>,
    sim: Option<Sim>,
}

impl Eyes {
    pub fn open(port: &str) -> Result<Eyes> {
        if port == "sim" {
            return Ok(Eyes::simulated());
        }
        // Like eyes17: a short open at 9600 baud first, then the real speed.
        if let Ok(mut p) = serialport::new(port, 9600).timeout(Duration::from_millis(20)).open() {
            let mut sink = [0u8; 100];
            let _ = p.read(&mut sink);
        }
        let p = serialport::new(port, 500_000).timeout(Duration::from_millis(50)).open().map_err(|e| anyhow!("cannot open {port}: {e}"))?;
        Eyes::with_link(Box::new(SerialLink(p)), port)
    }

    fn with_link(link: Box<dyn Link>, port: &str) -> Result<Eyes> {
        let mut e = Eyes { link, port: port.into(), version: String::new(), version_number: 1.0, gains: HashMap::new(), cal: Calibration { resistance_scaling: 1.0, ..Default::default() }, calibrated: false, outputs: HashMap::new(), sim: None };
        e.link.clear();
        e.link.write_all(&[COMMON, GET_VERSION])?;
        let mut line = e.link.read_line(Duration::from_secs(1))?;
        if line.len() > 2 {
            line.pop(); // newline
        }
        line.pop(); // status byte
        e.version = String::from_utf8_lossy(&line).to_string();
        if !e.version.starts_with("SJ") {
            bail!("no ExpEYES-17 on {port} (it answered {:?})", e.version);
        }
        e.version_number = e.version.get(e.version.len().saturating_sub(3)..).and_then(|v| v.parse().ok()).unwrap_or(1.0);
        if e.version_number <= 2.0 {
            e.write_data_address(0x0E1C, 4)?; // pull-down on IN2
        }
        for ch in ["A1", "A2"] {
            e.set_gain(ch, 0, true)?;
        }
        e.load_sine_table()?;
        if let Err(err) = e.load_calibration() {
            eprintln!("[expeyes] calibration not loaded: {err}");
        }
        Ok(e)
    }

    // ------------------------------------------------------------ wire helpers

    fn send(&mut self, b: &[u8]) -> Result<()> {
        if let Some(sim) = self.sim.as_mut() {
            sim.feed(b);
            return Ok(());
        }
        self.link.write_all(b).map_err(|e| anyhow!("ExpEYES disconnected: {e}"))
    }

    fn int(v: usize) -> [u8; 2] {
        (v as u16).to_le_bytes()
    }

    fn ack(&mut self) -> Result<()> {
        if self.sim.is_some() {
            return Ok(());
        }
        let b = self.link.read_exact_timeout(1, Duration::from_secs(1))?;
        if b[0] & 3 != 1 {
            self.link.clear();
            bail!("ExpEYES refused a command");
        }
        Ok(())
    }

    fn read(&mut self, n: usize, timeout: Duration) -> Result<Vec<u8>> {
        self.link.read_exact_timeout(n, timeout)
    }

    fn write_data_address(&mut self, address: u16, value: u16) -> Result<()> {
        let mut b = vec![COMMON, WRITE_DATA_ADDRESS];
        b.extend(address.to_le_bytes());
        b.extend(value.to_le_bytes());
        self.send(&b)?;
        self.ack()
    }

    // ------------------------------------------------------------ calibration

    fn read_bulk_flash(&mut self, page: u8, n: usize) -> Result<Vec<u8>> {
        let want = n + n % 2;
        let mut b = vec![FLASH, READ_BULK_FLASH];
        b.extend(Self::int(want));
        b.push(page);
        self.send(&b)?;
        let mut data = self.read(want, Duration::from_secs(2))?;
        self.ack()?;
        data.truncate(n);
        Ok(data)
    }

    fn load_calibration(&mut self) -> Result<()> {
        let f32s = |b: &[u8]| -> Vec<f64> { b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f64).collect() };
        let pcs = self.read_bulk_flash(CAP_AND_PCS_PAGE, 5 + 8 * 4)?;
        if pcs.starts_with(b"READY") {
            let v = f32s(&pcs[5..]);
            if let Some(r) = v.get(6) {
                if r.is_finite() && *r > 0.5 && *r < 2.0 {
                    self.cal.resistance_scaling = *r;
                }
            }
        }
        let poly = self.read_bulk_flash(ADC_POLYNOMIALS_PAGE, 2048)?;
        if !poly.starts_with(b"ExpEYES") {
            return Ok(());
        }
        let sections = split(&poly, b"STOP");
        if let Some(adc) = sections.first() {
            for part in split(adc, b">|").into_iter().skip(1) {
                let Some(i) = find(part, b"|<") else { continue };
                let name = String::from_utf8_lossy(&part[..i]).to_string();
                let Some((_, a, b, _)) = channel(&name) else { continue };
                let cals = &part[i + 2..];
                let mut polys = Vec::new();
                for (g, c) in cals.chunks_exact(12).enumerate() {
                    let p = f32s(c);
                    let gain = GAINS.get(g).copied().unwrap_or(1.0);
                    // Ignore a fit more than 30 % away from the ideal line (as eyes17 does).
                    let ideal = a / gain + (b - a) / gain / 4095.0 * 4095.0;
                    let fit = p[0] * 4095.0 * 4095.0 + p[1] * 4095.0 + p[2];
                    let ok = p.iter().all(|x| x.is_finite()) && ideal != 0.0 && (100.0 * ((fit - ideal) / ideal).abs()) <= 30.0;
                    polys.push(if ok { [p[0], p[1], p[2]] } else { [0.0, (b - a) / gain / 4095.0, a / gain] });
                }
                if !polys.is_empty() {
                    self.cal.adc.insert(name, polys);
                }
            }
        }
        if let Some(dac) = sections.get(1) {
            for part in split(dac, b">|").into_iter().skip(1) {
                if part.len() < 5 + 12 {
                    continue;
                }
                let name = String::from_utf8_lossy(&part[..3]).to_string();
                let p = f32s(&part[5..17]);
                if p.iter().all(|x| x.is_finite()) {
                    self.cal.dac.insert(name, [p[0], p[1], p[2]]);
                }
            }
        }
        self.calibrated = !self.cal.adc.is_empty();
        Ok(())
    }

    /// Volts from a raw 12-bit reading of a channel at its current gain.
    fn cal12(&self, ch: &str, raw: f64) -> f64 {
        let (_, a, b, pga) = channel(ch).unwrap_or((0, 0.0, 3.3, None));
        let g = if pga.is_some() { self.gains.get(ch).copied().unwrap_or(0) } else { 0 };
        if g != 8 {
            if let Some(p) = self.cal.adc.get(ch).and_then(|v| v.get(g)) {
                return p[0] * raw * raw + p[1] * raw + p[2];
            }
        }
        let gain = if pga.is_some() { GAINS[g] } else { 1.0 };
        a / gain + (b - a) / gain * raw / 4095.0
    }

    fn cal10(&self, ch: &str, raw: f64) -> f64 {
        self.cal12(ch, raw * 4095.0 / 1023.0)
    }

    /// Raw 10-bit code for a voltage (trigger levels).
    fn code10(&self, ch: &str, v: f64) -> f64 {
        let (_, a, b, pga) = channel(ch).unwrap_or((0, 0.0, 3.3, None));
        let g = if pga.is_some() { GAINS[self.gains.get(ch).copied().unwrap_or(0)] } else { 1.0 };
        let (a, b) = (a / g, b / g);
        ((v - a) * 1023.0 / (b - a)).clamp(0.0, 1023.0)
    }

    // ------------------------------------------------------------ inputs

    pub fn set_gain(&mut self, ch: &str, g: usize, force: bool) -> Result<()> {
        let Some((_, _, _, Some(pga))) = channel(ch) else { return Ok(()) };
        if !force && self.gains.get(ch) == Some(&g) {
            return Ok(());
        }
        self.gains.insert(ch.to_string(), g);
        let sent = if g > 7 { 0 } else { g as u8 };
        self.send(&[ADC, SET_PGA_GAIN, pga, sent])?;
        self.ack()
    }

    fn raw_average(&mut self, ch: &str) -> Result<f64> {
        let (chosa, ..) = channel(ch).ok_or_else(|| anyhow!("ExpEYES has no input {ch}"))?;
        if self.sim.is_some() {
            let v = self.sim.as_ref().unwrap().voltage(ch, self.outputs.clone());
            // Back to a raw reading, so gains and calibration behave like the device.
            let (_, a, b, pga) = channel(ch).unwrap();
            let gain = if pga.is_some() { GAINS[self.gains.get(ch).copied().unwrap_or(0)] } else { 1.0 };
            return Ok(((v - a / gain) * 4095.0 / ((b - a) / gain)).clamp(0.0, 4095.0));
        }
        self.send(&[ADC, GET_VOLTAGE_SUMMED, chosa])?;
        let b = self.read(2, Duration::from_secs(1))?;
        self.ack()?;
        Ok(u16::from_le_bytes([b[0], b[1]]) as f64 / 16.0)
    }

    pub fn average_voltage(&mut self, ch: &str) -> Result<f64> {
        let raw = self.raw_average(ch)?;
        Ok(self.cal12(ch, raw))
    }

    /// A voltmeter reading; A1 and A2 pick their best range first (as eyes17 does).
    pub fn voltage(&mut self, ch: &str) -> Result<f64> {
        if channel(ch).and_then(|c| c.3).is_none() {
            return self.average_voltage(ch);
        }
        let last = self.gains.get(ch).copied().unwrap_or(0);
        self.set_gain(ch, 0, false)?;
        let v = self.average_voltage(ch)?;
        let g = [(7.0, 0), (3.5, 1), (2.8, 2), (1.6, 3), (1.1, 4), (0.7, 5), (0.3, 6), (0.0, 7)].iter().find(|(lim, _)| v.abs() > *lim).map(|(_, g)| *g).unwrap_or(7);
        self.set_gain(ch, g, false)?;
        let v = self.average_voltage(ch)?;
        self.set_gain(ch, last, false)?;
        Ok(v)
    }

    /// Resistance between SEN and GND, in ohms (infinity when open).
    pub fn resistance(&mut self) -> Result<f64> {
        let v = self.average_voltage("SEN")?;
        if v > 3.295 {
            return Ok(f64::INFINITY);
        }
        let i = (3.3 - v) / 5.1e3;
        Ok(v / i * self.cal.resistance_scaling)
    }

    /// Frequency on IN2 (0 when nothing arrives within the timeout).
    pub fn frequency(&mut self, timeout: f64) -> Result<f64> {
        if let Some(sim) = &self.sim {
            return Ok(sim.frequency(&self.outputs));
        }
        let msb = ((timeout * 64e6) as u64 >> 16) as usize;
        let mut b = vec![COMMON, GET_FREQUENCY];
        b.extend(Self::int(msb));
        b.push(0); // IN2
        self.send(&b)?;
        let d = self.read(1 + 8, Duration::from_secs_f64(timeout + 1.0))?;
        self.ack()?;
        let t0 = u32::from_le_bytes([d[1], d[2], d[3], d[4]]) as f64;
        let t1 = u32::from_le_bytes([d[5], d[6], d[7], d[8]]) as f64;
        if d[0] != 0 || t1 <= t0 {
            return Ok(0.0);
        }
        Ok(4.0 * 64e6 / (t1 - t0))
    }

    /// Logic level on IN2.
    pub fn in2(&mut self) -> Result<bool> {
        if let Some(sim) = &self.sim {
            return Ok(sim.voltage("IN2", self.outputs.clone()) > 1.5);
        }
        self.send(&[DIN, GET_STATES])?;
        let b = self.read(1, Duration::from_secs(1))?;
        Ok(b[0] & 1 != 0)
    }

    // ------------------------------------------------------------ outputs

    /// PV1 (−5 … 5 V) or PV2 (−3.3 … 3.3 V); returns the voltage actually set.
    pub fn set_pv(&mut self, which: u8, v: f64) -> Result<f64> {
        let (name, lo, hi) = if which == 2 { ("PV2", -3.3, 3.3) } else { ("PV1", -5.0, 5.0) };
        let v = v.clamp(lo, hi);
        let code = ((v - lo) * 4095.0 / (hi - lo)).round();
        let sent = match self.cal.dac.get(name) {
            Some(p) => (p[0] * code * code + p[1] * code + p[2]).clamp(0.0, 4095.0) as u16,
            None => code as u16,
        };
        let word = if which == 2 { 0x8000 | sent } else { sent };
        let mut b = vec![DAC, SET_DAC];
        b.extend(word.to_le_bytes());
        self.send(&b)?;
        self.ack()?;
        let actual = lo + (hi - lo) * code / 4095.0;
        self.outputs.insert(name.into(), actual);
        Ok(actual)
    }

    /// The sine table the wave generator plays (eyes17's load_equation('sine')).
    fn load_sine_table(&mut self) -> Result<()> {
        let pts: Vec<f64> = (0..512).map(|i| (i as f64 * 2.0 * std::f64::consts::PI / 512.0).sin()).collect();
        let norm = |v: &[f64], max: f64| -> Vec<f64> {
            let lo = v.iter().cloned().fold(f64::INFINITY, f64::min);
            let hi = v.iter().map(|x| x - lo).fold(f64::NEG_INFINITY, f64::max);
            v.iter().map(|x| round_even(max - max * (1.0 - (x - lo) / hi))).collect()
        };
        let large = norm(&pts, 511.0 * 0.95);
        let small_src: Vec<f64> = pts.iter().step_by(16).cloned().collect();
        let small = norm(&small_src, 63.0 * 0.95);
        let mut b = vec![WAVEGEN, LOAD_WAVEFORM1];
        for v in large {
            b.extend((v as i16 as u16).to_le_bytes());
        }
        for v in small {
            b.push(v as i16 as u8);
        }
        self.send(&b)?;
        std::thread::sleep(Duration::from_millis(10));
        self.ack()
    }

    /// Sine wave on WG (5 Hz … 5 kHz); 0 switches it off. Returns the frequency actually set.
    pub fn set_sine(&mut self, freq: f64) -> Result<f64> {
        if freq < 0.1 {
            self.send(&[WAVEGEN, SET_SINE1, 0x80, 0, 0])?;
            self.ack()?;
            self.outputs.insert("WG".into(), 0.0);
            return Ok(0.0);
        }
        let (highres, table) = if freq < 1100.0 { (1u8, 512.0) } else { (0u8, 32.0) };
        let p = [1.0, 8.0, 64.0, 256.0];
        let mut prescaler = 0;
        let mut wavelength = 0.0;
        while prescaler <= 3 {
            wavelength = round_even(64e6 / freq / p[prescaler] / table);
            if wavelength < 65525.0 {
                break;
            }
            prescaler += 1;
        }
        if prescaler == 4 || wavelength < 1.0 {
            bail!("{freq} Hz is outside what WG can make");
        }
        let mut b = vec![WAVEGEN, SET_SINE1, highres | ((prescaler as u8) << 1)];
        b.extend(Self::int(wavelength as usize - 1));
        self.send(&b)?;
        self.ack()?;
        let actual = 64e6 / p[prescaler] / table / wavelength;
        self.outputs.insert("WG".into(), actual);
        Ok(actual)
    }

    /// WG amplitude: 0 = 80 mV, 1 = 1 V, 2 = 3 V.
    pub fn set_sine_amp(&mut self, level: u8) -> Result<()> {
        self.send(&[WAVEGEN, SET_SINE_AMP, level.min(2)])?;
        self.ack()?;
        self.outputs.insert("WG_AMP".into(), level.min(2) as f64);
        Ok(())
    }

    /// Square wave on SQ1 (4 Hz … 10 MHz, duty in %); 0 switches it off.
    pub fn set_sqr1(&mut self, freq: f64, duty: f64) -> Result<f64> {
        if freq <= 0.0 {
            self.set_state(None, None, Some(false))?;
            self.outputs.insert("SQ1".into(), 0.0);
            return Ok(0.0);
        }
        let freq = freq.clamp(4.0, 10e6);
        let p = [1.0, 8.0, 64.0, 256.0];
        let mut prescaler = 0;
        let mut wavelength = 0.0;
        while prescaler <= 3 {
            wavelength = (64e6 / freq / p[prescaler]).trunc();
            if wavelength < 65525.0 {
                break;
            }
            prescaler += 1;
        }
        if prescaler == 4 || wavelength == 0.0 {
            bail!("{freq} Hz is outside what SQ1 can make");
        }
        let high = wavelength * duty.clamp(0.0, 100.0) / 100.0;
        let mut b = vec![WAVEGEN, SET_SQR1];
        b.extend(Self::int(round_even(wavelength) as usize));
        b.extend(Self::int(round_even(high) as usize));
        b.push(prescaler as u8);
        self.send(&b)?;
        self.ack()?;
        let actual = 64e6 / wavelength / p[prescaler];
        self.outputs.insert("SQ1".into(), actual);
        Ok(actual)
    }

    /// OD1 (0/5 V), the constant current source and SQ1 as plain outputs.
    pub fn set_state(&mut self, od1: Option<bool>, ccs: Option<bool>, sqr1: Option<bool>) -> Result<()> {
        let mut data = 0u8;
        if let Some(v) = od1 {
            data |= 0x10 | u8::from(v);
            self.outputs.insert("OD1".into(), if v { 1.0 } else { 0.0 });
        }
        if let Some(v) = ccs {
            data |= 0x20 | if v { 2 } else { 0 };
            self.outputs.insert("CCS".into(), if v { 1.0 } else { 0.0 });
        }
        if let Some(v) = sqr1 {
            data |= 0x40 | if v { 4 } else { 0 };
        }
        self.send(&[DOUT, SET_STATE, data])?;
        self.ack()
    }

    // ------------------------------------------------------------ oscilloscope

    /// Captures 1, 2 or 4 channels (the first one chosen; then A2, A3, MIC), `samples` points
    /// `tg` microseconds apart, optionally waiting for the first channel to rise through a level.
    /// Returns the time of each sample (ms) and the traces in volts.
    pub fn capture(&mut self, first: &str, num: usize, samples: usize, tg: f64, trigger: Option<f64>, free: bool) -> Result<(Vec<f64>, Vec<(String, Vec<f64>)>)> {
        let num = match num {
            0 | 1 => 1,
            2 => 2,
            _ => 4,
        };
        let (chosa, ..) = channel(first).ok_or_else(|| anyhow!("ExpEYES has no input {first}"))?;
        let samples = samples.clamp(10, MAX_SAMPLES / num);
        let mut tg = (tg * 8.0).trunc() / 8.0;
        let min = if num == 1 { 1.5 } else { 1.75 };
        if tg < min {
            tg = min;
        }
        let names: Vec<String> = match num {
            1 => vec![first.into()],
            2 => vec![first.into(), "A2".into()],
            _ => vec![first.into(), "A2".into(), "A3".into(), "MIC".into()],
        };
        let t: Vec<f64> = (0..samples).map(|i| i as f64 * tg / 1000.0).collect();
        if let Some(sim) = &self.sim {
            let traces = names.iter().map(|n| (n.clone(), (0..samples).map(|i| sim.at(n, i as f64 * tg * 1e-6, &self.outputs)).collect())).collect();
            return Ok((t, traces));
        }
        if let Some(level) = trigger {
            let code = self.code10(first, level) as usize;
            let mut b = vec![ADC, CONFIGURE_TRIGGER, 1];
            b.extend(Self::int(code));
            self.send(&b)?;
            self.ack()?;
        }
        if self.version_number <= 2.0 && num == 4 {
            // Firmware 2.0 needs this before a four-channel capture (as in eyes17).
            self.send(&[2, 4, chosa, 2, 0, 14, 0])?;
            let _ = self.read(1, Duration::from_millis(200));
        }
        let mut b = vec![ADC, [CAPTURE_ONE, CAPTURE_TWO, 0, CAPTURE_FOUR][num - 1], chosa | if free { 0 } else { 0x80 }];
        b.extend(Self::int(samples));
        b.extend(Self::int((tg * 8.0) as usize));
        self.send(&b)?;
        self.ack()?;
        std::thread::sleep(Duration::from_secs_f64(1e-6 * samples as f64 * tg + 0.01));
        let start = Instant::now();
        loop {
            self.send(&[ADC, GET_CAPTURE_STATUS])?;
            let d = self.read(3, Duration::from_secs(1))?;
            self.ack()?;
            if d[0] & 1 == 1 {
                break;
            }
            if start.elapsed() > Duration::from_secs(3) {
                bail!("the oscilloscope did not finish");
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let mut traces = Vec::new();
        for (ci, name) in names.iter().enumerate() {
            let mut raw = Vec::with_capacity(samples);
            let mut offset = 0;
            while offset < samples {
                let n = DATA_SPLITTING.min(samples - offset);
                let mut b = vec![ADC, GET_CAPTURE_CHANNEL, ci as u8];
                b.extend(Self::int(n));
                b.extend(Self::int(offset));
                self.send(&b)?;
                let d = self.read(n * 2, Duration::from_secs(1))?;
                self.ack()?;
                raw.extend(d.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]]) as f64));
                offset += n;
            }
            traces.push((name.clone(), raw.iter().map(|r| self.cal10(name, *r)).collect()));
        }
        Ok((t, traces))
    }

    /// The scope range (±volts) for A1 or A2.
    pub fn set_range(&mut self, ch: &str, volts: f64) -> Result<()> {
        let g = RANGES.iter().rev().find(|(v, _)| *v >= volts).map(|(_, g)| *g as usize).unwrap_or(0);
        self.set_gain(ch, g, false)
    }

    /// A reading by name: a voltage (A1…SEN), "IN2" (frequency, Hz), "IN2_STATE", "RES" (SEN ohms).
    pub fn reading(&mut self, what: &str) -> Result<f64> {
        match what {
            "IN2" | "FREQ" => self.frequency(0.25),
            "IN2_STATE" => Ok(if self.in2()? { 1.0 } else { 0.0 }),
            "RES" | "SEN_OHM" => self.resistance(),
            ch => self.voltage(ch),
        }
    }

    /// An output by name: PV1, PV2 (volts), WG, SQ1 (Hz), WG_AMP (0–2), OD1, CCS (0/1).
    pub fn output(&mut self, what: &str, v: f64) -> Result<f64> {
        match what {
            "PV1" => self.set_pv(1, v),
            "PV2" => self.set_pv(2, v),
            "WG" => self.set_sine(v),
            "WG_AMP" => self.set_sine_amp(v.round().clamp(0.0, 2.0) as u8).map(|_| v),
            "SQ1" => self.set_sqr1(v, 50.0),
            "OD1" => self.set_state(Some(v != 0.0), None, None).map(|_| v),
            "CCS" => self.set_state(None, Some(v != 0.0), None).map(|_| v),
            other => bail!("ExpEYES has no output {other}"),
        }
    }

    pub fn reset(&mut self) {
        let _ = self.set_pv(1, 0.0);
        let _ = self.set_pv(2, 0.0);
        let _ = self.set_state(Some(false), Some(false), None);
    }

    fn simulated() -> Eyes {
        let mut e = Eyes { link: Box::new(NoLink), port: "sim".into(), version: "SJ-sim".into(), version_number: 3.0, gains: HashMap::new(), cal: Calibration { resistance_scaling: 1.0, ..Default::default() }, calibrated: false, outputs: HashMap::new(), sim: Some(Sim::default()) };
        e.outputs.insert("WG".into(), 1000.0);
        e.outputs.insert("WG_AMP".into(), 2.0);
        e.outputs.insert("SQ1".into(), 0.0);
        e
    }
}

struct NoLink;

impl Link for NoLink {
    fn write_all(&mut self, _b: &[u8]) -> std::io::Result<()> {
        Ok(())
    }
    fn read_exact_timeout(&mut self, n: usize, _t: Duration) -> Result<Vec<u8>> {
        Ok(vec![1; n])
    }
    fn read_line(&mut self, _t: Duration) -> Result<Vec<u8>> {
        Ok(b"SJ-sim?\n".to_vec())
    }
    fn clear(&mut self) {}
}

/// A pretend ExpEYES: WG is wired to A1, SQ1 to A2 and IN2, PV1 to A3; SEN sees 1 kΩ.
#[derive(Default)]
struct Sim {
    started: Option<Instant>,
}

impl Sim {
    fn feed(&mut self, _b: &[u8]) {
        self.started.get_or_insert_with(Instant::now);
    }
    fn now(&self) -> f64 {
        self.started.map(|s| s.elapsed().as_secs_f64()).unwrap_or(0.0)
    }
    fn at(&self, ch: &str, t: f64, out: &HashMap<String, f64>) -> f64 {
        let o = |k: &str| out.get(k).copied().unwrap_or(0.0);
        let t = t + self.now();
        match ch {
            "A1" => {
                let amp = [0.08, 1.0, 3.0][o("WG_AMP").clamp(0.0, 2.0) as usize];
                if o("WG") > 0.0 {
                    amp * (2.0 * std::f64::consts::PI * o("WG") * t).sin()
                } else {
                    0.0
                }
            }
            "A2" | "IN2" => {
                let f = o("SQ1");
                if f > 0.0 {
                    if (t * f).fract() < 0.5 { 5.0 } else { 0.0 }
                } else {
                    0.0
                }
            }
            "A3" => o("PV1").clamp(-3.3, 3.3),
            "MIC" => 0.02 * (2.0 * std::f64::consts::PI * 440.0 * t).sin(),
            "SEN" => 3.3 * 1000.0 / (1000.0 + 5100.0),
            "IN1" => o("PV2").clamp(0.0, 3.3),
            _ => 0.0,
        }
    }
    fn voltage(&self, ch: &str, out: HashMap<String, f64>) -> f64 {
        if ch == "A1" || ch == "MIC" {
            // A voltmeter shows the average of an AC signal.
            return 0.0;
        }
        self.at(ch, 0.0, &out)
    }
    fn frequency(&self, out: &HashMap<String, f64>) -> f64 {
        out.get("SQ1").copied().unwrap_or(0.0)
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

fn split<'a>(mut hay: &'a [u8], sep: &[u8]) -> Vec<&'a [u8]> {
    let mut out = Vec::new();
    while let Some(i) = find(hay, sep) {
        out.push(&hay[..i]);
        hay = &hay[i + sep.len()..];
    }
    out.push(hay);
    out
}

// ---------------------------------------------------------------- shared devices

type Shared = Arc<Mutex<Eyes>>;

fn devices() -> &'static Mutex<HashMap<String, Shared>> {
    static D: OnceLock<Mutex<HashMap<String, Shared>>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The ExpEYES on a port, opened once and shared (exhibit devices, circuits, scope layers).
pub fn device(port: &str) -> Result<Shared> {
    if let Some(d) = devices().lock().get(port) {
        return Ok(d.clone());
    }
    let d = Arc::new(Mutex::new(Eyes::open(port)?));
    devices().lock().insert(port.to_string(), d.clone());
    Ok(d)
}

/// Forgets a device after an error, so the next use reconnects.
pub fn forget(port: &str) {
    devices().lock().remove(port);
}

/// Runs `f` on the device, reconnecting once if the link broke.
pub fn with<T>(port: &str, f: impl Fn(&mut Eyes) -> Result<T>) -> Result<T> {
    let d = device(port)?;
    let r = f(&mut d.lock());
    if r.is_err() && port != "sim" {
        forget(port);
        let d = device(port)?;
        return f(&mut d.lock());
    }
    r
}

/// Serial ports that look like an ExpEYES (MCP2200, CH340 or FT232 USB serial).
pub fn ports() -> Vec<Value> {
    let mut out: Vec<Value> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| {
            let likely = match &p.port_type {
                serialport::SerialPortType::UsbPort(u) => matches!((u.vid, u.pid), (0x04d8, 0x00df) | (0x1a86, 0x7523) | (0x0403, 0x6001)),
                _ => false,
            };
            json!({ "port": p.port_name, "likely": likely })
        })
        .collect();
    out.push(json!({ "port": "sim", "likely": false, "label": "Simulated ExpEYES" }));
    out
}

// ---------------------------------------------------------------- API

pub fn routes() -> Router<CoreRef> {
    Router::new()
        .route("/api/expeyes/ports", get(ports_api))
        .route("/api/expeyes/info", post(info_api))
        .route("/api/expeyes/read", post(read_api))
        .route("/api/expeyes/set", post(set_api))
        .route("/api/expeyes/capture", post(capture_api))
}

async fn ports_api() -> ApiResult {
    Ok(Json(json!({ "ports": tokio::task::spawn_blocking(ports).await.unwrap_or_default() })))
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| anyhow!("{e}"))?
}

async fn info_api(Json(b): Json<Value>) -> ApiResult {
    let port = s(&b, "port").to_string();
    let v = blocking(move || with(&port, |e| Ok(json!({ "version": e.version, "calibrated": e.calibrated, "outputs": e.outputs })))).await?;
    Ok(Json(v))
}

async fn read_api(Json(b): Json<Value>) -> ApiResult {
    let port = s(&b, "port").to_string();
    let what: Vec<String> = util::arr(&b, "channels").iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
    let v = blocking(move || {
        with(&port, |e| {
            let mut out = serde_json::Map::new();
            for w in &what {
                let x = e.reading(w)?;
                out.insert(w.clone(), if x.is_finite() { util::json_num(x) } else { Value::Null });
            }
            Ok(Value::Object(out))
        })
    })
    .await?;
    Ok(Json(json!({ "values": v })))
}

async fn set_api(Json(b): Json<Value>) -> ApiResult {
    let port = s(&b, "port").to_string();
    let set = b.get("set").and_then(Value::as_object).cloned().unwrap_or_default();
    let v = blocking(move || {
        with(&port, |e| {
            let mut out = serde_json::Map::new();
            for (k, v) in &set {
                let x = e.output(k, v.as_f64().unwrap_or(0.0))?;
                out.insert(k.clone(), util::json_num(x));
            }
            Ok(Value::Object(out))
        })
    })
    .await?;
    Ok(Json(json!({ "set": v })))
}

/// The port of an ExpEYES in the exhibit's hardware list, as set for this computer.
fn device_port(core: &CoreRef, device: &str) -> String {
    let site = core.site.read();
    let from_site = site.profile.get("devices").and_then(|d| d.get(device)).map(|d| s(d, "port").to_string()).unwrap_or_default();
    if !from_site.is_empty() {
        return from_site;
    }
    drop(site);
    core.exhibit.read().as_ref().and_then(|l| util::arr(&l.doc, "devices").iter().find(|d| s(d, "id") == device).map(|d| d.get("settings").map(|st| s(st, "port").to_string()).unwrap_or_default())).unwrap_or_default()
}

async fn capture_api(State(core): State<CoreRef>, Json(b): Json<Value>) -> ApiResult {
    let port = if s(&b, "device").is_empty() { s(&b, "port").to_string() } else { device_port(&core, s(&b, "device")) };
    if port.is_empty() {
        return Err(anyhow!("set the ExpEYES port for this computer in Hardware (or “sim”)").into());
    }
    let first = if s(&b, "first").is_empty() { "A1".to_string() } else { s(&b, "first").to_string() };
    let num = b.get("channels").and_then(Value::as_u64).unwrap_or(1) as usize;
    let samples = b.get("samples").and_then(Value::as_u64).unwrap_or(500) as usize;
    let tg = b.get("tg").and_then(Value::as_f64).unwrap_or(10.0);
    let trigger = b.get("trigger").and_then(Value::as_f64);
    let free = b.get("free").and_then(Value::as_bool).unwrap_or(false);
    let ranges: Vec<(String, f64)> = b.get("ranges").and_then(Value::as_object).map(|o| o.iter().filter_map(|(k, v)| v.as_f64().map(|x| (k.clone(), x))).collect()).unwrap_or_default();
    let (t, traces) = blocking(move || {
        with(&port, |e| {
            for (ch, r) in &ranges {
                e.set_range(ch, *r)?;
            }
            e.capture(&first, num, samples, tg, trigger, free)
        })
    })
    .await?;
    let tr: serde_json::Map<String, Value> = traces.into_iter().map(|(k, v)| (k, json!(v.iter().map(|x| (x * 1000.0).round() / 1000.0).collect::<Vec<_>>()))).collect();
    Ok(Json(json!({ "t": t, "traces": tr })))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A device that records what it is sent and answers like the firmware.
    type Queue = Arc<Mutex<std::collections::VecDeque<u8>>>;

    struct Fake {
        sent: Arc<Mutex<Vec<u8>>>,
        replies: Queue,
    }

    impl Link for Fake {
        fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
            self.sent.lock().extend_from_slice(b);
            Ok(())
        }
        fn read_exact_timeout(&mut self, n: usize, _t: Duration) -> Result<Vec<u8>> {
            let mut q = self.replies.lock();
            Ok((0..n).map(|_| q.pop_front().unwrap_or(1)).collect())
        }
        fn read_line(&mut self, _t: Duration) -> Result<Vec<u8>> {
            Ok(b"SJ-3.0X\n".to_vec())
        }
        fn clear(&mut self) {}
    }

    fn fake() -> (Eyes, Arc<Mutex<Vec<u8>>>, Queue) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        // Acks for the init commands and empty flash pages (no calibration).
        let mut replies: std::collections::VecDeque<u8> = std::collections::VecDeque::new();
        replies.extend([1, 1, 1]);
        replies.extend(vec![0u8; 38]);
        replies.push_back(1);
        replies.extend(vec![0u8; 2048]);
        replies.push_back(1);
        let queue: Queue = Arc::new(Mutex::new(replies));
        let e = Eyes::with_link(Box::new(Fake { sent: sent.clone(), replies: queue.clone() }), "fake").unwrap();
        (e, sent, queue)
    }

    fn step(e: &mut Eyes, (sent, queue): (&Arc<Mutex<Vec<u8>>>, &Queue), replies: &[u8], f: impl FnOnce(&mut Eyes) -> f64) -> (Vec<u8>, f64) {
        sent.lock().clear();
        *queue.lock() = replies.iter().copied().collect();
        let r = f(e);
        (sent.lock().clone(), r)
    }

    /// Expected bytes worked out by hand from eyes17 (set_pv1, set_pv2, set_sine, set_sqr1,
    /// set_state, get_voltage, get_freq, capture_traces, configure_trigger).
    #[test]
    fn talks_like_eyes17() {
        let (mut e, sent, queue) = fake();
        let io = (&sent, &queue);
        assert_eq!(e.version, "SJ-3.0");
        let init = sent.lock().clone();
        assert_eq!(&init[..2], &[COMMON, GET_VERSION]);
        assert_eq!(&init[2..10], &[ADC, SET_PGA_GAIN, 1, 0, ADC, SET_PGA_GAIN, 2, 0]);
        assert_eq!(&init[10..12], &[WAVEGEN, LOAD_WAVEFORM1]);
        // Sine table: 512 16-bit codes (0…485) then 32 bytes (0…60), peak at a quarter period.
        assert_eq!(u16::from_le_bytes([init[12 + 128 * 2], init[13 + 128 * 2]]), 485);
        assert_eq!(u16::from_le_bytes([init[12 + 384 * 2], init[13 + 384 * 2]]), 0);
        assert_eq!(init[12 + 1024 + 8], 60);
        let u16b = |v: u16| v.to_le_bytes().to_vec();
        let (b, v) = step(&mut e, io, &[], |e| e.set_pv(1, 2.5).unwrap());
        assert_eq!(b, [vec![DAC, SET_DAC], u16b(3071)].concat());
        assert!((v - 2.4994).abs() < 1e-3);
        let (b, _) = step(&mut e, io, &[], |e| e.set_pv(2, -1.2).unwrap());
        assert_eq!(b, [vec![DAC, SET_DAC], u16b(0x8000 | 1303)].concat());
        let (b, f) = step(&mut e, io, &[], |e| e.set_sine(500.0).unwrap());
        assert_eq!(b, vec![WAVEGEN, SET_SINE1, 1, 249, 0]);
        assert_eq!(f, 500.0);
        let (b, f) = step(&mut e, io, &[], |e| e.set_sine(3000.0).unwrap());
        assert_eq!(b, [vec![WAVEGEN, SET_SINE1, 0], u16b(666)].concat());
        assert!((f - 2998.5).abs() < 0.1);
        let (b, _) = step(&mut e, io, &[], |e| e.set_sqr1(10.0, 25.0).unwrap());
        assert_eq!(b, [vec![WAVEGEN, SET_SQR1], u16b(25000), u16b(6250), vec![3]].concat());
        let (b, _) = step(&mut e, io, &[], |e| {
            e.set_state(Some(true), None, None).unwrap();
            e.set_state(None, Some(true), None).unwrap();
            0.0
        });
        assert_eq!(b, vec![DOUT, SET_STATE, 0x11, DOUT, SET_STATE, 0x22]);
        let (b, v) = step(&mut e, io, &[&u16b(32760)[..], &[1]].concat(), |e| e.voltage("A3").unwrap());
        assert_eq!(b, vec![ADC, GET_VOLTAGE_SUMMED, 1]);
        assert!(v.abs() < 1e-9);
        // A1 picks the 16x range for −0.42 V, reads again, and goes back to 1x.
        let replies = [&u16b(2100 * 16)[..], &[1, 1], &u16b(2500 * 16)[..], &[1, 1]].concat();
        let (b, v) = step(&mut e, io, &replies, |e| e.voltage("A1").unwrap());
        assert_eq!(b, vec![ADC, GET_VOLTAGE_SUMMED, 3, ADC, SET_PGA_GAIN, 1, 6, ADC, GET_VOLTAGE_SUMMED, 3, ADC, SET_PGA_GAIN, 1, 0]);
        assert!((v + 0.22791).abs() < 1e-4, "{v}");
        let replies = [vec![0u8], 1000u32.to_le_bytes().to_vec(), 257000u32.to_le_bytes().to_vec(), vec![1]].concat();
        let (b, f) = step(&mut e, io, &replies, |e| e.frequency(0.25).unwrap());
        assert_eq!(b, vec![COMMON, GET_FREQUENCY, 244, 0, 0]);
        assert_eq!(f, 1000.0);
        let data: Vec<u8> = (0..200u16).flat_map(|i| (i * 5).to_le_bytes()).collect();
        // ack, capture status (done, 200 samples) and its ack, the data and its ack.
        let replies = [vec![1u8, 1u8], u16b(200), vec![1], data, vec![1]].concat();
        let (b, _) = step(&mut e, io, &replies, |e| {
            let (t, tr) = e.capture("A1", 1, 200, 10.0, None, false).unwrap();
            assert_eq!(t[1], 0.01);
            assert!((tr[0].1[100] - (16.5 - 33.0 * 500.0 / 1023.0)).abs() < 1e-9);
            0.0
        });
        assert_eq!(b, [vec![ADC, CAPTURE_ONE, 0x83], u16b(200), u16b(80), vec![ADC, GET_CAPTURE_STATUS, ADC, GET_CAPTURE_CHANNEL, 0], u16b(200), u16b(0)].concat());
        let (b, _) = step(&mut e, io, &[], |e| {
            e.capture("A1", 1, 50, 10.0, Some(1.0), false).unwrap();
            0.0
        });
        assert_eq!(&b[..5], &[ADC, CONFIGURE_TRIGGER, 1, 0xE0, 0x01]);
    }

    #[test]
    fn wave_and_square_numbers() {
        let (mut e, sent, _) = fake();
        sent.lock().clear();
        assert!((e.set_sqr1(1000.0, 50.0).unwrap() - 1000.0).abs() < 1.0);
        assert_eq!(*sent.lock(), vec![WAVEGEN, SET_SQR1, 0x00, 0xFA, 0x00, 0x7D, 0]);
        assert_eq!(round_even(2.5), 2.0);
        assert_eq!(round_even(3.5), 4.0);
        assert_eq!(round_even(-2.5), -2.0);
    }

    #[test]
    fn simulated_device() {
        let mut e = Eyes::open("sim").unwrap();
        e.set_pv(1, 2.0).unwrap();
        assert!((e.voltage("A3").unwrap() - 2.0).abs() < 0.02);
        e.set_sqr1(100.0, 50.0).unwrap();
        assert_eq!(e.frequency(0.2).unwrap(), 100.0);
        let (t, traces) = e.capture("A1", 2, 200, 10.0, None, false).unwrap();
        assert_eq!(t.len(), 200);
        assert_eq!(traces.len(), 2);
        assert!(traces[0].1.iter().cloned().fold(0.0, f64::max) > 2.5);
        assert!(e.resistance().unwrap() > 900.0 && e.resistance().unwrap() < 1100.0);
    }
}
