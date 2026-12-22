//! Where a circuit program's pin commands go: nowhere (the simulator draws them), to a board over
//! USB running the live firmware (`firmware/ExhibitLive`, or `exhibit_live.py` on MicroPython), or
//! to the Raspberry Pi's own GPIO header.

use super::vm::{Cmd, Mirror};
use anyhow::{anyhow, bail, Result};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::time::{Duration, Instant};

pub trait Backend: Send {
    fn send(&mut self, c: &Cmd) -> Result<()>;
    /// Reads what the board reports into the mirror; returns notes for the circuit's log.
    fn poll(&mut self, hw: &mut Mirror) -> Result<Vec<String>>;
    fn close(&mut self);
}

/// The simulator: the designer shows the mirror and sends the inputs.
pub struct Virtual;

impl Backend for Virtual {
    fn send(&mut self, _c: &Cmd) -> Result<()> {
        Ok(())
    }
    fn poll(&mut self, _hw: &mut Mirror) -> Result<Vec<String>> {
        Ok(Vec::new())
    }
    fn close(&mut self) {}
}

/// Lines of the live protocol for a command (see firmware/ExhibitLive/ExhibitLive.ino).
pub fn live_lines(c: &Cmd) -> Vec<String> {
    if let Cmd::Show(n, px) = c {
        // Short lines keep the board's line buffer small: X <pin> <first pixel> <rrggbb…>, then Y.
        let mut out: Vec<String> = px.chunks(32).enumerate().map(|(i, ch)| format!("X {n} {} {}", i * 32, ch.iter().map(|c| format!("{c:06x}")).collect::<String>())).collect();
        out.push(format!("Y {n}"));
        return out;
    }
    vec![live_line(c)]
}

fn live_line(c: &Cmd) -> String {
    match c {
        Cmd::Mode(n, m) => format!("M {n} {}", match *m { "out" => "o", "pullup" => "u", "adc" => "a", _ => "i" }),
        Cmd::Dw(n, v) => format!("W {n} {}", u8::from(*v)),
        Cmd::Pw(n, pct) => format!("P {n} {}", (pct * 255.0 / 100.0).round() as u32),
        Cmd::Sv(n, a) => format!("S {n} {}", a.round() as i64),
        Cmd::Tn(n, f, ms) => format!("T {n} {} {}", f.round() as i64, ms.round() as i64),
        Cmd::Nt(n) => format!("t {n}"),
        Cmd::Neo(n, count) => format!("N {n} {count}"),
        Cmd::Show(n, _) => format!("Y {n}"),
        Cmd::Lcd(a, sda, scl) => format!("L {a} {sda} {scl}"),
        Cmd::LcdText(a, row, text) => format!("l {a} {row} {}", text.replace(['\n', '\r'], " ")),
        Cmd::LcdClear(a) => format!("C {a}"),
        Cmd::Seg(clk, dio) => format!("G {clk} {dio}"),
        Cmd::SegText(clk, text) => format!("g {clk} {}", text.replace(' ', "_")),
        Cmd::Us(t, e) => format!("U {t} {e}"),
        Cmd::Dht(n, k) => format!("H {n} {k}"),
        Cmd::Ee(..) | Cmd::EeIn(..) => String::new(),
        Cmd::Reset => "R".into(),
    }
}

/// Applies one report line from the live firmware to the mirror.
pub fn live_report(line: &str, by_num: &HashMap<i64, String>, hw: &mut Mirror) -> Option<String> {
    let mut it = line.split_whitespace();
    let kind = it.next()?;
    let num: Option<i64> = it.next().and_then(|n| n.parse().ok());
    let id = num.and_then(|n| by_num.get(&n)).cloned();
    let mut val = || it.next().and_then(|v| v.parse::<f64>().ok());
    match (kind, id) {
        ("d", Some(id)) => {
            hw.din.insert(id, val()?);
        }
        ("a", Some(id)) => {
            hw.ain.insert(id, val()?);
        }
        ("u", Some(id)) => {
            hw.dev.insert(format!("us:{id}"), val()?);
        }
        ("h", Some(id)) => {
            let t = val()?;
            let h = val()?;
            hw.dev.insert(format!("dht:{id}:t"), t);
            hw.dev.insert(format!("dht:{id}:h"), h);
        }
        ("err", _) => return Some(format!("board: {}", line.trim_start_matches("err").trim())),
        _ => return None,
    }
    hw.rev += 1;
    None
}

