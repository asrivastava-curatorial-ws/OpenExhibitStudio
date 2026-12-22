//! Program runner for electronics exhibits. Studio compiles blocks, flows and sequences into a
//! program over board pins (see `src/circuits/lower.ts`); this runs it against a board: the
//! simulator's virtual pins, a board over USB with the live firmware, or the Raspberry Pi's GPIO.
//!
//! Scripts run side by side as small tasks: `wait` pauses only its own script, and an event
//! starts its script unless that script is still running. The code generated for uploading
//! (Arduino C++ and MicroPython) follows the same rules, so the simulator and the board agree.
//!
//! The runner does no input or output itself: it keeps a mirror of the board (what each pin was
//! told to do, what each input reads) and queues hardware commands, prints and events for its
//! caller, which makes it easy to test.

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};

/// Instructions a task may run in one tick before it lets the others run (a loop without waits).
const BUDGET: usize = 2000;

#[derive(Clone, Debug, PartialEq)]
pub enum V {
    N(f64),
    S(String),
}

impl V {
    pub fn num(&self) -> f64 {
        match self {
            V::N(n) => *n,
            V::S(s) => s.trim().parse().unwrap_or(0.0),
        }
    }
    pub fn text(&self) -> String {
        match self {
            V::N(n) => fmt_num(*n),
            V::S(s) => s.clone(),
        }
    }
    pub fn truthy(&self) -> bool {
        match self {
            V::N(n) => *n != 0.0,
            V::S(s) => !s.is_empty() && s != "0",
        }
    }
    pub fn from_json(v: &Value) -> V {
        match v {
            Value::Number(n) => V::N(n.as_f64().unwrap_or(0.0)),
            Value::Bool(b) => V::N(if *b { 1.0 } else { 0.0 }),
            Value::String(s) => V::S(s.clone()),
            _ => V::N(0.0),
        }
    }
    pub fn to_json(&self) -> Value {
        match self {
            V::N(n) => crate::util::json_num(*n),
            V::S(s) => Value::String(s.clone()),
        }
    }
}