/// A board over USB with the live firmware.
pub struct SerialBoard {
    port: Box<dyn serialport::SerialPort>,
    buf: Vec<u8>,
    by_num: HashMap<i64, String>,
    name: String,
}

impl SerialBoard {
    /// Opens the port and waits for the firmware's hello (boards restart when the port opens).
    pub fn open(name: &str, by_num: HashMap<i64, String>) -> Result<SerialBoard> {
        if name.is_empty() {
            bail!("choose the board's USB port");
        }
        let port = serialport::new(name, 115_200).timeout(Duration::from_millis(5)).open().map_err(|e| anyhow!("cannot open {name}: {e}"))?;
        let mut b = SerialBoard { port, buf: Vec::new(), by_num, name: name.to_string() };
        let started = Instant::now();
        let mut asked = Instant::now() - Duration::from_secs(1);
        while started.elapsed() < Duration::from_millis(4500) {
            if asked.elapsed() > Duration::from_millis(400) {
                asked = Instant::now();
                let _ = b.port.write_all(b"\n?\n");
            }
            for line in b.lines()? {
                if line.starts_with("ExhibitLive") {
                    return Ok(b);
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        bail!("the board on {name} does not answer: upload the live-test firmware first (Prepare board)")
    }

    fn lines(&mut self) -> Result<Vec<String>> {
        let mut chunk = [0u8; 512];
        loop {
            match self.port.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => self.buf.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut || e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(e) => bail!("{} disconnected: {e}", self.name),
            }
            if self.buf.len() > 64 * 1024 {
                self.buf.clear();
            }
        }
        let mut out = Vec::new();
        while let Some(i) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=i).collect();
            let s = String::from_utf8_lossy(&line).trim().to_string();
            if !s.is_empty() {
                out.push(s);
            }
        }
        Ok(out)
    }
}

impl Backend for SerialBoard {
    fn send(&mut self, c: &Cmd) -> Result<()> {
        if matches!(c, Cmd::Ee(..) | Cmd::EeIn(..)) {
            bail!("ExpEYES blocks need the ExpEYES-17 board");
        }
        let mut text = live_lines(c).join("\n");
        text.push('\n');
        self.port.write_all(text.as_bytes()).map_err(|e| anyhow!("{} disconnected: {e}", self.name))
    }
    fn poll(&mut self, hw: &mut Mirror) -> Result<Vec<String>> {
        let mut notes = Vec::new();
        for line in self.lines()? {
            if let Some(n) = live_report(&line, &self.by_num, hw) {
                notes.push(n);
            }
        }
        Ok(notes)
    }
    fn close(&mut self) {
        let _ = self.port.write_all(b"R\n");
        let _ = self.port.flush();
    }
}

// ---------------------------------------------------------------- ExpEYES-17

/// An ExpEYES driven from here: outputs as the program sets them, inputs read in the background.
pub struct EyesBoard {
    port: String,
    inputs: std::sync::Arc<parking_lot::Mutex<Vec<String>>>,
    values: std::sync::Arc<parking_lot::Mutex<HashMap<String, f64>>>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    error: std::sync::Arc<parking_lot::Mutex<Option<String>>>,
}

impl EyesBoard {
    pub fn open(port: &str) -> Result<EyesBoard> {
        if port.is_empty() {
            bail!("choose the ExpEYES port (or “sim” for a simulated one)");
        }
        crate::expeyes::with(port, |e| Ok(e.version.clone()))?;
        let b = EyesBoard { port: port.into(), inputs: Default::default(), values: Default::default(), stop: Default::default(), error: Default::default() };
        let (port, inputs, values, stop, error) = (b.port.clone(), b.inputs.clone(), b.values.clone(), b.stop.clone(), b.error.clone());
        std::thread::Builder::new().name("expeyes poll".into()).spawn(move || {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                let list = inputs.lock().clone();
                for ch in list {
                    match crate::expeyes::with(&port, |e| e.reading(&ch)) {
                        Ok(v) => {
                            values.lock().insert(ch, if v.is_finite() { v } else { 1e9 });
                        }
                        Err(err) => {
                            *error.lock() = Some(err.to_string());
                            std::thread::sleep(Duration::from_millis(500));
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(60));
            }
        })?;
        Ok(b)
    }
    fn out(&self, name: &str, v: f64) -> Result<()> {
        crate::expeyes::with(&self.port, |e| e.output(name, v)).map(|_| ())
    }
}

impl Backend for EyesBoard {
    fn send(&mut self, c: &Cmd) -> Result<()> {
        match c {
            Cmd::Ee(name, v) => self.out(name, *v)?,
            Cmd::EeIn(ch) => {
                let mut l = self.inputs.lock();
                if !l.contains(ch) {
                    l.push(ch.clone());
                }
            }
            // Parts on OD1 (LEDs, relays), SQ1 (buzzers) and IN2 (buttons).
            Cmd::Dw(6, v) => self.out("OD1", if *v { 1.0 } else { 0.0 })?,
            Cmd::Dw(7, v) => self.out("CCS", if *v { 1.0 } else { 0.0 })?,
            Cmd::Dw(5, v) => crate::expeyes::with(&self.port, |e| e.set_state(None, None, Some(*v)))?,
            Cmd::Tn(5, f, _) => self.out("SQ1", *f)?,
            Cmd::Nt(5) => self.out("SQ1", 0.0)?,
            Cmd::Mode(15, _) => {
                let mut l = self.inputs.lock();
                if !l.iter().any(|x| x == "IN2_STATE") {
                    l.push("IN2_STATE".into());
                }
            }
            Cmd::Reset => {
                let _ = crate::expeyes::with(&self.port, |e| {
                    e.reset();
                    Ok(())
                });
            }
            Cmd::Mode(..) => {}
            other => bail!("ExpEYES cannot do that ({other:?}): use OD1 or SQ1 for parts, and the ExpEYES blocks"),
        }
        Ok(())
    }
    fn poll(&mut self, hw: &mut Mirror) -> Result<Vec<String>> {
        for (k, v) in self.values.lock().iter() {
            let key = format!("ee:{k}");
            if hw.dev.get(&key) != Some(v) {
                hw.dev.insert(key, *v);
                hw.rev += 1;
            }
            if k == "IN2_STATE" {
                hw.din.insert("IN2".into(), *v);
            }
        }
        Ok(self.error.lock().take().into_iter().collect())
    }
    fn close(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = crate::expeyes::with(&self.port, |e| {
            e.reset();
            Ok(())
        });
    }
}

// ---------------------------------------------------------------- Raspberry Pi GPIO

#[cfg(target_os = "linux")]
pub mod gpio {
    use super::*;
    use gpiocdev::line::{Bias, Value as LV};
    use gpiocdev::Request;
    use std::os::fd::AsRawFd;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::JoinHandle;

    fn find(num: i64) -> Result<(std::path::PathBuf, u32)> {
        let f = gpiocdev::find_named_line(&format!("GPIO{num}")).ok_or_else(|| anyhow!("GPIO{num} is not available on this computer (is it a Raspberry Pi?)"))?;
        Ok((f.chip, f.info.offset))
    }