/// Numbers as people write them: 3, 2.5, 0.25 (at most two decimals).
pub fn fmt_num(n: f64) -> String {
    if !n.is_finite() {
        return "0".into();
    }
    if (n - n.round()).abs() < 1e-9 {
        return format!("{}", n.round() as i64);
    }
    let s = format!("{n:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

#[derive(Debug, Clone)]
pub struct PinRef {
    pub sym: String,
    /// Board pin id (D9, GPIO17, GP15, LED).
    pub id: String,
    /// Arduino pin number or GPIO number (255: the on-board LED).
    pub num: i64,
}

#[derive(Debug, Clone)]
pub enum Expr {
    Lit(V),
    Var(usize),
    Msg,
    Millis,
    Dr(usize),
    Ar(usize),
    Us(usize),
    Dht(usize, bool),
    Bin(String, Box<Expr>, Box<Expr>),
    Not(Box<Expr>),
    Neg(Box<Expr>),
    Fn(String, Vec<Expr>),
    Rgb(Box<[Expr; 3]>),
    Hsv(Box<[Expr; 3]>),
    Join(Box<Expr>, Box<Expr>),
    /// Keyframes (time s, value, ease 0 step / 1 linear / 2 smooth), time, values are colours.
    Interp(Vec<(f64, f64, u8)>, Box<Expr>, bool),
    /// An ExpEYES reading (A1 … voltage, IN2 frequency, RES resistance).
    Eer(String),
}

#[derive(Debug, Clone)]
pub enum Hw {
    Dw(usize, Expr),
    Pw(usize, Expr),
    Sv(usize, Expr),
    Tn(usize, Expr, Option<Expr>),
    Nt(usize),
    Px(usize, Expr, Expr),
    Pf(usize, Expr),
    Ps(usize),
    Pb(usize, Expr),
    Rb(usize, Expr),
    Lt(u8, Expr, Expr),
    Lc(u8),
    St(usize, Expr),
    Sc(usize),
    /// An ExpEYES output (PV1, PV2, WG, SQ1, WG_AMP, OD1, CCS).
    Ee(String, Expr),
}

#[derive(Debug, Clone)]
pub enum Ins {
    Hw(Hw),
    Print(Expr),
    Emit(String, Expr),
    Set(usize, Expr),
    SetMsg(Expr),
    Store(usize, Expr),
    Wait(Expr),
    Jmp(usize),
    Jz(Expr, usize),
    /// Counts a repeat down: jumps out when the slot is used up.
    RepNext(usize, usize),
    /// For loops: (variable, slot holding the end, slot holding the step, exit).
    ForChk(usize, usize, usize, usize),
    ForInc(usize, usize),
    /// End of a forever loop: lets the other scripts run if this pass did not wait.
    Yield,
    Stop,
}

#[derive(Debug, Clone)]
pub enum Trig {
    Start,
    Every(f64),
    Rise(Expr, f64),
    Fall(Expr, f64),
    Above(Expr, f64, f64),
    Below(Expr, f64, f64),
    Change(Expr, f64),
    Message(String),
}

#[derive(Debug, Clone)]
pub struct Script {
    pub name: String,
    pub trig: Trig,
    pub code: Vec<Ins>,
    pub slots: usize,
}

#[derive(Debug, Clone)]
pub enum Conf {
    Mode(usize, &'static str),
    Servo(usize),
    Neo(usize, usize),
    Lcd(u8, usize, usize),
    Seg(usize, usize),
    Us(usize, usize),
    Dht(usize, u8),
    EeIn(String),
}

#[derive(Debug, Clone, Default)]
struct Task {
    running: bool,
    pc: usize,
    wake: f64,
    msg: Option<V>,
    slots: Vec<f64>,
    waited: bool,
}

#[derive(Debug, Clone, Default)]
struct TrigState {
    started: bool,
    last: Option<bool>,
    raw: bool,
    since: f64,
    armed: bool,
    lastv: Option<f64>,
    next: f64,
}

/// Commands for the board (pin numbers, as the live firmware and GPIO want them).
#[derive(Debug, Clone, PartialEq)]
pub enum Cmd {
    Mode(i64, &'static str),
    Dw(i64, bool),
    Pw(i64, f64),
    Sv(i64, f64),
    Tn(i64, f64, f64),
    Nt(i64),
    Neo(i64, usize),
    Show(i64, Vec<u32>),
    Lcd(u8, i64, i64),
    LcdText(u8, u8, String),
    LcdClear(u8),
    Seg(i64, i64),
    SegText(i64, String),
    Us(i64, i64),
    Dht(i64, u8),
    /// ExpEYES: set an output; read an input regularly.
    Ee(String, f64),
    EeIn(String),
    Reset,
}

#[derive(Debug, Clone)]
pub enum Out {
    Print(String),
    Emit(String, V),
    Cmd(Cmd),
    Error(String),
}

/// What a pin was told to do (by board pin id).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PinOut {
    pub mode: &'static str,
    pub v: f64,
    pub pwm: Option<f64>,
    pub servo: Option<f64>,
    pub tone: Option<f64>,
    pub tone_until: f64,
    /// Analogue outputs (ExpEYES PV1, PV2) in volts; wave outputs' frequency goes in `tone`.
    pub analog: Option<f64>,
}

/// The board as the program sees it: outputs as commanded, inputs as last read.
#[derive(Debug, Clone, Default)]
pub struct Mirror {
    pub pins: BTreeMap<String, PinOut>,
    pub neo: BTreeMap<String, Vec<u32>>,
    neo_buf: BTreeMap<String, (Vec<u32>, f64)>,
    pub lcd: BTreeMap<u8, Vec<String>>,
    pub seg: BTreeMap<String, String>,
    /// Digital input levels and analogue readings (0–1023) by board pin id.
    pub din: HashMap<String, f64>,
    pub ain: HashMap<String, f64>,
    /// Sensor devices: `us:<trig pin>` centimetres, `dht:<pin>:t` / `dht:<pin>:h`.
    pub dev: HashMap<String, f64>,
    pub rev: u64,
}

impl Mirror {
    pub fn snapshot(&self) -> Value {
        let pins: serde_json::Map<String, Value> = self
            .pins
            .iter()
            .map(|(k, p)| {
                let mut o = json!({ "m": p.mode, "v": p.v });
                if let Some(x) = p.pwm {
                    o["p"] = json!(x);
                }
                if let Some(x) = p.servo {
                    o["s"] = json!(x);
                }
                if let Some(x) = p.tone {
                    o["f"] = json!(x);
                }
                if let Some(x) = p.analog {
                    o["a"] = json!(x);
                }
                (k.clone(), o)
            })
            .collect();
        let neo: serde_json::Map<String, Value> = self.neo.iter().map(|(k, px)| (k.clone(), Value::String(px.iter().map(|c| format!("{c:06x}")).collect()))).collect();
        let lcd: serde_json::Map<String, Value> = self.lcd.iter().map(|(k, l)| (k.to_string(), json!(l))).collect();
        json!({ "pins": pins, "neo": neo, "lcd": lcd, "seg": self.seg, "din": self.din, "ain": self.ain, "dev": self.dev })
    }

    /// Inputs from the simulator: `{din: {D2: 0}, ain: {A0: 512}, dev: {"us:D7": 23}}`.
    pub fn apply_inputs(&mut self, v: &Value) {
        for (key, map) in [("din", &mut self.din), ("ain", &mut self.ain), ("dev", &mut self.dev)] {
            if let Some(o) = v.get(key).and_then(Value::as_object) {
                for (k, x) in o {
                    if let Some(n) = x.as_f64() {
                        map.insert(k.clone(), n);
                    }
                }
            }
        }
    }

    fn pin(&mut self, id: &str) -> &mut PinOut {
        self.rev += 1;
        self.pins.entry(id.to_string()).or_default()
    }
}

pub struct Vm {
    pub pins: Vec<PinRef>,
    pub var_names: Vec<String>,
    pub vars: Vec<V>,
    scripts: Vec<Script>,
    config: Vec<Conf>,
    tasks: Vec<Task>,
    trig: Vec<TrigState>,
    pub hw: Mirror,
    messages: VecDeque<(String, V)>,
    pub out: Vec<Out>,
    started: bool,
    now: f64,
    rng: u64,
}

// ---------------------------------------------------------------- loading

struct Loader<'a> {
    pin_index: HashMap<String, usize>,
    vars: &'a mut Vec<String>,
}

impl Loader<'_> {
    fn pin(&mut self, v: Option<&Value>) -> anyhow::Result<usize> {
        let sym = v.and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("missing pin"))?;
        self.pin_index.get(sym).copied().ok_or_else(|| anyhow::anyhow!("unknown pin {sym}"))
    }
    fn var(&mut self, name: &str) -> usize {
        if let Some(i) = self.vars.iter().position(|v| v == name) {
            return i;
        }
        self.vars.push(name.to_string());
        self.vars.len() - 1
    }
    fn expr(&mut self, v: Option<&Value>) -> anyhow::Result<Expr> {
        let Some(v) = v else { return Ok(Expr::Lit(V::N(0.0))) };
        Ok(match v {
            Value::Number(_) | Value::Bool(_) | Value::String(_) | Value::Null => Expr::Lit(V::from_json(v)),
            Value::Array(_) => Expr::Lit(V::N(0.0)),
            Value::Object(o) => {
                let op = o.get("op").and_then(Value::as_str).unwrap_or("");
                let e = |l: &mut Self, k: &str| l.expr(o.get(k)).map(Box::new);
                match op {
                    "var" => Expr::Var(self.var(o.get("name").and_then(Value::as_str).unwrap_or(""))),
                    "msg" => Expr::Msg,
                    "millis" => Expr::Millis,
                    "dr" => Expr::Dr(self.pin(o.get("pin"))?),
                    "ar" => Expr::Ar(self.pin(o.get("pin"))?),
                    "us" => Expr::Us(self.pin(o.get("pin"))?),
                    "dht" => Expr::Dht(self.pin(o.get("pin"))?, o.get("q").and_then(Value::as_str) == Some("h")),
                    "bin" => Expr::Bin(o.get("o").and_then(Value::as_str).unwrap_or("+").to_string(), e(self, "a")?, e(self, "b")?),
                    "not" => Expr::Not(e(self, "a")?),
                    "neg" => Expr::Neg(e(self, "a")?),
                    "fn" => {
                        let args = o.get("args").and_then(Value::as_array).map(|a| a.iter().map(|x| self.expr(Some(x))).collect::<anyhow::Result<Vec<_>>>()).transpose()?.unwrap_or_default();
                        Expr::Fn(o.get("f").and_then(Value::as_str).unwrap_or("").to_string(), args)
                    }
                    "rgb" => Expr::Rgb(Box::new([self.expr(o.get("r"))?, self.expr(o.get("g"))?, self.expr(o.get("b"))?])),
                    "hsv" => Expr::Hsv(Box::new([self.expr(o.get("h"))?, self.expr(o.get("s"))?, self.expr(o.get("v"))?])),
                    "join" => Expr::Join(e(self, "a")?, e(self, "b")?),
                    "eer" => Expr::Eer(o.get("ch").and_then(Value::as_str).unwrap_or("A1").to_string()),
                    "interp" => {
                        let keys = o
                            .get("keys")
                            .and_then(Value::as_array)
                            .map(|a| {
                                a.iter()
                                    .filter_map(|k| {
                                        let k = k.as_array()?;
                                        let ease = match k.get(2).and_then(Value::as_str).unwrap_or("linear") {
                                            "step" => 0,
                                            "smooth" => 2,
                                            _ => 1,
                                        };
                                        Some((k.first()?.as_f64()?, k.get(1).map(|x| V::from_json(x).num()).unwrap_or(0.0), ease))
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        Expr::Interp(keys, e(self, "t")?, o.get("color").and_then(Value::as_bool).unwrap_or(false))
                    }
                    other => anyhow::bail!("unknown expression '{other}'"),
                }
            }
        })
    }

    fn block(&mut self, list: Option<&Value>, code: &mut Vec<Ins>, slots: &mut usize) -> anyhow::Result<()> {
        for st in list.and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]) {
            self.stmt(st, code, slots)?;
        }
        Ok(())
    }

    fn stmt(&mut self, s: &Value, code: &mut Vec<Ins>, slots: &mut usize) -> anyhow::Result<()> {
        let op = s.get("op").and_then(Value::as_str).unwrap_or("");
        let x = |l: &mut Self, k: &str| l.expr(s.get(k));
        match op {
            "dw" => code.push(Ins::Hw(Hw::Dw(self.pin(s.get("pin"))?, x(self, "v")?))),
            "pw" => code.push(Ins::Hw(Hw::Pw(self.pin(s.get("pin"))?, x(self, "v")?))),
            "sv" => code.push(Ins::Hw(Hw::Sv(self.pin(s.get("pin"))?, x(self, "v")?))),
            "tn" => {
                let ms = if s.get("ms").is_some() { Some(x(self, "ms")?) } else { None };
                code.push(Ins::Hw(Hw::Tn(self.pin(s.get("pin"))?, x(self, "f")?, ms)))
            }
            "nt" => code.push(Ins::Hw(Hw::Nt(self.pin(s.get("pin"))?))),
            "px" => code.push(Ins::Hw(Hw::Px(self.pin(s.get("pin"))?, x(self, "i")?, x(self, "c")?))),
            "pf" => code.push(Ins::Hw(Hw::Pf(self.pin(s.get("pin"))?, x(self, "c")?))),
            "ps" => code.push(Ins::Hw(Hw::Ps(self.pin(s.get("pin"))?))),
            "pb" => code.push(Ins::Hw(Hw::Pb(self.pin(s.get("pin"))?, x(self, "v")?))),
            "rb" => code.push(Ins::Hw(Hw::Rb(self.pin(s.get("pin"))?, x(self, "v")?))),
            "lt" => code.push(Ins::Hw(Hw::Lt(s.get("addr").and_then(Value::as_u64).unwrap_or(0x27) as u8, x(self, "row")?, x(self, "v")?))),
            "lc" => code.push(Ins::Hw(Hw::Lc(s.get("addr").and_then(Value::as_u64).unwrap_or(0x27) as u8))),
            "st" => code.push(Ins::Hw(Hw::St(self.pin(s.get("pin"))?, x(self, "v")?))),
            "sc" => code.push(Ins::Hw(Hw::Sc(self.pin(s.get("pin"))?))),
            "ee" => code.push(Ins::Hw(Hw::Ee(s.get("out").and_then(Value::as_str).unwrap_or("PV1").to_string(), x(self, "v")?))),
            "print" => code.push(Ins::Print(x(self, "v")?)),
            "emit" => code.push(Ins::Emit(s.get("name").and_then(Value::as_str).unwrap_or("event").to_string(), x(self, "v")?)),
            "set" => {
                let i = self.var(s.get("name").and_then(Value::as_str).unwrap_or(""));
                code.push(Ins::Set(i, x(self, "v")?))
            }
            "msg" => code.push(Ins::SetMsg(x(self, "v")?)),
            "wait" => code.push(Ins::Wait(x(self, "ms")?)),
            "stop" => code.push(Ins::Stop),
            "if" => {
                let c = x(self, "c")?;
                let jz = code.len();
                code.push(Ins::Jz(c, 0));
                self.block(s.get("then"), code, slots)?;
                let has_else = s.get("else").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
                if has_else {
                    let jmp = code.len();
                    code.push(Ins::Jmp(0));
                    let else_at = code.len();
                    self.block(s.get("else"), code, slots)?;
                    let end = code.len();
                    patch(code, jz, else_at);
                    patch(code, jmp, end);
                } else {
                    let end = code.len();
                    patch(code, jz, end);
                }
            }
            "repeat" => {
                let slot = *slots;
                *slots += 1;
                code.push(Ins::Store(slot, x(self, "n")?));
                let top = code.len();
                code.push(Ins::RepNext(slot, 0));
                self.block(s.get("body"), code, slots)?;
                code.push(Ins::Jmp(top));
                let end = code.len();
                patch(code, top, end);
            }
            "while" | "until" => {
                let c = x(self, "c")?;
                let c = if op == "until" { Expr::Not(Box::new(c)) } else { c };
                let top = code.len();
                code.push(Ins::Jz(c, 0));
                self.block(s.get("body"), code, slots)?;
                code.push(Ins::Jmp(top));
                let end = code.len();
                patch(code, top, end);
            }
            "forever" => {
                let top = code.len();
                self.block(s.get("body"), code, slots)?;
                // A pass without a wait still lets the other scripts run.
                code.push(Ins::Yield);
                code.push(Ins::Jmp(top));
            }
            "for" => {
                let var = self.var(s.get("name").and_then(Value::as_str).unwrap_or("i"));
                let (to, by) = (*slots, *slots + 1);
                *slots += 2;
                code.push(Ins::Set(var, x(self, "from")?));
                code.push(Ins::Store(to, x(self, "to")?));
                code.push(Ins::Store(by, if s.get("by").is_some() { x(self, "by")? } else { Expr::Lit(V::N(1.0)) }));
                let top = code.len();
                code.push(Ins::ForChk(var, to, by, 0));
                self.block(s.get("body"), code, slots)?;
                code.push(Ins::ForInc(var, by));
                code.push(Ins::Jmp(top));
                let end = code.len();
                patch(code, top, end);
            }
            other => anyhow::bail!("unknown statement '{other}'"),
        }
        Ok(())
    }
}

fn patch(code: &mut [Ins], at: usize, target: usize) {
    match &mut code[at] {
        Ins::Jz(_, t) | Ins::Jmp(t) | Ins::RepNext(_, t) | Ins::ForChk(_, _, _, t) => *t = target,
        _ => {}
    }
}

impl Vm {
    /// Builds a runner from a compiled program: `{pins, config, vars, scripts}`.
    pub fn load(program: &Value) -> anyhow::Result<Vm> {
        let mut pins = Vec::new();
        let mut pin_index = HashMap::new();
        if let Some(o) = program.get("pins").and_then(Value::as_object) {
            for (sym, p) in o {
                pin_index.insert(sym.clone(), pins.len());
                pins.push(PinRef {
                    sym: sym.clone(),
                    id: p.get("id").and_then(Value::as_str).unwrap_or(sym).to_string(),
                    num: p.get("num").and_then(Value::as_i64).unwrap_or(-1),
                });
            }
        }
        let mut var_names = Vec::new();
        let mut initial = Vec::new();
        for v in program.get("vars").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]) {
            var_names.push(v.get("name").and_then(Value::as_str).unwrap_or("").to_string());
            initial.push(v.get("value").map(V::from_json).unwrap_or(V::N(0.0)));
        }
        let mut loader = Loader { pin_index, vars: &mut var_names };
        let mut config = Vec::new();
        for c in program.get("config").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]) {
            let op = c.get("op").and_then(Value::as_str).unwrap_or("");
            let n = |k: &str| c.get(k).and_then(Value::as_u64).unwrap_or(0) as usize;
            config.push(match op {
                "out" => Conf::Mode(loader.pin(c.get("pin"))?, "out"),
                "in" => Conf::Mode(loader.pin(c.get("pin"))?, "in"),
                "pullup" => Conf::Mode(loader.pin(c.get("pin"))?, "pullup"),
                "adc" => Conf::Mode(loader.pin(c.get("pin"))?, "adc"),
                "pwm" => Conf::Mode(loader.pin(c.get("pin"))?, "pwm"),
                "tone" => Conf::Mode(loader.pin(c.get("pin"))?, "out"),
                "servo" => Conf::Servo(loader.pin(c.get("pin"))?),
                "neo" => Conf::Neo(loader.pin(c.get("pin"))?, n("count").clamp(1, 1024)),
                "lcd" => Conf::Lcd(c.get("addr").and_then(Value::as_u64).unwrap_or(0x27) as u8, loader.pin(c.get("sda"))?, loader.pin(c.get("scl"))?),
                "seg" => Conf::Seg(loader.pin(c.get("clk"))?, loader.pin(c.get("dio"))?),
                "us" => Conf::Us(loader.pin(c.get("trig"))?, loader.pin(c.get("echo"))?),
                "dht" => Conf::Dht(loader.pin(c.get("pin"))?, if n("kind") == 11 { 11 } else { 22 }),
                "eein" => Conf::EeIn(c.get("ch").and_then(Value::as_str).unwrap_or("A1").to_string()),
                other => anyhow::bail!("unknown setting '{other}'"),
            });
        }
        let mut scripts = Vec::new();
        for (i, s) in program.get("scripts").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().enumerate() {
            let on = s.get("on").cloned().unwrap_or(json!({ "on": "start" }));
            let kind = on.get("on").and_then(Value::as_str).unwrap_or("start");
            let num = |k: &str, d: f64| on.get(k).and_then(Value::as_f64).unwrap_or(d);
            let trig = match kind {
                "start" => Trig::Start,
                "every" => Trig::Every(num("ms", 1000.0).max(5.0)),
                "rise" => Trig::Rise(loader.expr(on.get("c"))?, num("db", 0.0)),
                "fall" => Trig::Fall(loader.expr(on.get("c"))?, num("db", 0.0)),
                "above" => Trig::Above(loader.expr(on.get("v"))?, num("th", 50.0), num("hy", 1.0)),
                "below" => Trig::Below(loader.expr(on.get("v"))?, num("th", 50.0), num("hy", 1.0)),
                "change" => Trig::Change(loader.expr(on.get("v"))?, num("step", 1.0).max(1e-9)),
                "message" => Trig::Message(on.get("name").and_then(Value::as_str).unwrap_or("").to_string()),
                other => anyhow::bail!("unknown trigger '{other}'"),
            };
            let mut code = Vec::new();
            let mut slots = 0;
            loader.block(s.get("body"), &mut code, &mut slots)?;
            scripts.push(Script { name: s.get("name").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("script {}", i + 1)), trig, code, slots });
        }
        let mut vars = initial;
        vars.resize(var_names.len(), V::N(0.0));
        let n = scripts.len();
        Ok(Vm {
            pins,
            var_names,
            vars,
            scripts,
            config,
            tasks: vec![Task::default(); n],
            trig: vec![TrigState::default(); n],
            hw: Mirror::default(),
            messages: VecDeque::new(),
            out: Vec::new(),
            started: false,
            now: 0.0,
            rng: 0x9E37_79B9_7F4A_7C15,
        })
    }

    pub fn message(&mut self, name: &str, value: V) {
        if self.messages.len() < 64 {
            self.messages.push_back((name.to_string(), value));
        }
    }

    pub fn take_out(&mut self) -> Vec<Out> {
        std::mem::take(&mut self.out)
    }

    fn cmd(&mut self, c: Cmd) {
        self.out.push(Out::Cmd(c));
    }

    fn setup(&mut self) {
        self.cmd(Cmd::Reset);
        for c in self.config.clone() {
            match c {
                Conf::Mode(p, mode) => {
                    let (id, num) = (self.pins[p].id.clone(), self.pins[p].num);
                    let m = match mode {
                        "pwm" => "out",
                        other => other,
                    };
                    self.hw.pin(&id).mode = m;
                    self.cmd(Cmd::Mode(num, m));
                }
                Conf::Servo(p) => {
                    let (id, num) = (self.pins[p].id.clone(), self.pins[p].num);
                    self.hw.pin(&id).mode = "servo";
                    self.cmd(Cmd::Mode(num, "out"));
                }
                Conf::Neo(p, count) => {
                    let (id, num) = (self.pins[p].id.clone(), self.pins[p].num);
                    self.hw.neo_buf.insert(id.clone(), (vec![0; count], 100.0));
                    self.hw.neo.insert(id.clone(), vec![0; count]);
                    self.hw.pin(&id).mode = "neo";
                    self.cmd(Cmd::Neo(num, count));
                }
                Conf::Lcd(addr, sda, scl) => {
                    self.hw.lcd.insert(addr, vec![String::new(), String::new()]);
                    self.hw.rev += 1;
                    let (a, b) = (self.pins[sda].num, self.pins[scl].num);
                    self.cmd(Cmd::Lcd(addr, a, b));
                }
                Conf::Seg(clk, dio) => {
                    self.hw.seg.insert(self.pins[clk].id.clone(), String::new());
                    let (a, b) = (self.pins[clk].num, self.pins[dio].num);
                    self.cmd(Cmd::Seg(a, b));
                }
                Conf::Us(trig, echo) => {
                    let id = self.pins[trig].id.clone();
                    self.hw.pin(&id).mode = "out";
                    let eid = self.pins[echo].id.clone();
                    self.hw.pin(&eid).mode = "in";
                    let (a, b) = (self.pins[trig].num, self.pins[echo].num);
                    self.cmd(Cmd::Us(a, b));
                }
                Conf::Dht(p, kind) => {
                    let id = self.pins[p].id.clone();
                    self.hw.pin(&id).mode = "in";
                    let num = self.pins[p].num;
                    self.cmd(Cmd::Dht(num, kind));
                }
                Conf::EeIn(ch) => self.cmd(Cmd::EeIn(ch)),
            }
        }
    }

    // ------------------------------------------------------------ expressions

    fn random(&mut self) -> f64 {
        // xorshift64*: good enough for blinking lights.
        self.rng ^= self.rng >> 12;
        self.rng ^= self.rng << 25;
        self.rng ^= self.rng >> 27;
        (self.rng.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn dread(&self, p: usize) -> f64 {
        let id = &self.pins[p].id;
        if let Some(v) = self.hw.din.get(id) {
            return *v;
        }
        // Reading back an output (or a pin nobody drives) gives its last level.
        self.hw.pins.get(id).map(|o| if o.v != 0.0 { 1.0 } else { 0.0 }).unwrap_or(0.0)
    }

    pub fn eval(&mut self, e: &Expr, task: usize) -> V {
        match e {
            Expr::Lit(v) => v.clone(),
            Expr::Var(i) => self.vars.get(*i).cloned().unwrap_or(V::N(0.0)),
            Expr::Msg => self.tasks.get(task).and_then(|t| t.msg.clone()).unwrap_or(V::N(0.0)),
            Expr::Millis => V::N(self.now.floor()),
            Expr::Dr(p) => V::N(self.dread(*p)),
            Expr::Ar(p) => V::N(self.hw.ain.get(&self.pins[*p].id).copied().unwrap_or(0.0)),
            Expr::Us(p) => V::N(self.hw.dev.get(&format!("us:{}", self.pins[*p].id)).copied().unwrap_or(400.0)),
            Expr::Dht(p, h) => V::N(self.hw.dev.get(&format!("dht:{}:{}", self.pins[*p].id, if *h { "h" } else { "t" })).copied().unwrap_or(if *h { 50.0 } else { 22.0 })),
            Expr::Bin(o, a, b) => {
                let a = self.eval(a, task);
                if o == "and" && !a.truthy() {
                    return V::N(0.0);
                }
                if o == "or" && a.truthy() {
                    return V::N(1.0);
                }
                let b = self.eval(b, task);
                let (x, y) = (a.num(), b.num());
                let bool = |c: bool| V::N(if c { 1.0 } else { 0.0 });
                match o.as_str() {
                    "+" => V::N(x + y),
                    "-" => V::N(x - y),
                    "*" => V::N(x * y),
                    "/" => V::N(if y == 0.0 { 0.0 } else { x / y }),
                    "%" => V::N(if y == 0.0 { 0.0 } else { x.rem_euclid(y) }),
                    "^" => V::N(x.powf(y)),
                    "==" => match (&a, &b) {
                        (V::S(p), V::S(q)) => bool(p == q),
                        _ => bool((x - y).abs() < 1e-9),
                    },
                    "!=" => match (&a, &b) {
                        (V::S(p), V::S(q)) => bool(p != q),
                        _ => bool((x - y).abs() >= 1e-9),
                    },
                    "<" => bool(x < y),
                    ">" => bool(x > y),
                    "<=" => bool(x <= y),
                    ">=" => bool(x >= y),
                    "and" | "or" => bool(b.truthy()),
                    _ => V::N(0.0),
                }
            }
            Expr::Not(a) => V::N(if self.eval(a, task).truthy() { 0.0 } else { 1.0 }),
            Expr::Neg(a) => V::N(-self.eval(a, task).num()),
            Expr::Fn(f, args) => {
                let vals: Vec<f64> = args.iter().map(|a| self.eval(a, task).num()).collect();
                let g = |i: usize| vals.get(i).copied().unwrap_or(0.0);
                V::N(match f.as_str() {
                    "abs" => g(0).abs(),
                    "round" => g(0).round(),
                    "floor" => g(0).floor(),
                    "ceil" => g(0).ceil(),
                    "sqrt" => g(0).max(0.0).sqrt(),
                    "sin" => g(0).to_radians().sin(),
                    "cos" => g(0).to_radians().cos(),
                    "tan" => g(0).to_radians().tan(),
                    "min" => g(0).min(g(1)),
                    "max" => g(0).max(g(1)),
                    "pow" => g(0).powf(g(1)),
                    "sign" => {
                        if g(0) < 0.0 {
                            -1.0
                        } else {
                            1.0
                        }
                    }
                    "constrain" => g(0).max(g(1)).min(g(2)),
                    "map" => {
                        let (x, a, b, c, d) = (g(0), g(1), g(2), g(3), g(4));
                        if (b - a).abs() < 1e-12 {
                            c
                        } else {
                            c + (x - a) * (d - c) / (b - a)
                        }
                    }
                    "random" => {
                        let (lo, hi) = (g(0).min(g(1)).round(), g(0).max(g(1)).round());
                        lo + (self.random() * (hi - lo + 1.0)).floor().min(hi - lo)
                    }
                    "percent" => (g(0) * 100.0 / 1023.0).round(),
                    "channel" => {
                        let shift = 16 - 8 * (g(1).clamp(0.0, 2.0) as u32);
                        (((g(0).max(0.0) as u32) >> shift) & 255) as f64 * 100.0 / 255.0
                    }
                    "percent2" => (g(0) * 200.0 / 1023.0 - 100.0).round(),
                    "tmp36" => ((g(0) * g(1) / 1023.0 - 0.5) * 100.0 * 10.0).round() / 10.0,
                    "ntc" => ntc_celsius(g(0), g(1) != 0.0),
                    _ => 0.0,
                })
            }
            Expr::Rgb(c) => {
                let [r, g, b] = c.as_ref();
                let (r, g, b) = (self.eval(r, task).num(), self.eval(g, task).num(), self.eval(b, task).num());
                V::N(pack(r, g, b) as f64)
            }
            Expr::Hsv(c) => {
                let [h, s, v] = c.as_ref();
                let (h, s, v) = (self.eval(h, task).num(), self.eval(s, task).num(), self.eval(v, task).num());
                V::N(hsv(h, s, v) as f64)
            }
            Expr::Join(a, b) => {
                let (a, b) = (self.eval(a, task).text(), self.eval(b, task).text());
                V::S(a + &b)
            }
            Expr::Interp(keys, t, color) => {
                let t = self.eval(t, task).num();
                V::N(interp(keys, t, *color))
            }
            Expr::Eer(ch) => V::N(self.hw.dev.get(&format!("ee:{ch}")).copied().unwrap_or(0.0)),
        }
    }

    // ------------------------------------------------------------ running

    /// Runs everything due at `now` (milliseconds since the program started).
    pub fn step(&mut self, now: f64) {
        self.now = now;
        if !self.started {
            self.started = true;
            self.setup();
        }
        // Tones with a length stop by themselves.
        let ended: Vec<String> = self.hw.pins.iter().filter(|(_, p)| p.tone.is_some() && p.tone_until > 0.0 && p.tone_until <= now).map(|(k, _)| k.clone()).collect();
        for k in ended {
            let p = self.hw.pin(&k);
            p.tone = None;
            p.tone_until = 0.0;
        }
        self.triggers();
        for i in 0..self.tasks.len() {
            if self.tasks[i].running && self.tasks[i].wake <= now {
                self.run_task(i);
            }
        }
    }

    fn fire(&mut self, i: usize, msg: V) {
        let t = &mut self.tasks[i];
        if t.running {
            return;
        }
        *t = Task { running: true, pc: 0, wake: self.now, msg: Some(msg), slots: vec![0.0; self.scripts[i].slots], waited: false };
    }

    fn triggers(&mut self) {
        let messages: Vec<(String, V)> = self.messages.drain(..).collect();
        for i in 0..self.scripts.len() {
            let trig = self.scripts[i].trig.clone();
            let now = self.now;
            match trig {
                Trig::Start => {
                    if !self.trig[i].started {
                        self.trig[i].started = true;
                        self.fire(i, V::N(0.0));
                    }
                }
                Trig::Every(ms) => {
                    let st = &mut self.trig[i];
                    if !st.started {
                        st.started = true;
                        st.next = now + ms;
                    } else if now >= st.next {
                        st.next = if now - st.next > ms { now + ms } else { st.next + ms };
                        self.fire(i, V::N(now.floor()));
                    }
                }
                Trig::Rise(c, db) | Trig::Fall(c, db) => {
                    let rise = matches!(self.scripts[i].trig, Trig::Rise(..));
                    let raw = self.eval(&c, i).truthy();
                    let st = &mut self.trig[i];
                    if raw != st.raw {
                        st.raw = raw;
                        st.since = now;
                    }
                    match st.last {
                        None => st.last = Some(raw),
                        Some(last) if last != raw && now - st.since >= db => {
                            st.last = Some(raw);
                            if raw == rise {
                                self.fire(i, V::N(if raw { 1.0 } else { 0.0 }));
                            }
                        }
                        _ => {}
                    }
                }
                Trig::Above(v, th, hy) | Trig::Below(v, th, hy) => {
                    let above = matches!(self.scripts[i].trig, Trig::Above(..));
                    let x = self.eval(&v, i).num();
                    let st = &mut self.trig[i];
                    let fire = if above {
                        if x < th - hy {
                            st.armed = true;
                        }
                        st.armed && x > th
                    } else {
                        if x > th + hy {
                            st.armed = true;
                        }
                        st.armed && x < th
                    };
                    if fire {
                        st.armed = false;
                        self.fire(i, V::N(x));
                    }
                }
                Trig::Change(v, step) => {
                    let x = self.eval(&v, i).num();
                    let st = &mut self.trig[i];
                    match st.lastv {
                        None => st.lastv = Some(x),
                        Some(last) if (x - last).abs() >= step => {
                            st.lastv = Some(x);
                            self.fire(i, V::N(x));
                        }
                        _ => {}
                    }
                }
                Trig::Message(name) => {
                    if let Some((_, v)) = messages.iter().find(|(n, _)| *n == name) {
                        self.fire(i, v.clone());
                    }
                }
            }
        }
    }

    fn run_task(&mut self, i: usize) {
        let code = std::mem::take(&mut self.scripts[i].code);
        let mut budget = BUDGET;
        loop {
            let pc = self.tasks[i].pc;
            let Some(ins) = code.get(pc) else {
                self.tasks[i].running = false;
                break;
            };
            if budget == 0 {
                break; // continue next tick
            }
            budget -= 1;
            let mut next = pc + 1;
            match ins {
                Ins::Hw(h) => self.hw_op(h, i),
                Ins::Print(e) => {
                    let s = self.eval(e, i).text();
                    self.out.push(Out::Print(s));
                }
                Ins::Emit(name, e) => {
                    let v = self.eval(e, i);
                    self.out.push(Out::Emit(name.clone(), v));
                }
                Ins::Set(var, e) => {
                    let v = self.eval(e, i);
                    if let Some(slot) = self.vars.get_mut(*var) {
                        *slot = v;
                    }
                }
                Ins::SetMsg(e) => {
                    let v = self.eval(e, i);
                    self.tasks[i].msg = Some(v);
                }
                Ins::Store(slot, e) => {
                    let v = self.eval(e, i).num();
                    if let Some(s) = self.tasks[i].slots.get_mut(*slot) {
                        *s = v.floor().max(0.0);
                        if !matches!(code.get(pc + 1), Some(Ins::RepNext(..))) {
                            *s = v; // for loops keep fractions
                        }
                    }
                }
                Ins::Wait(e) => {
                    let ms = self.eval(e, i).num().max(0.0);
                    self.tasks[i].wake = self.now + ms;
                    self.tasks[i].waited = true;
                    self.tasks[i].pc = next;
                    break;
                }
                Ins::Yield => {
                    if !std::mem::take(&mut self.tasks[i].waited) {
                        self.tasks[i].pc = next;
                        break;
                    }
                }
                Ins::Jmp(t) => next = *t,
                Ins::Jz(c, t) => {
                    if !self.eval(c, i).truthy() {
                        next = *t;
                    }
                }
                Ins::RepNext(slot, end) => {
                    let s = &mut self.tasks[i].slots[*slot];
                    if *s < 1.0 {
                        next = *end;
                    } else {
                        *s -= 1.0;
                    }
                }
                Ins::ForChk(var, to, by, end) => {
                    let x = self.vars.get(*var).map(V::num).unwrap_or(0.0);
                    let (to, by) = (self.tasks[i].slots[*to], self.tasks[i].slots[*by]);
                    if (by >= 0.0 && x > to + 1e-9) || (by < 0.0 && x < to - 1e-9) {
                        next = *end;
                    }
                }
                Ins::ForInc(var, by) => {
                    let by = self.tasks[i].slots[*by];
                    if let Some(v) = self.vars.get_mut(*var) {
                        *v = V::N(v.num() + if by == 0.0 { 1.0 } else { by });
                    }
                }
                Ins::Stop => {
                    self.tasks[i].running = false;
                    break;
                }
            }
            self.tasks[i].pc = next;
        }
        self.scripts[i].code = code;
    }

    fn hw_op(&mut self, h: &Hw, task: usize) {
        match h {
            Hw::Dw(p, e) => {
                let on = self.eval(e, task).truthy();
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                let o = self.hw.pin(&id);
                o.v = if on { 1.0 } else { 0.0 };
                o.pwm = None;
                if o.mode.is_empty() || o.mode == "in" {
                    o.mode = "out";
                }
                self.cmd(Cmd::Dw(num, on));
            }
            Hw::Pw(p, e) => {
                let pct = self.eval(e, task).num().clamp(0.0, 100.0);
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                let o = self.hw.pin(&id);
                o.pwm = Some(pct);
                o.v = if pct > 0.0 { 1.0 } else { 0.0 };
                self.cmd(Cmd::Pw(num, pct));
            }
            Hw::Sv(p, e) => {
                let a = self.eval(e, task).num().clamp(0.0, 180.0).round();
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                let o = self.hw.pin(&id);
                if o.servo != Some(a) {
                    o.servo = Some(a);
                    self.cmd(Cmd::Sv(num, a));
                }
            }
            Hw::Tn(p, f, ms) => {
                let f = self.eval(f, task).num();
                let ms = ms.as_ref().map(|m| self.eval(m, task).num()).unwrap_or(0.0);
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                let now = self.now;
                let o = self.hw.pin(&id);
                if f <= 0.0 {
                    o.tone = None;
                    self.cmd(Cmd::Nt(num));
                } else {
                    o.tone = Some(f.clamp(31.0, 20000.0).round());
                    o.tone_until = if ms > 0.0 { now + ms } else { 0.0 };
                    self.cmd(Cmd::Tn(num, f.clamp(31.0, 20000.0).round(), ms.max(0.0).round()));
                }
            }
            Hw::Nt(p) => {
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                self.hw.pin(&id).tone = None;
                self.cmd(Cmd::Nt(num));
            }
            Hw::Px(p, i, c) => {
                let i = self.eval(i, task).num().floor();
                let c = self.eval(c, task).num() as u32 & 0xFF_FFFF;
                if let Some((buf, _)) = self.hw.neo_buf.get_mut(&self.pins[*p].id) {
                    if i >= 0.0 && (i as usize) < buf.len() {
                        buf[i as usize] = c;
                    }
                }
            }
            Hw::Pf(p, c) => {
                let c = self.eval(c, task).num() as u32 & 0xFF_FFFF;
                if let Some((buf, _)) = self.hw.neo_buf.get_mut(&self.pins[*p].id) {
                    buf.iter_mut().for_each(|x| *x = c);
                }
            }
            Hw::Rb(p, off) => {
                let off = self.eval(off, task).num();
                if let Some((buf, _)) = self.hw.neo_buf.get_mut(&self.pins[*p].id) {
                    let n = buf.len().max(1) as f64;
                    for (i, x) in buf.iter_mut().enumerate() {
                        *x = hsv(off + i as f64 * 360.0 / n, 100.0, 100.0);
                    }
                }
            }
            Hw::Pb(p, v) => {
                let v = self.eval(v, task).num().clamp(0.0, 100.0);
                if let Some((_, b)) = self.hw.neo_buf.get_mut(&self.pins[*p].id) {
                    *b = v;
                }
            }
            Hw::Ps(p) => {
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                if let Some((buf, b)) = self.hw.neo_buf.get(&id) {
                    let shown: Vec<u32> = buf.iter().map(|c| scale(*c, *b)).collect();
                    if self.hw.neo.get(&id) != Some(&shown) {
                        self.hw.neo.insert(id, shown.clone());
                        self.hw.rev += 1;
                        self.cmd(Cmd::Show(num, shown));
                    }
                }
            }
            Hw::Lt(addr, row, v) => {
                let row = self.eval(row, task).num().clamp(0.0, 1.0) as usize;
                let text: String = self.eval(v, task).text().chars().take(16).collect();
                let lines = self.hw.lcd.entry(*addr).or_insert_with(|| vec![String::new(), String::new()]);
                if lines[row] != text {
                    lines[row] = text.clone();
                    self.hw.rev += 1;
                    self.cmd(Cmd::LcdText(*addr, row as u8, text));
                }
            }
            Hw::Lc(addr) => {
                self.hw.lcd.insert(*addr, vec![String::new(), String::new()]);
                self.hw.rev += 1;
                self.cmd(Cmd::LcdClear(*addr));
            }
            Hw::St(p, v) => {
                let v = self.eval(v, task);
                let text = seg_text(&v);
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                if self.hw.seg.get(&id) != Some(&text) {
                    self.hw.seg.insert(id, text.clone());
                    self.hw.rev += 1;
                    self.cmd(Cmd::SegText(num, text));
                }
            }
            Hw::Sc(p) => {
                let (id, num) = (self.pins[*p].id.clone(), self.pins[*p].num);
                self.hw.seg.insert(id, String::new());
                self.hw.rev += 1;
                self.cmd(Cmd::SegText(num, String::new()));
            }
            Hw::Ee(name, e) => {
                let v = self.eval(e, task).num();
                let o = self.hw.pin(name);
                o.mode = "out";
                match name.as_str() {
                    "PV1" => o.analog = Some(v.clamp(-5.0, 5.0)),
                    "PV2" => o.analog = Some(v.clamp(-3.3, 3.3)),
                    "WG" => {
                        o.analog = Some(0.0);
                        o.tone = if v > 0.0 { Some(v) } else { None };
                    }
                    "SQ1" => {
                        o.analog = Some(if v > 0.0 { 2.5 } else { 0.0 });
                        o.tone = if v > 0.0 { Some(v) } else { None };
                    }
                    "OD1" | "CCS" => {
                        o.v = if v != 0.0 { 1.0 } else { 0.0 };
                        o.analog = Some(if v != 0.0 && name == "OD1" { 5.0 } else { 0.0 });
                    }
                    _ => {}
                }
                self.cmd(Cmd::Ee(name.clone(), v));
            }
        }
    }

    /// An operation from a program that runs elsewhere (Arduino C++ or MicroPython simulated in
    /// Studio): applied to the board mirror and sent on like the VM's own commands, so the same
    /// code also drives a real board in a live test. Pins come as their board id and number.
    pub fn ext(&mut self, op: &Value) {
        let text = |k: &str| op.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let num = |k: &str| op.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        let id = text("pin");
        let n = op.get("num").and_then(Value::as_i64).unwrap_or(-1);
        match op.get("op").and_then(Value::as_str).unwrap_or("") {
            "mode" => {
                let m: &'static str = match text("mode").as_str() {
                    "out" => "out",
                    "pullup" => "pullup",
                    "adc" => "adc",
                    "servo" => "servo",
                    "neo" => "neo",
                    _ => "in",
                };
                let o = self.hw.pin(&id);
                o.mode = m;
                if m == "in" || m == "pullup" {
                    o.pwm = None;
                    o.tone = None;
                }
                self.cmd(Cmd::Mode(n, if m == "servo" || m == "neo" { "out" } else { m }));
            }
            "dw" => {
                let on = num("v") != 0.0;
                let o = self.hw.pin(&id);
                o.v = if on { 1.0 } else { 0.0 };
                o.pwm = None;
                o.servo = None;
                if o.mode.is_empty() || o.mode == "in" || o.mode == "pullup" {
                    o.mode = "out";
                }
                self.cmd(Cmd::Dw(n, on));
            }
            "pw" => {
                let pct = num("v").clamp(0.0, 100.0);
                let o = self.hw.pin(&id);
                o.pwm = Some(pct);
                o.v = if pct > 0.0 { 1.0 } else { 0.0 };
                if o.mode.is_empty() || o.mode == "in" {
                    o.mode = "out";
                }
                self.cmd(Cmd::Pw(n, pct));
            }
            "sv" => {
                let a = num("v").clamp(0.0, 180.0).round();
                let o = self.hw.pin(&id);
                o.mode = "servo";
                if o.servo != Some(a) {
                    o.servo = Some(a);
                    self.cmd(Cmd::Sv(n, a));
                }
            }
            "tn" => {
                let (f, ms) = (num("f"), num("ms"));
                let now = self.now;
                let o = self.hw.pin(&id);
                if o.mode.is_empty() || o.mode == "in" {
                    o.mode = "out";
                }
                if f <= 0.0 {
                    o.tone = None;
                    self.cmd(Cmd::Nt(n));
                } else {
                    o.tone = Some(f.clamp(31.0, 20000.0).round());
                    o.tone_until = if ms > 0.0 { now + ms } else { 0.0 };
                    self.cmd(Cmd::Tn(n, f.clamp(31.0, 20000.0).round(), ms.max(0.0).round()));
                }
            }
            "nt" => {
                self.hw.pin(&id).tone = None;
                self.cmd(Cmd::Nt(n));
            }
            "neo" => {
                let count = num("count").max(1.0) as usize;
                self.hw.neo_buf.insert(id.clone(), (vec![0; count], 100.0));
                self.hw.neo.insert(id.clone(), vec![0; count]);
                self.hw.pin(&id).mode = "neo";
                self.cmd(Cmd::Neo(n, count));
            }
            "show" => {
                let px: Vec<u32> = op.get("px").and_then(Value::as_array).map(|a| a.iter().map(|c| c.as_u64().unwrap_or(0) as u32 & 0xFF_FFFF).collect()).unwrap_or_default();
                if self.hw.neo.get(&id) != Some(&px) {
                    self.hw.neo.insert(id.clone(), px.clone());
                    self.hw.rev += 1;
                    self.cmd(Cmd::Show(n, px));
                }
            }
            "lcd" => {
                let addr = num("addr") as u8;
                self.hw.lcd.entry(addr).or_insert_with(|| vec![String::new(), String::new()]);
                self.hw.rev += 1;
                self.cmd(Cmd::Lcd(addr, num("sda") as i64, num("scl") as i64));
            }
            "lcdtext" => {
                let addr = num("addr") as u8;
                let row = num("row").clamp(0.0, 1.0) as usize;
                let t: String = text("text").chars().take(16).collect();
                let lines = self.hw.lcd.entry(addr).or_insert_with(|| vec![String::new(), String::new()]);
                if lines[row] != t {
                    lines[row] = t.clone();
                    self.hw.rev += 1;
                    self.cmd(Cmd::LcdText(addr, row as u8, t));
                }
            }
            "lcdclear" => {
                let addr = num("addr") as u8;
                self.hw.lcd.insert(addr, vec![String::new(), String::new()]);
                self.hw.rev += 1;
                self.cmd(Cmd::LcdClear(addr));
            }
            "seg" => {
                self.hw.seg.entry(id.clone()).or_default();
                self.hw.rev += 1;
                self.cmd(Cmd::Seg(n, num("dio") as i64));
            }
            "segtext" => {
                let t: String = text("text").chars().take(8).collect();
                if self.hw.seg.get(&id) != Some(&t) {
                    self.hw.seg.insert(id.clone(), t.clone());
                    self.hw.rev += 1;
                    self.cmd(Cmd::SegText(n, t));
                }
            }
            "us" => self.cmd(Cmd::Us(n, num("echo") as i64)),
            "dht" => self.cmd(Cmd::Dht(n, num("kind") as u8)),
            "print" => self.out.push(Out::Print(text("text"))),
            "emit" => {
                let v = op.get("value").map(V::from_json).unwrap_or(V::N(1.0));
                self.out.push(Out::Emit(text("name"), v));
            }
            _ => {}
        }
    }

    /// What a program running elsewhere reads: digital levels, analogue readings and sensors.
    pub fn inputs(&self) -> Value {
        json!({ "din": self.hw.din, "ain": self.hw.ain, "dev": self.hw.dev })
    }

    /// Board state for the designer, with the running scripts.
    pub fn snapshot(&self) -> Value {
        let mut s = self.hw.snapshot();
        s["running"] = json!(self.tasks.iter().enumerate().filter(|(_, t)| t.running).map(|(i, _)| self.scripts[i].name.clone()).collect::<Vec<_>>());
        s["vars"] = Value::Object(self.var_names.iter().zip(&self.vars).filter(|(n, _)| !n.starts_with("__")).map(|(n, v)| (n.clone(), v.to_json())).collect());
        s
    }
}