    fn output(num: i64) -> Result<(Request, u32)> {
        let (chip, off) = find(num)?;
        let req = Request::builder().on_chip(chip).with_consumer("openexhibit").with_line(off).as_output(LV::Inactive).request().map_err(|e| anyhow!("GPIO{num}: {e}"))?;
        Ok((req, off))
    }

    fn set(req: &Request, off: u32, on: bool) {
        let _ = req.set_value(off, if on { LV::Active } else { LV::Inactive });
    }

    /// Software PWM, servo pulses or a square-wave tone on one pin, in its own thread.
    struct Soft {
        stop: Arc<AtomicBool>,
        level: Arc<AtomicU32>,
        handle: Option<JoinHandle<()>>,
    }

    #[derive(Clone, Copy, PartialEq)]
    enum SoftKind {
        Pwm,
        Servo,
        Tone,
    }

    impl Soft {
        fn start(num: i64, kind: SoftKind, level: u32) -> Result<Soft> {
            let (req, off) = output(num)?;
            let stop = Arc::new(AtomicBool::new(false));
            let lv = Arc::new(AtomicU32::new(level));
            let (s, l) = (stop.clone(), lv.clone());
            let handle = std::thread::Builder::new().name(format!("gpio{num}")).spawn(move || {
                let spin = |until: Instant| {
                    while Instant::now() < until {
                        if until.saturating_duration_since(Instant::now()) > Duration::from_micros(300) {
                            std::thread::sleep(Duration::from_micros(150));
                        } else {
                            std::hint::spin_loop();
                        }
                    }
                };
                while !s.load(Ordering::Relaxed) {
                    let v = l.load(Ordering::Relaxed);
                    let start = Instant::now();
                    match kind {
                        // 100 Hz; level is the duty in 1/1000.
                        SoftKind::Pwm => {
                            let period = Duration::from_millis(10);
                            let high = period * v.min(1000) / 1000;
                            if v > 0 {
                                set(&req, off, true);
                                spin(start + high);
                            }
                            if v < 1000 {
                                set(&req, off, false);
                            }
                            spin(start + period);
                        }
                        // 50 Hz; level is the angle in degrees.
                        SoftKind::Servo => {
                            let pulse = Duration::from_micros(500 + (v.min(180) as u64 * 2000) / 180);
                            set(&req, off, true);
                            spin(start + pulse);
                            set(&req, off, false);
                            spin(start + Duration::from_millis(20));
                        }
                        // Level is the frequency in Hz (0: silent).
                        SoftKind::Tone => {
                            if v == 0 {
                                set(&req, off, false);
                                std::thread::sleep(Duration::from_millis(5));
                                continue;
                            }
                            let half = Duration::from_micros(500_000 / v.max(1) as u64);
                            set(&req, off, true);
                            spin(start + half);
                            set(&req, off, false);
                            spin(start + half * 2);
                        }
                    }
                }
                set(&req, off, false);
            })?;
            Ok(Soft { stop, level: lv, handle: Some(handle) })
        }
    }

    impl Drop for Soft {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
        }
    }

    struct Ultrasonic {
        stop: Arc<AtomicBool>,
        cm: Arc<Mutex<f64>>,
    }