/// A 10 kΩ NTC thermistor (B 3950) with a 10 kΩ resistor: °C from the reading (0–1023), the
/// thermistor on the high side (to +) or the low side (to GND).
pub fn ntc_celsius(raw: f64, high: bool) -> f64 {
    let raw = raw.clamp(1.0, 1022.0);
    let r = if high { 10_000.0 * (1023.0 / raw - 1.0) } else { 10_000.0 * raw / (1023.0 - raw) };
    let t = 1.0 / (1.0 / 298.15 + (r / 10_000.0).ln() / 3950.0) - 273.15;
    (t * 10.0).round() / 10.0
}

/// Four characters for a 4-digit display: numbers right-aligned, text left-aligned.
pub fn seg_text(v: &V) -> String {
    match v {
        V::N(n) => {
            let s = fmt_num(n.clamp(-999.0, 9999.0));
            let s: String = if s.len() > 4 { s.chars().take(4).collect() } else { s };
            format!("{s:>4}")
        }
        V::S(s) => format!("{:<4}", s.chars().take(4).collect::<String>()),
    }
}

pub fn pack(r: f64, g: f64, b: f64) -> u32 {
    let c = |x: f64| x.round().clamp(0.0, 255.0) as u32;
    (c(r) << 16) | (c(g) << 8) | c(b)
}