    impl Drop for Ultrasonic {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
        }
    }

    /// WS2812 pixels on SPI0 MOSI (GPIO10): every data bit becomes three SPI bits at 2.4 MHz.
    struct Spi(std::fs::File);

    impl Spi {
        fn open() -> Result<Spi> {
            let f = std::fs::OpenOptions::new().read(true).write(true).open("/dev/spidev0.0").map_err(|e| anyhow!("NeoPixels need SPI turned on (raspi-config → Interface options → SPI): {e}"))?;
            let speed: u32 = 2_400_000;
            let mode: u8 = 0;
            let bits: u8 = 8;
            // SPI_IOC_WR_MODE, SPI_IOC_WR_BITS_PER_WORD, SPI_IOC_WR_MAX_SPEED_HZ
            unsafe {
                libc::ioctl(f.as_raw_fd(), 0x4001_6b01, &mode);
                libc::ioctl(f.as_raw_fd(), 0x4001_6b03, &bits);
                libc::ioctl(f.as_raw_fd(), 0x4004_6b04, &speed);
            }
            Ok(Spi(f))
        }
        fn show(&mut self, px: &[u32]) -> Result<()> {
            let mut out = Vec::with_capacity(px.len() * 9 + 40);
            for c in px {
                let grb = ((c >> 8) & 0xFF) << 16 | ((c >> 16) & 0xFF) << 8 | (c & 0xFF);
                let mut bits: u128 = 0;
                for i in (0..24).rev() {
                    bits = (bits << 3) | if grb >> i & 1 == 1 { 0b110 } else { 0b100 };
                }
                for i in (0..9).rev() {
                    out.push((bits >> (i * 8)) as u8);
                }
            }
            out.extend_from_slice(&[0u8; 40]); // latch
            self.0.write_all(&out)?;
            Ok(())
        }
    }

    /// A 16×2 character display on a PCF8574 I2C backpack (/dev/i2c-1).
    struct Lcd(std::fs::File);

    impl Lcd {
        fn open(addr: u8) -> Result<Lcd> {
            let f = std::fs::OpenOptions::new().read(true).write(true).open("/dev/i2c-1").map_err(|e| anyhow!("the display needs I2C turned on (raspi-config → Interface options → I2C): {e}"))?;
            unsafe {
                libc::ioctl(f.as_raw_fd(), 0x0703, addr as libc::c_ulong);
            }
            let mut l = Lcd(f);
            std::thread::sleep(Duration::from_millis(50));
            for b in [0x30, 0x30, 0x30, 0x20] {
                l.nibble(b, 0)?;
                std::thread::sleep(Duration::from_millis(5));
            }
            for b in [0x28, 0x0C, 0x01, 0x06] {
                l.byte(b, 0)?;
            }
            std::thread::sleep(Duration::from_millis(2));
            Ok(l)
        }
        fn nibble(&mut self, v: u8, rs: u8) -> Result<()> {
            let v = (v & 0xF0) | rs | 0x08;
            self.0.write_all(&[v | 0x04])?;
            std::thread::sleep(Duration::from_micros(1));
            self.0.write_all(&[v])?;
            std::thread::sleep(Duration::from_micros(50));
            Ok(())
        }
        fn byte(&mut self, b: u8, rs: u8) -> Result<()> {
            self.nibble(b & 0xF0, rs)?;
            self.nibble(b << 4, rs)
        }
        fn text(&mut self, row: u8, text: &str) -> Result<()> {
            self.byte(0x80 | if row > 0 { 0x40 } else { 0 }, 0)?;
            let mut s: String = text.chars().filter(|c| c.is_ascii()).take(16).collect();
            while s.len() < 16 {
                s.push(' ');
            }
            for b in s.bytes() {
                self.byte(b, 1)?;
            }
            Ok(())
        }
        fn clear(&mut self) -> Result<()> {
            self.byte(0x01, 0)?;
            std::thread::sleep(Duration::from_millis(2));
            Ok(())
        }
    }

    /// A TM1637 4-digit display, bit-banged.
    struct Seg {
        clk: (Request, u32),
        dio: (Request, u32),
    }

    const SEGMENTS: [u8; 10] = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];

    pub fn seg_code(c: char) -> u8 {
        match c {
            '0'..='9' => SEGMENTS[c as usize - '0' as usize],
            '-' => 0x40,
            'A' | 'a' => 0x77,
            'b' | 'B' => 0x7c,
            'C' | 'c' => 0x39,
            'd' | 'D' => 0x5e,
            'E' | 'e' => 0x79,
            'F' | 'f' => 0x71,
            'H' | 'h' => 0x76,
            'L' | 'l' => 0x38,
            'o' | 'O' => 0x3f,
            'P' | 'p' => 0x73,
            'U' | 'u' => 0x3e,
            _ => 0,
        }
    }

    impl Seg {
        fn wait() {
            std::thread::sleep(Duration::from_micros(40));
        }
        fn start(&self) {
            set(&self.dio.0, self.dio.1, true);
            set(&self.clk.0, self.clk.1, true);
            Self::wait();
            set(&self.dio.0, self.dio.1, false);
            Self::wait();
        }
        fn stop(&self) {
            set(&self.clk.0, self.clk.1, false);
            set(&self.dio.0, self.dio.1, false);
            Self::wait();
            set(&self.clk.0, self.clk.1, true);
            Self::wait();
            set(&self.dio.0, self.dio.1, true);
            Self::wait();
        }
        fn write(&self, b: u8) {
            for i in 0..8 {
                set(&self.clk.0, self.clk.1, false);
                set(&self.dio.0, self.dio.1, b >> i & 1 == 1);
                Self::wait();
                set(&self.clk.0, self.clk.1, true);
                Self::wait();
            }
            // Acknowledge clock (the display pulls DIO low itself).
            set(&self.clk.0, self.clk.1, false);
            set(&self.dio.0, self.dio.1, false);
            Self::wait();
            set(&self.clk.0, self.clk.1, true);
            Self::wait();
            set(&self.clk.0, self.clk.1, false);
        }
        fn show(&self, text: &str) {
            let mut digits = [0u8; 4];
            let mut i = 0;
            for c in text.chars() {
                if c == '.' && i > 0 {
                    digits[i - 1] |= 0x80;
                    continue;
                }
                if i < 4 {
                    digits[i] = seg_code(c);
                    i += 1;
                }
            }
            self.start();
            self.write(0x40);
            self.stop();
            self.start();
            self.write(0xC0);
            for d in digits {
                self.write(d);
            }
            self.stop();
            self.start();
            self.write(0x8F);
            self.stop();
        }
    }

    pub struct PiGpio {
        outs: HashMap<i64, (Request, u32)>,
        ins: HashMap<i64, (Request, u32)>,
        soft: HashMap<i64, Soft>,
        soft_kind: HashMap<i64, SoftKind>,
        tone_until: HashMap<i64, Instant>,
        spi: Option<Spi>,
        lcd: HashMap<u8, Lcd>,
        seg: HashMap<i64, Seg>,
        us: HashMap<i64, Ultrasonic>,
        by_num: HashMap<i64, String>,
        notes: Vec<String>,
    }

    impl PiGpio {
        pub fn open(by_num: HashMap<i64, String>) -> Result<PiGpio> {
            find(17)?; // fails early on computers without a Raspberry Pi header
            Ok(PiGpio { outs: HashMap::new(), ins: HashMap::new(), soft: HashMap::new(), soft_kind: HashMap::new(), tone_until: HashMap::new(), spi: None, lcd: HashMap::new(), seg: HashMap::new(), us: HashMap::new(), by_num, notes: Vec::new() })
        }

        fn release(&mut self, n: i64) {
            self.outs.remove(&n);
            self.ins.remove(&n);
            self.soft.remove(&n);
            self.soft_kind.remove(&n);
        }

        fn soft(&mut self, n: i64, kind: SoftKind, level: u32) -> Result<()> {
            if self.soft_kind.get(&n) == Some(&kind) {
                if let Some(s) = self.soft.get(&n) {
                    s.level.store(level, Ordering::Relaxed);
                    return Ok(());
                }
            }
            self.release(n);
            self.soft.insert(n, Soft::start(n, kind, level)?);
            self.soft_kind.insert(n, kind);
            Ok(())
        }

        fn out(&mut self, n: i64, on: bool) -> Result<()> {
            if self.soft.contains_key(&n) {
                self.release(n);
            }
            if !self.outs.contains_key(&n) {
                self.ins.remove(&n);
                self.outs.insert(n, output(n)?);
            }
            let (req, off) = &self.outs[&n];
            set(req, *off, on);
            Ok(())
        }
    }

    impl Backend for PiGpio {
        fn send(&mut self, c: &Cmd) -> Result<()> {
            match c {
                Cmd::Reset => {
                    let pins: Vec<i64> = self.outs.keys().chain(self.soft.keys()).copied().collect();
                    for n in pins {
                        self.release(n);
                    }
                }
                Cmd::Mode(n, m) => match *m {
                    "out" => self.out(*n, false)?,
                    "in" | "pullup" => {
                        self.release(*n);
                        let (chip, off) = find(*n)?;
                        let mut b = Request::builder();
                        b.on_chip(chip).with_consumer("openexhibit").with_line(off).as_input();
                        if *m == "pullup" {
                            b.with_bias(Bias::PullUp);
                        }
                        self.ins.insert(*n, (b.request().map_err(|e| anyhow!("GPIO{n}: {e}"))?, off));
                    }
                    "adc" => bail!("a Raspberry Pi has no analogue inputs (use an Arduino or a Pico for dials and light sensors)"),
                    _ => {}
                },
                Cmd::Dw(n, v) => self.out(*n, *v)?,
                Cmd::Pw(n, pct) => {
                    let lvl = (pct * 10.0).round() as u32;
                    if lvl == 0 || lvl >= 1000 {
                        self.out(*n, lvl >= 1000)?;
                    } else {
                        self.soft(*n, SoftKind::Pwm, lvl)?;
                    }
                }
                Cmd::Sv(n, a) => self.soft(*n, SoftKind::Servo, a.round() as u32)?,
                Cmd::Tn(n, f, ms) => {
                    self.soft(*n, SoftKind::Tone, f.round() as u32)?;
                    if *ms > 0.0 {
                        self.tone_until.insert(*n, Instant::now() + Duration::from_millis(*ms as u64));
                    } else {
                        self.tone_until.remove(n);
                    }
                }
                Cmd::Nt(n) => {
                    if let Some(s) = self.soft.get(n) {
                        s.level.store(0, Ordering::Relaxed);
                    }
                }
                Cmd::Neo(n, _) => {
                    if *n != 10 {
                        bail!("on a Raspberry Pi, wire the NeoPixel data (DIN) to GPIO10 (SPI MOSI, header pin 19)");
                    }
                    self.spi = Some(Spi::open()?);
                }
                Cmd::Show(_, px) => {
                    if let Some(spi) = self.spi.as_mut() {
                        spi.show(px)?;
                    }
                }
                Cmd::Lcd(a, _, _) => {
                    self.lcd.insert(*a, Lcd::open(*a)?);
                }
                Cmd::LcdText(a, row, text) => {
                    if let Some(l) = self.lcd.get_mut(a) {
                        l.text(*row, text)?;
                    }
                }
                Cmd::LcdClear(a) => {
                    if let Some(l) = self.lcd.get_mut(a) {
                        l.clear()?;
                    }
                }
                Cmd::Seg(clk, dio) => {
                    self.release(*clk);
                    self.release(*dio);
                    let s = Seg { clk: output(*clk)?, dio: output(*dio)? };
                    s.show("    ");
                    self.seg.insert(*clk, s);
                }
                Cmd::SegText(clk, text) => {
                    if let Some(s) = self.seg.get(clk) {
                        s.show(text);
                    }
                }
                Cmd::Us(trig, echo) => {
                    self.release(*trig);
                    self.release(*echo);
                    let (t, toff) = output(*trig)?;
                    let (chip, eoff) = find(*echo)?;
                    let e = Request::builder().on_chip(chip).with_consumer("openexhibit").with_line(eoff).as_input().request().map_err(|e| anyhow!("GPIO{echo}: {e}"))?;
                    let stop = Arc::new(AtomicBool::new(false));
                    let cm = Arc::new(Mutex::new(400.0));
                    let (s, c) = (stop.clone(), cm.clone());
                    std::thread::spawn(move || {
                        while !s.load(Ordering::Relaxed) {
                            set(&t, toff, true);
                            let until = Instant::now() + Duration::from_micros(10);
                            while Instant::now() < until {}
                            set(&t, toff, false);
                            let deadline = Instant::now() + Duration::from_millis(30);
                            let high = |v: &Request| v.value(eoff).map(|x| x == LV::Active).unwrap_or(false);
                            while !high(&e) && Instant::now() < deadline {}
                            let rise = Instant::now();
                            while high(&e) && Instant::now() < deadline {}
                            if Instant::now() < deadline {
                                *c.lock().unwrap() = ((rise.elapsed().as_micros() as f64 / 58.0) * 10.0).round() / 10.0;
                            }
                            std::thread::sleep(Duration::from_millis(60));
                        }
                    });
                    self.us.insert(*trig, Ultrasonic { stop, cm });
                }
                Cmd::Dht(..) => bail!("temperature/humidity sensors need exact timing a Raspberry Pi cannot give from a program: use an Arduino, ESP32 or Pico"),
                Cmd::Ee(..) | Cmd::EeIn(..) => bail!("ExpEYES blocks need the ExpEYES-17 board"),
            }
            Ok(())
        }

        fn poll(&mut self, hw: &mut Mirror) -> Result<Vec<String>> {
            for (n, (req, off)) in &self.ins {
                if let (Some(id), Ok(v)) = (self.by_num.get(n), req.value(*off)) {
                    let v = if v == LV::Active { 1.0 } else { 0.0 };
                    if hw.din.get(id) != Some(&v) {
                        hw.din.insert(id.clone(), v);
                        hw.rev += 1;
                    }
                }
            }
            for (n, u) in &self.us {
                if let Some(id) = self.by_num.get(n) {
                    hw.dev.insert(format!("us:{id}"), *u.cm.lock().unwrap());
                }
            }
            let ended: Vec<i64> = self.tone_until.iter().filter(|(_, t)| Instant::now() >= **t).map(|(n, _)| *n).collect();
            for n in ended {
                self.tone_until.remove(&n);
                if let Some(s) = self.soft.get(&n) {
                    s.level.store(0, Ordering::Relaxed);
                }
            }
            Ok(std::mem::take(&mut self.notes))
        }

        fn close(&mut self) {
            let pins: Vec<i64> = self.outs.keys().chain(self.soft.keys()).chain(self.ins.keys()).copied().collect();
            for n in pins {
                self.release(n);
            }
            self.us.clear();
            if let Some(spi) = self.spi.as_mut() {
                let _ = spi.show(&[0; 300]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_protocol_lines() {
        assert_eq!(live_line(&Cmd::Pw(9, 50.0)), "P 9 128");
        assert_eq!(live_lines(&Cmd::Show(6, vec![0xff0000, 0x00ff00])), vec!["X 6 0 ff000000ff00", "Y 6"]);
        assert_eq!(live_lines(&Cmd::Show(6, vec![1; 40])).len(), 3);
        assert_eq!(live_line(&Cmd::SegText(2, "  42".into())), "g 2 __42");
        let mut hw = Mirror::default();
        let by: HashMap<i64, String> = [(2, "D2".to_string()), (14, "A0".to_string()), (7, "D7".to_string())].into();
        live_report("d 2 0", &by, &mut hw);
        live_report("a 14 512", &by, &mut hw);
        live_report("u 7 23.5", &by, &mut hw);
        assert_eq!(hw.din["D2"], 0.0);
        assert_eq!(hw.ain["A0"], 512.0);
        assert_eq!(hw.dev["us:D7"], 23.5);
        assert_eq!(live_report("err no such pin", &by, &mut hw).as_deref(), Some("board: no such pin"));
    }
}