/// Hue in degrees, saturation and brightness in percent.
pub fn hsv(h: f64, s: f64, v: f64) -> u32 {
    let h = h.rem_euclid(360.0) / 60.0;
    let (s, v) = ((s / 100.0).clamp(0.0, 1.0), (v / 100.0).clamp(0.0, 1.0));
    let c = v * s;
    let x = c * (1.0 - (h % 2.0 - 1.0).abs());
    let (r, g, b) = match h as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = v - c;
    pack((r + m) * 255.0, (g + m) * 255.0, (b + m) * 255.0)
}

fn scale(c: u32, pct: f64) -> u32 {
    if pct >= 100.0 {
        return c;
    }
    let f = pct.clamp(0.0, 100.0) / 100.0;
    pack(((c >> 16) & 255) as f64 * f, ((c >> 8) & 255) as f64 * f, (c & 255) as f64 * f)
}

pub fn interp(keys: &[(f64, f64, u8)], t: f64, color: bool) -> f64 {
    let Some(first) = keys.first() else { return 0.0 };
    if t <= first.0 {
        return first.1;
    }
    for w in keys.windows(2) {
        let (a, b) = (w[0], w[1]);
        if t < b.0 {
            // The ease belongs to the key the segment leaves from.
            let f = if b.0 - a.0 <= 0.0 { 1.0 } else { (t - a.0) / (b.0 - a.0) };
            let f = match a.2 {
                0 => 0.0,
                2 => f * f * (3.0 - 2.0 * f),
                _ => f,
            };
            if color {
                let ch = |c: f64, sh: u32| ((c as u32 >> sh) & 255) as f64;
                let mix = |sh: u32| ch(a.1, sh) + (ch(b.1, sh) - ch(a.1, sh)) * f;
                return pack(mix(16), mix(8), mix(0)) as f64;
            }
            return a.1 + (b.1 - a.1) * f;
        }
    }
    keys.last().map(|k| k.1).unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prog() -> Value {
        json!({
            "pins": { "LED1": { "id": "D9", "num": 9 }, "BUTTON1": { "id": "D2", "num": 2 }, "STRIP1": { "id": "D6", "num": 6 } },
            "config": [ { "op": "pwm", "pin": "LED1" }, { "op": "pullup", "pin": "BUTTON1" }, { "op": "neo", "pin": "STRIP1", "count": 4 } ],
            "vars": [ { "name": "count", "value": 0 } ],
            "scripts": [
                { "on": { "on": "start" }, "body": [ { "op": "forever", "body": [
                    { "op": "dw", "pin": "LED1", "v": 1 }, { "op": "wait", "ms": 500 },
                    { "op": "dw", "pin": "LED1", "v": 0 }, { "op": "wait", "ms": 500 } ] } ] },
                { "on": { "on": "rise", "db": 20, "c": { "op": "bin", "o": "==", "a": { "op": "dr", "pin": "BUTTON1" }, "b": 0 } }, "body": [
                    { "op": "set", "name": "count", "v": { "op": "bin", "o": "+", "a": { "op": "var", "name": "count" }, "b": 1 } },
                    { "op": "repeat", "n": 4, "body": [ { "op": "px", "pin": "STRIP1", "i": { "op": "var", "name": "count" }, "c": 16711680 } ] },
                    { "op": "ps", "pin": "STRIP1" },
                    { "op": "emit", "name": "pressed", "v": { "op": "var", "name": "count" } } ] }
            ]
        })
    }

    #[test]
    fn scripts_run_side_by_side() {
        let mut vm = Vm::load(&prog()).unwrap();
        vm.hw.din.insert("D2".into(), 1.0);
        vm.step(0.0);
        assert_eq!(vm.hw.pins["D9"].v, 1.0);
        vm.step(250.0);
        // Press the button while the blink script waits.
        vm.hw.din.insert("D2".into(), 0.0);
        vm.step(260.0);
        vm.step(285.0);
        assert_eq!(vm.vars[0], V::N(1.0));
        assert_eq!(vm.hw.neo["D6"][1], 0xFF0000);
        assert!(vm.take_out().iter().any(|o| matches!(o, Out::Emit(n, V::N(v)) if n == "pressed" && *v == 1.0)));
        vm.step(500.0);
        assert_eq!(vm.hw.pins["D9"].v, 0.0);
        vm.step(1000.0);
        assert_eq!(vm.hw.pins["D9"].v, 1.0);
    }

    #[test]
    fn loops_and_conditions() {
        let p = json!({
            "pins": {}, "config": [], "vars": [],
            "scripts": [ { "on": { "on": "start" }, "body": [
                { "op": "set", "name": "s", "v": 0 },
                { "op": "for", "name": "i", "from": 1, "to": 10, "body": [
                    { "op": "if", "c": { "op": "bin", "o": "==", "a": { "op": "bin", "o": "%", "a": { "op": "var", "name": "i" }, "b": 2 }, "b": 0 },
                      "then": [ { "op": "set", "name": "s", "v": { "op": "bin", "o": "+", "a": { "op": "var", "name": "s" }, "b": { "op": "var", "name": "i" } } } ],
                      "else": [] } ] },
                { "op": "repeat", "n": 3, "body": [ { "op": "set", "name": "s", "v": { "op": "bin", "o": "*", "a": { "op": "var", "name": "s" }, "b": 2 } } ] },
                { "op": "print", "v": { "op": "join", "a": "sum ", "b": { "op": "var", "name": "s" } } }
            ] } ]
        });
        let mut vm = Vm::load(&p).unwrap();
        vm.step(0.0);
        let out = vm.take_out();
        assert!(out.iter().any(|o| matches!(o, Out::Print(s) if s == "sum 240")), "{out:?}");
    }

    #[test]
    fn thresholds_changes_and_messages() {
        let p = json!({
            "pins": { "DIAL": { "id": "A0", "num": 14 } }, "config": [ { "op": "adc", "pin": "DIAL" } ], "vars": [],
            "scripts": [
                { "on": { "on": "above", "th": 50, "hy": 2, "v": { "op": "fn", "f": "percent", "args": [ { "op": "ar", "pin": "DIAL" } ] } }, "body": [ { "op": "print", "v": "high" } ] },
                { "on": { "on": "message", "name": "go" }, "body": [ { "op": "print", "v": { "op": "msg" } } ] }
            ]
        });
        let mut vm = Vm::load(&p).unwrap();
        vm.hw.ain.insert("A0".into(), 100.0);
        vm.step(0.0);
        vm.hw.ain.insert("A0".into(), 900.0);
        vm.step(10.0);
        vm.message("go", V::S("now".into()));
        vm.step(20.0);
        let prints: Vec<String> = vm.take_out().into_iter().filter_map(|o| if let Out::Print(s) = o { Some(s) } else { None }).collect();
        assert_eq!(prints, vec!["high", "now"]);
    }

    #[test]
    fn code_running_elsewhere_drives_the_pins() {
        // A sketch or MicroPython program simulated in Studio sends its pin operations here.
        let mut vm = Vm::load(&json!({ "pins": {}, "config": [], "vars": [], "scripts": [] })).unwrap();
        for op in [
            json!({ "op": "mode", "pin": "D9", "num": 9, "mode": "out" }),
            json!({ "op": "pw", "pin": "D9", "num": 9, "v": 40 }),
            json!({ "op": "sv", "pin": "D10", "num": 10, "v": 91.6 }),
            json!({ "op": "segtext", "pin": "D3", "num": 3, "text": "  75" }),
            json!({ "op": "print", "text": "ready" }),
            json!({ "op": "emit", "name": "launch", "value": 1 }),
        ] {
            vm.ext(&op);
        }
        assert_eq!(vm.hw.pin("D9").pwm, Some(40.0));
        assert_eq!(vm.hw.pin("D10").servo, Some(92.0));
        assert_eq!(vm.hw.seg.get("D3").map(String::as_str), Some("  75"));
        let out = vm.take_out();
        assert!(out.iter().any(|o| matches!(o, Out::Print(s) if s == "ready")));
        assert!(out.iter().any(|o| matches!(o, Out::Emit(n, V::N(v)) if n == "launch" && *v == 1.0)));
        // What the program reads back: the visitor's inputs.
        vm.hw.din.insert("D2".into(), 0.0);
        assert_eq!(vm.inputs()["din"]["D2"], json!(0.0));
    }

    #[test]
    fn thermistor_readings() {
        // A 10 kΩ NTC with a 10 kΩ resistor reads half way at 25 °C, either way round; warmer reads lower resistance.
        assert_eq!(ntc_celsius(511.5, true), 25.0);
        assert_eq!(ntc_celsius(511.5, false), 25.0);
        assert!(ntc_celsius(700.0, true) > 30.0);
        assert!(ntc_celsius(700.0, false) < 20.0);
    }

    #[test]
    fn endless_loops_yield() {
        let p = json!({ "pins": {}, "config": [], "vars": [], "scripts": [
            { "on": { "on": "start" }, "body": [ { "op": "while", "c": 1, "body": [ { "op": "set", "name": "x", "v": 1 } ] } ] },
            { "on": { "on": "start" }, "body": [ { "op": "print", "v": "still here" } ] } ] });
        let mut vm = Vm::load(&p).unwrap();
        vm.step(0.0);
        assert!(vm.take_out().iter().any(|o| matches!(o, Out::Print(s) if s == "still here")));
    }

    #[test]
    fn expeyes_outputs_and_readings() {
        let p = json!({ "pins": {}, "config": [ { "op": "eein", "ch": "A1" } ], "vars": [], "scripts": [
            { "on": { "on": "start" }, "body": [
                { "op": "ee", "out": "PV1", "v": 2.5 },
                { "op": "ee", "out": "SQ1", "v": 440 },
                { "op": "print", "v": { "op": "join", "a": "A1 ", "b": { "op": "eer", "ch": "A1" } } } ] } ] });
        let mut vm = Vm::load(&p).unwrap();
        vm.hw.dev.insert("ee:A1".into(), 2.49);
        vm.step(0.0);
        let out = vm.take_out();
        assert!(out.iter().any(|o| matches!(o, Out::Cmd(Cmd::EeIn(c)) if c == "A1")));
        assert!(out.iter().any(|o| matches!(o, Out::Cmd(Cmd::Ee(n, v)) if n == "PV1" && *v == 2.5)));
        assert!(out.iter().any(|o| matches!(o, Out::Print(s) if s == "A1 2.49")));
        assert_eq!(vm.hw.pins["PV1"].analog, Some(2.5));
        assert_eq!(vm.hw.pins["SQ1"].tone, Some(440.0));
    }

    #[test]
    fn colours_and_keyframes() {
        assert_eq!(hsv(0.0, 100.0, 100.0), 0xFF0000);
        assert_eq!(hsv(120.0, 100.0, 100.0), 0x00FF00);
        let keys = [(0.0, 0.0, 1), (2.0, 100.0, 0), (3.0, 0.0, 1)];
        assert_eq!(interp(&keys, 1.0, false), 50.0);
        assert_eq!(interp(&keys, 2.5, false), 100.0);
        assert_eq!(interp(&[(0.0, 0x000000 as f64, 1), (1.0, 0xFF0000 as f64, 1)], 0.5, true), pack(127.5, 0.0, 0.0) as f64);
        assert_eq!(seg_text(&V::N(42.0)), "  42");
        assert_eq!(fmt_num(2.50), "2.5");
    }
}
