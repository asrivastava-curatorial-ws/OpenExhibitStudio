// Prints a lowered circuit program as an Arduino sketch or a MicroPython main.py. Scripts run side
// by side in both, exactly as in the simulator: Arduino code uses small cooperative tasks (each
// script remembers where it waits), MicroPython uses asyncio.
import { BOARDS } from './boards';
import type { LExpr, LProgram, LStmt } from './lower';

export interface Generated {
  lang: 'cpp' | 'micropython';
  code: string;
  /** Arduino libraries to install. */
  libs: string[];
}

type Ty = 'num' | 'str' | 'bool';

function cname(name: string): string {
  return 'v_' + name.replace(/[^A-Za-z0-9_]/g, '_');
}

function quote(s: string): string {
  return JSON.stringify(s);
}

function numLit(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(6));
}

function walk(list: LStmt[], f: (s: LStmt) => void): void {
  for (const s of list) {
    f(s);
    for (const k of ['then', 'else', 'body']) if (Array.isArray(s[k])) walk(s[k], f);
  }
}

function exprWalk(e: LExpr, f: (e: { op: string; [k: string]: any }) => void): void {
  if (typeof e !== 'object' || e === null) return;
  f(e);
  for (const k of ['a', 'b', 'r', 'g', 'v', 'h', 's', 't', 'c']) if (k in e && typeof e[k] === 'object') exprWalk(e[k], f);
  if (Array.isArray(e.args)) e.args.forEach((x: LExpr) => exprWalk(x, f));
}

/** Variables that ever hold text. */
function textVars(p: LProgram): Set<string> {
  const out = new Set<string>(p.vars.filter((v) => typeof v.value === 'string').map((v) => v.name));
  const isText = (e: LExpr): boolean => typeof e === 'string' || (typeof e === 'object' && (e.op === 'join' || (e.op === 'var' && out.has(e.name))));
  for (let pass = 0; pass < 3; pass++) for (const s of p.scripts) walk(s.body, (st) => st.op === 'set' && isText(st.v) && out.add(st.name));
  return out;
}

// ---------------------------------------------------------------- Arduino C++

const CPP_HELPERS: Record<string, string> = {
  txt: `String txt(float v) {
  if (isnan(v) || isinf(v)) return String("0");
  if (fabs(v - round(v)) < 1e-4 && fabs(v) < 2e9) return String((long)round(v));
  String s = String(v, 2);
  while (s.endsWith("0")) s.remove(s.length() - 1);
  if (s.endsWith(".")) s.remove(s.length() - 1);
  return s;
}
String txt(const String &s) { return s; }
String txt(const char *s) { return String(s); }`,
  clampf: 'float clampf(float x, float a, float b) { return x < a ? a : x > b ? b : x; }',
  pwm255: 'int pwm255(float pct) { return (int)round(clampf(pct, 0, 100) * 255.0f / 100.0f); }',
  percent: 'float percent(float raw) { return round(raw * 100.0f / 1023.0f); }',
  percent2: 'float percent2(float raw) { return round(raw * 200.0f / 1023.0f - 100.0f); }',
  tmp36: 'float tmp36(float raw, float volts) { return round((raw * volts / 1023.0f - 0.5f) * 1000.0f) / 10.0f; }',
  ntc: `// 10 kΩ NTC thermistor (B 3950) with 10 kΩ: high = thermistor to +.
float ntc(float raw, int high) {
  raw = constrain(raw, 1, 1022);
  float r = high ? 10000.0f * (1023.0f / raw - 1.0f) : 10000.0f * raw / (1023.0f - raw);
  return round((1.0f / (1.0f / 298.15f + log(r / 10000.0f) / 3950.0f) - 273.15f) * 10.0f) / 10.0f;
}`,
  mapf: 'float mapf(float x, float a, float b, float c, float d) { return b == a ? c : c + (x - a) * (d - c) / (b - a); }',
  rnd: 'float rnd(float a, float b) { long lo = lround(fmin(a, b)), hi = lround(fmax(a, b)); return random(lo, hi + 1); }',
  sgn: 'float sgn(float x) { return x < 0 ? -1 : 1; }',
  mod: 'float mod(float a, float b) { if (b == 0) return 0; float r = fmod(a, b); return r < 0 ? r + fabs(b) : r; }',
  channel: 'float channel(float c, float i) { long v = (long)c; int sh = 16 - 8 * (int)clampf(i, 0, 2); return ((v >> sh) & 255) * 100.0f / 255.0f; }',
  rgb: 'uint32_t rgb(float r, float g, float b) { return ((uint32_t)clampf(round(r), 0, 255) << 16) | ((uint32_t)clampf(round(g), 0, 255) << 8) | (uint32_t)clampf(round(b), 0, 255); }',
  hsv: `uint32_t hsv(float h, float s, float v) {
  h = fmod(fmod(h, 360) + 360, 360) / 60; s = clampf(s / 100, 0, 1); v = clampf(v / 100, 0, 1);
  float c = v * s, x = c * (1 - fabs(fmod(h, 2) - 1)), m = v - c, r, g, b;
  switch ((int)h) { case 0: r = c; g = x; b = 0; break; case 1: r = x; g = c; b = 0; break; case 2: r = 0; g = c; b = x; break;
    case 3: r = 0; g = x; b = c; break; case 4: r = x; g = 0; b = c; break; default: r = c; g = 0; b = x; }
  return rgb((r + m) * 255, (g + m) * 255, (b + m) * 255);
}`,
  interp: `// Keyframes: time (s), value, ease (0 step, 1 linear, 2 smooth) for each key.
float interp(const float *k, int n, float t, bool color) {
  if (t <= k[0]) return k[1];
  for (int i = 0; i + 1 < n; i++) {
    const float *a = k + i * 3, *b = a + 3;
    if (t < b[0]) {
      float f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1;
      f = a[2] == 0 ? 0 : a[2] == 2 ? f * f * (3 - 2 * f) : f;
      if (!color) return a[1] + (b[1] - a[1]) * f;
      long ca = (long)a[1], cb = (long)b[1];
      float r = ((ca >> 16) & 255) + ((((cb >> 16) & 255) - ((ca >> 16) & 255)) * f);
      float g = ((ca >> 8) & 255) + ((((cb >> 8) & 255) - ((ca >> 8) & 255)) * f);
      float bl = (ca & 255) + (((cb & 255) - (ca & 255)) * f);
      return rgb(r, g, bl);
    }
  }
  return k[(n - 1) * 3 + 1];
}`,
  rainbow: `void rainbow(Adafruit_NeoPixel &s, float offset) {
  int n = s.numPixels();
  for (int i = 0; i < n; i++) s.setPixelColor(i, hsv(offset + i * 360.0f / n, 100, 100));
}`,
  emit: `// Events for the exhibit: "@name value" lines (Studio links them to the exhibit's rules).
void emit(const char *name, const String &v) { Serial.print('@'); Serial.print(name); Serial.print(' '); Serial.println(v); }`,
  lcd: `// 16x2 display on a PCF8574 I2C backpack.
void lcdNibble(uint8_t a, uint8_t v, uint8_t rs) {
  v = (v & 0xF0) | rs | 0x08;
  Wire.beginTransmission(a); Wire.write(v | 0x04); Wire.endTransmission();
  delayMicroseconds(1);
  Wire.beginTransmission(a); Wire.write(v); Wire.endTransmission();
  delayMicroseconds(50);
}
void lcdByte(uint8_t a, uint8_t b, uint8_t rs) { lcdNibble(a, b & 0xF0, rs); lcdNibble(a, b << 4, rs); }
void lcdInit(uint8_t a) {
  delay(50);
  for (int i = 0; i < 3; i++) { lcdNibble(a, 0x30, 0); delay(5); }
  lcdNibble(a, 0x20, 0);
  lcdByte(a, 0x28, 0); lcdByte(a, 0x0C, 0); lcdByte(a, 0x01, 0); delay(2); lcdByte(a, 0x06, 0);
}
void lcdPrint(uint8_t a, int row, const String &s) {
  lcdByte(a, 0x80 | (row ? 0x40 : 0), 0);
  for (unsigned int i = 0; i < 16; i++) lcdByte(a, i < s.length() ? s[i] : ' ', 1);
}
void lcdClear(uint8_t a) { lcdByte(a, 0x01, 0); delay(2); }`,
  seg: `// TM1637 4-digit display.
const uint8_t SEG_DIGITS[] = {0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f};
uint8_t segCode(char c) {
  if (c >= '0' && c <= '9') return SEG_DIGITS[c - '0'];
  switch (c) { case '-': return 0x40; case 'A': case 'a': return 0x77; case 'b': case 'B': return 0x7c; case 'C': case 'c': return 0x39;
    case 'd': case 'D': return 0x5e; case 'E': case 'e': return 0x79; case 'F': case 'f': return 0x71; case 'H': case 'h': return 0x76;
    case 'L': case 'l': return 0x38; case 'o': case 'O': return 0x3f; case 'P': case 'p': return 0x73; case 'U': case 'u': return 0x3e; }
  return 0;
}
void segLine(int pin, bool high) { if (high) pinMode(pin, INPUT); else { pinMode(pin, OUTPUT); digitalWrite(pin, LOW); } delayMicroseconds(40); }
void segWrite(int clk, int dio, uint8_t b) {
  for (int i = 0; i < 8; i++) { segLine(clk, false); segLine(dio, b & 1); b >>= 1; segLine(clk, true); }
  segLine(clk, false); segLine(dio, true); segLine(clk, true); segLine(clk, false);
}
void segSend(int clk, int dio, const uint8_t *d, int n) {
  segLine(dio, true); segLine(clk, true); segLine(dio, false);
  for (int i = 0; i < n; i++) segWrite(clk, dio, d[i]);
  segLine(clk, false); segLine(dio, false); segLine(clk, true); segLine(dio, true);
}
void segShow(int clk, int dio, const String &s) {
  uint8_t d[5] = {0xC0, 0, 0, 0, 0}; int n = 1;
  for (unsigned int i = 0; i < s.length() && n < 5; i++) {
    if (s[i] == '.' && n > 1) { d[n - 1] |= 0x80; continue; }
    d[n++] = segCode(s[i]);
  }
  uint8_t cmd = 0x40; segSend(clk, dio, &cmd, 1);
  segSend(clk, dio, d, 5);
  cmd = 0x8F; segSend(clk, dio, &cmd, 1);
}
String segText(float v) { String s = txt(v); if (s.length() > 4) s = s.substring(0, 4); while (s.length() < 4) s = " " + s; return s; }
String segText(const String &v) { String s = v.substring(0, 4); while (s.length() < 4) s += " "; return s; }`,
  sonar: `// HC-SR04 distance sensor, measured at most every 60 ms.
struct Sonar { int trig, echo; unsigned long at; float cm; };
float sonar(Sonar &s) {
  if (s.at == 0 || millis() - s.at >= 60) {
    s.at = millis();
    digitalWrite(s.trig, LOW); delayMicroseconds(2);
    digitalWrite(s.trig, HIGH); delayMicroseconds(10); digitalWrite(s.trig, LOW);
    unsigned long us = pulseIn(s.echo, HIGH, 25000UL);
    s.cm = us ? round(us / 5.8f) / 10.0f : 400;
  }
  return s.cm;
}`,
  dht: `// DHT11 / DHT22 temperature and humidity sensor, read at most every 2 s.
struct Dht { int pin; uint8_t kind; unsigned long at; float t, h; };
bool dhtWait(int pin, int level, unsigned long us) { unsigned long s = micros(); while (digitalRead(pin) != level) if (micros() - s > us) return false; return true; }
float dhtValue(Dht &d, char q) {
  if (d.at == 0 || millis() - d.at >= 2000) {
    d.at = millis();
    uint8_t b[5] = {0, 0, 0, 0, 0};
    pinMode(d.pin, OUTPUT); digitalWrite(d.pin, LOW); delay(d.kind == 11 ? 20 : 2);
    pinMode(d.pin, INPUT_PULLUP);
    noInterrupts();
    bool ok = dhtWait(d.pin, LOW, 120) && dhtWait(d.pin, HIGH, 120) && dhtWait(d.pin, LOW, 120);
    for (int i = 0; ok && i < 40; i++) {
      ok = dhtWait(d.pin, HIGH, 90);
      unsigned long s = micros();
      ok = ok && dhtWait(d.pin, LOW, 120);
      if (micros() - s > 45) b[i / 8] |= 1 << (7 - i % 8);
    }
    interrupts();
    if (ok && (uint8_t)(b[0] + b[1] + b[2] + b[3]) == b[4]) {
      if (d.kind == 11) { d.h = b[0]; d.t = b[2] + b[3] / 10.0f; }
      else { d.h = ((b[0] << 8) | b[1]) / 10.0f; d.t = (((b[2] & 0x7F) << 8) | b[3]) / 10.0f; if (b[2] & 0x80) d.t = -d.t; }
    }
  }
  return q == 'h' ? d.h : d.t;
}`,
  events: `// Events.
struct Edge { bool init, last, raw; unsigned long since; };
int edge(Edge &e, bool now, unsigned long db) {
  if (!e.init) { e.init = true; e.last = e.raw = now; e.since = millis(); return 0; }
  if (now != e.raw) { e.raw = now; e.since = millis(); }
  if (e.raw != e.last && millis() - e.since >= db) { e.last = e.raw; return e.last ? 1 : -1; }
  return 0;
}
struct Every { bool init; unsigned long next; };
bool every(Every &e, unsigned long ms) {
  unsigned long now = millis();
  if (!e.init) { e.init = true; e.next = now + ms; return false; }
  if ((long)(now - e.next) < 0) return false;
  e.next = now - e.next > ms ? now + ms : e.next + ms;
  return true;
}
struct Cross { bool armed; };
bool above(Cross &c, float v, float th, float hy) { if (v < th - hy) c.armed = true; if (c.armed && v > th) { c.armed = false; return true; } return false; }
bool below(Cross &c, float v, float th, float hy) { if (v > th + hy) c.armed = true; if (c.armed && v < th) { c.armed = false; return true; } return false; }
struct Change { bool init; float last; };
bool changed(Change &c, float v, float step) {
  if (!c.init) { c.init = true; c.last = v; return false; }
  if (fabs(v - c.last) < step) return false;
  c.last = v; return true;
}`,
};

const HELPER_ORDER = ['txt', 'clampf', 'pwm255', 'percent', 'percent2', 'tmp36', 'ntc', 'mapf', 'rnd', 'sgn', 'mod', 'channel', 'rgb', 'hsv', 'interp', 'rainbow', 'emit', 'lcd', 'seg', 'sonar', 'dht', 'events'];
const HELPER_NEEDS: Record<string, string[]> = { pwm255: ['clampf'], channel: ['clampf'], rgb: ['clampf'], hsv: ['rgb', 'clampf'], interp: ['rgb', 'clampf'], rainbow: ['hsv', 'rgb', 'clampf'], seg: ['txt'], emit: [] };

export function toArduino(p: LProgram, title: string): Generated {
  const board = BOARDS[p.board as keyof typeof BOARDS];
  const used = new Set<string>(['txt', 'events']);
  const need = (h: string) => {
    if (used.has(h)) return;
    used.add(h);
    for (const d of HELPER_NEEDS[h] ?? []) need(d);
  };
  const texts = textVars(p);
  const keyTables: string[] = [];
  const sonars = p.config.filter((c) => c.op === 'us');
  const dhts = p.config.filter((c) => c.op === 'dht');
  const segDio = new Map(p.config.filter((c) => c.op === 'seg').map((c) => [c.clk, c.dio]));
  const pinIsAvrAnalog = (sym: string) => ['uno', 'nano', 'mega'].includes(p.board) && /^A\d+$/.test(p.pins[sym]?.id ?? '');
  const pinRef = (sym: string) => (sym === 'LED_BUILTIN' ? 'LED_BUILTIN' : sym);

  const ex = (e: LExpr): [string, Ty] => {
    if (typeof e === 'number') return [numLit(e), 'num'];
    if (typeof e === 'string') return [`String(${quote(e)})`, 'str'];
    const n = (x: LExpr) => ex(x)[0];
    switch (e.op) {
      case 'var':
        return [cname(e.name), texts.has(e.name) ? 'str' : 'num'];
      case 'msg':
        return ['t.msg', 'num'];
      case 'millis':
        return ['(float)millis()', 'num'];
      case 'dr':
        return [`digitalRead(${pinRef(e.pin)})`, 'num'];
      case 'ar':
        return [`analogRead(${pinRef(e.pin)})`, 'num'];
      case 'us': {
        need('sonar');
        return [`sonar(SONAR_${sonars.findIndex((s) => s.trig === e.pin)})`, 'num'];
      }
      case 'dht': {
        need('dht');
        return [`dhtValue(DHT_${dhts.findIndex((d) => d.pin === e.pin)}, '${e.q}')`, 'num'];
      }
      case 'bin': {
        const [a, ta] = ex(e.a);
        const [b, tb] = ex(e.b);
        switch (e.o) {
          case '+': case '-': case '*':
            return [`(${a} ${e.o} ${b})`, 'num'];
          case '/':
            return [`((float)(${a}) / (${b}))`, 'num'];
          case '%':
            need('mod');
            return [`mod(${a}, ${b})`, 'num'];
          case '^':
            return [`pow(${a}, ${b})`, 'num'];
          case 'and':
            return [`(${a} && ${b})`, 'bool'];
          case 'or':
            return [`(${a} || ${b})`, 'bool'];
          default: {
            const op = e.o === '==' ? '==' : e.o === '!=' ? '!=' : e.o;
            if (ta === 'str' || tb === 'str') {
              need('txt');
              return [`(txt(${a}) ${op} txt(${b}))`, 'bool'];
            }
            return [`(${a} ${op} ${b})`, 'bool'];
          }
        }
      }
      case 'not':
        return [`!(${n(e.a)})`, 'bool'];
      case 'neg':
        return [`(-(${n(e.a)}))`, 'num'];
      case 'fn': {
        const args = (e.args ?? []).map(n);
        const a = (i: number) => args[i] ?? '0';
        switch (e.f) {
          case 'abs': return [`fabs(${a(0)})`, 'num'];
          case 'round': case 'floor': case 'ceil': case 'sqrt': return [`${e.f}(${a(0)})`, 'num'];
          case 'sin': case 'cos': case 'tan': return [`${e.f}((${a(0)}) * DEG_TO_RAD)`, 'num'];
          case 'min': return [`fmin(${a(0)}, ${a(1)})`, 'num'];
          case 'max': return [`fmax(${a(0)}, ${a(1)})`, 'num'];
          case 'pow': return [`pow(${a(0)}, ${a(1)})`, 'num'];
          case 'constrain': need('clampf'); return [`clampf(${a(0)}, ${a(1)}, ${a(2)})`, 'num'];
          case 'map': need('mapf'); return [`mapf(${args.join(', ')})`, 'num'];
          case 'random': need('rnd'); return [`rnd(${a(0)}, ${a(1)})`, 'num'];
          case 'sign': need('sgn'); return [`sgn(${a(0)})`, 'num'];
          case 'percent': case 'percent2': case 'channel': need(e.f); return [`${e.f}(${args.join(', ')})`, 'num'];
          case 'tmp36': need('tmp36'); return [`tmp36(${a(0)}, ${a(1)})`, 'num'];
          case 'ntc': need('ntc'); return [`ntc(${a(0)}, ${a(1)})`, 'num'];
        }
        return ['0', 'num'];
      }
      case 'rgb':
        need('rgb');
        return [`rgb(${n(e.r)}, ${n(e.g)}, ${n(e.b)})`, 'num'];
      case 'hsv':
        need('hsv');
        return [`hsv(${n(e.h)}, ${n(e.s)}, ${n(e.v)})`, 'num'];
      case 'join':
        need('txt');
        return [`(txt(${n(e.a)}) + txt(${n(e.b)}))`, 'str'];
      case 'interp': {
        need('interp');
        const keys: [number, number | string, string][] = e.keys ?? [];
        const name = `KEYS_${keyTables.length}`;
        keyTables.push(`const float ${name}[] = {${keys.map(([t, v, ease]) => `${numLit(t)}, ${numLit(typeof v === 'string' ? parseInt(v.replace('#', ''), 16) : v)}, ${ease === 'step' ? 0 : ease === 'smooth' ? 2 : 1}`).join(', ')}};`);
        return [`interp(${name}, ${keys.length}, ${n(e.t)}, ${e.color ? 'true' : 'false'})`, 'num'];
      }
    }
    return ['0', 'num'];
  };
  const num = (e: LExpr) => ex(e)[0];
  const text = (e: LExpr) => {
    need('txt');
    const [c] = ex(e);
    return typeof e === 'string' ? c : `txt(${c})`;
  };

  // Scripts.
  let maxSlots = 2;
  const scriptCode: string[] = [];
  p.scripts.forEach((s, si) => {
    const lines: string[] = [];
    let slot = 0;
    const ind = (d: number) => '  '.repeat(d);
    const block = (list: LStmt[], d: number) => {
      for (const st of list) stmt(st, d);
    };
    const stmt = (st: LStmt, d: number) => {
      const L = (x: string) => lines.push(ind(d) + x);
      switch (st.op) {
        case 'dw': {
          const v = typeof st.v === 'number' ? (st.v ? 'HIGH' : 'LOW') : `(${num(st.v)}) ? HIGH : LOW`;
          return L(`digitalWrite(${pinRef(st.pin)}, ${v});`);
        }
        case 'pw':
          need('pwm255');
          return L(`analogWrite(${pinRef(st.pin)}, pwm255(${num(st.v)}));`);
        case 'sv':
          need('clampf');
          return L(`servo_${st.pin}.write((int)round(clampf(${num(st.v)}, 0, 180)));`);
        case 'tn':
          return L(st.ms !== undefined ? `tone(${pinRef(st.pin)}, (unsigned int)(${num(st.f)}), (unsigned long)(${num(st.ms)}));` : `tone(${pinRef(st.pin)}, (unsigned int)(${num(st.f)}));`);
        case 'nt':
          return L(`noTone(${pinRef(st.pin)});`);
        case 'px':
          return L(`strip_${st.pin}.setPixelColor((uint16_t)(${num(st.i)}), (uint32_t)(${num(st.c)}));`);
        case 'pf':
          return L(`strip_${st.pin}.fill((uint32_t)(${num(st.c)}));`);
        case 'ps':
          return L(`strip_${st.pin}.show();`);
        case 'pb':
          need('pwm255');
          return L(`strip_${st.pin}.setBrightness(pwm255(${num(st.v)}));`);
        case 'rb':
          need('rainbow');
          return L(`rainbow(strip_${st.pin}, ${num(st.v)});`);
        case 'lt':
          need('lcd');
          return L(`lcdPrint(0x${Number(st.addr).toString(16)}, (int)(${num(st.row)}), ${text(st.v)});`);
        case 'lc':
          need('lcd');
          return L(`lcdClear(0x${Number(st.addr).toString(16)});`);
        case 'st':
          need('seg');
          return L(`segShow(${st.pin}, ${segDio.get(st.pin)}, segText(${num(st.v)}));`);
        case 'sc':
          need('seg');
          return L(`segShow(${st.pin}, ${segDio.get(st.pin)}, String("    "));`);
        case 'print':
          return L(`Serial.println(${text(st.v)});`);
        case 'emit':
          need('emit');
          return L(`emit(${quote(st.name)}, ${text(st.v)});`);
        case 'set':
          return L(`${cname(st.name)} = ${texts.has(st.name) ? text(st.v) : num(st.v)};`);
        case 'msg':
          return L(`t.msg = ${num(st.v)};`);
        case 'wait':
          return L(`WAIT(t, ${num(st.ms)});`);
        case 'stop':
          return L('{ t.on = false; t.pc = 0; return; }');
        case 'if':
          L(`if (${num(st.c)}) {`);
          block(st.then ?? [], d + 1);
          if (st.else?.length) {
            L('} else {');
            block(st.else, d + 1);
          }
          return L('}');
        case 'repeat': {
          const k = slot;
          slot += 2;
          maxSlots = Math.max(maxSlots, slot);
          L(`for (t.n[${k}] = 0, t.n[${k + 1}] = ${num(st.n)}; t.n[${k}] < t.n[${k + 1}]; t.n[${k}]++) {`);
          block(st.body ?? [], d + 1);
          slot -= 2;
          return L('}');
        }
        case 'forever':
          L('for (;;) {');
          block(st.body ?? [], d + 1);
          lines.push(ind(d + 1) + 'YIELD(t);');
          return L('}');
        case 'while':
        case 'until':
          L(`while (${st.op === 'until' ? '!' : ''}(${num(st.c)})) {`);
          block(st.body ?? [], d + 1);
          lines.push(ind(d + 1) + 'YIELD(t);');
          return L('}');
        case 'for': {
          const k = slot;
          slot += 2;
          maxSlots = Math.max(maxSlots, slot);
          const v = cname(st.name);
          L(`for (${v} = ${num(st.from)}, t.n[${k}] = ${num(st.to)}, t.n[${k + 1}] = ${num(st.by)}; t.n[${k + 1}] >= 0 ? ${v} <= t.n[${k}] : ${v} >= t.n[${k}]; ${v} += t.n[${k + 1}]) {`);
          block(st.body ?? [], d + 1);
          slot -= 2;
          return L('}');
        }
      }
      L(`// (${st.op} is not available on this board)`);
    };
    block(s.body, 1);
    scriptCode.push(`// ${s.name}\nvoid script${si}() {\n  Task &t = T[${si}];\n  BEGIN(t);\n${lines.join('\n')}\n  END(t);\n}`);
  });

  // Events in loop().
  const events: string[] = [];
  const startScripts: string[] = [];
  const messages: string[] = [];
  const eventDecls: string[] = [];
  p.scripts.forEach((s, i) => {
    const on = s.on;
    switch (on.on) {
      case 'start':
        startScripts.push(`  start(${i}, 0);`);
        break;
      case 'every':
        eventDecls.push(`Every EV${i};`);
        events.push(`  if (every(EV${i}, ${on.ms})) start(${i}, (float)millis());`);
        break;
      case 'rise':
      case 'fall':
        eventDecls.push(`Edge EV${i};`);
        events.push(`  if (edge(EV${i}, ${num(on.c)}, ${on.db ?? 0}) == ${on.on === 'rise' ? 1 : -1}) start(${i}, ${on.on === 'rise' ? 1 : 0});`);
        break;
      case 'above':
      case 'below':
        eventDecls.push(`Cross EV${i};`);
        events.push(`  { float x = ${num(on.v)}; if (${on.on}(EV${i}, x, ${numLit(on.th)}, ${numLit(on.hy ?? 1)})) start(${i}, x); }`);
        break;
      case 'change':
        eventDecls.push(`Change EV${i};`);
        events.push(`  { float x = ${num(on.v)}; if (changed(EV${i}, x, ${numLit(on.step ?? 1)})) start(${i}, x); }`);
        break;
      case 'message':
        messages.push(`  if (name == ${quote(on.name)}) start(${i}, value);`);
        break;
    }
  });

  // Declarations and setup.
  const libs: string[] = [];
  const includes: string[] = [];
  const decl: string[] = [];
  const setup: string[] = ['  Serial.begin(115200);'];
  if (p.board === 'esp32' || p.board === 'pico') setup.push('  analogReadResolution(10);');
  if (p.board === 'esp8266') setup.push('  analogWriteRange(255);');
  const pinDecl: string[] = [];
  for (const [sym, pin] of Object.entries(p.pins)) {
    if (sym === 'LED_BUILTIN') continue;
    const label = board.pins.find((b) => b.id === pin.id)?.label ?? pin.id;
    pinDecl.push(`const int ${sym} = ${pinIsAvrAnalog(sym) ? pin.id : pin.num};${label !== String(pin.num) ? `  // ${label}` : ''}`);
  }
  for (const c of p.config) {
    const pin = c.pin ? pinRef(c.pin) : '';
    switch (c.op) {
      case 'out': case 'pwm': case 'tone':
        setup.push(`  pinMode(${pin}, OUTPUT);`);
        break;
      case 'in':
        setup.push(`  pinMode(${pin}, INPUT);`);
        break;
      case 'pullup':
        setup.push(`  pinMode(${pin}, INPUT_PULLUP);`);
        break;
      case 'servo':
        if (!libs.length || !libs.some((l) => l.includes('Servo'))) {
          includes.push(p.board === 'esp32' ? '#include <ESP32Servo.h>' : '#include <Servo.h>');
          libs.push(p.board === 'esp32' ? 'ESP32Servo' : 'Servo');
        }
        decl.push(`Servo servo_${c.pin};`);
        setup.push(`  servo_${c.pin}.attach(${pin});`);
        break;
      case 'neo':
        if (!libs.includes('Adafruit NeoPixel')) {
          includes.push('#include <Adafruit_NeoPixel.h>');
          libs.push('Adafruit NeoPixel');
        }
        decl.push(`Adafruit_NeoPixel strip_${c.pin}(${c.count}, ${pin}, NEO_GRB + NEO_KHZ800);`);
        setup.push(`  strip_${c.pin}.begin();`, `  strip_${c.pin}.show();`);
        break;
      case 'lcd':
        need('lcd');
        if (!includes.includes('#include <Wire.h>')) includes.push('#include <Wire.h>');
        if (p.board === 'esp32' || p.board === 'esp8266') setup.push(`  Wire.begin(${c.sda}, ${c.scl});`);
        else if (p.board === 'pico') setup.push(`  Wire.setSDA(${c.sda});`, `  Wire.setSCL(${c.scl});`, '  Wire.begin();');
        else setup.push('  Wire.begin();');
        setup.push(`  lcdInit(0x${Number(c.addr).toString(16)});`);
        break;
      case 'seg':
        need('seg');
        setup.push(`  segShow(${c.clk}, ${c.dio}, String("    "));`);
        break;
      case 'us': {
        need('sonar');
        const i = sonars.indexOf(c);
        decl.push(`Sonar SONAR_${i} = {${c.trig}, ${c.echo}, 0, 400};`);
        setup.push(`  pinMode(${c.trig}, OUTPUT);`, `  pinMode(${c.echo}, INPUT);`);
        break;
      }
      case 'dht': {
        need('dht');
        decl.push(`Dht DHT_${dhts.indexOf(c)} = {${pin}, ${c.kind}, 0, 22, 50};`);
        break;
      }
    }
  }
  setup.push('  randomSeed(micros());');
  const vars = p.vars.map((v) => (texts.has(v.name) ? `String ${cname(v.name)} = ${quote(String(v.value ?? ''))};` : `float ${cname(v.name)} = ${numLit(Number(v.value) || 0)};`));

  const helperCode = HELPER_ORDER.filter((h) => used.has(h)).map((h) => CPP_HELPERS[h]);
  const parts = p.parts.map((q) => `//   ${q.name}: ${q.label}${q.pins ? ` on ${q.pins}` : ''}`);
  const code = [
    `// ${title}`,
    `// Made with OpenExhibit Studio for ${board.name}. Upload with Arduino IDE or Arduino CLI.`,
    ...(libs.length ? [`// Libraries: ${libs.join(', ')} (Library Manager).`] : []),
    ...(parts.length ? ['// Parts:', ...parts] : []),
    '',
    ...includes,
    ...(includes.length ? [''] : []),
    ...pinDecl,
    ...(pinDecl.length ? [''] : []),
    ...(vars.length ? ['// Variables', ...vars, ''] : []),
    ...helperCode.flatMap((h) => [h, '']),
    ...decl,
    ...(decl.length ? [''] : []),
    ...keyTables,
    ...(keyTables.length ? [''] : []),
    '// Scripts run side by side: WAIT pauses only its own script.',
    'struct Task { int pc; unsigned long at; bool on, waited; float msg; float n[' + maxSlots + ']; };',
    `Task T[${Math.max(1, p.scripts.length)}];`,
    '#define BEGIN(t) switch ((t).pc) { case 0:',
    '#define WAIT(t, ms) do { (t).at = millis() + (unsigned long)(ms); (t).waited = true; (t).pc = __LINE__; case __LINE__: if ((long)(millis() - (t).at) < 0) return; } while (0)',
    '#define YIELD(t) do { if ((t).waited) { (t).waited = false; break; } (t).pc = __LINE__; return; case __LINE__:; } while (0)',
    '#define END(t) } (t).on = false; (t).pc = 0',
    'void start(int i, float msg) { if (!T[i].on) { T[i].on = true; T[i].pc = 0; T[i].waited = false; T[i].msg = msg; } }',
    '',
    ...scriptCode.flatMap((s) => [s, '']),
    ...eventDecls,
    ...(eventDecls.length ? [''] : []),
    ...(messages.length
      ? [
          '// Messages from the exhibit: "name value" lines.',
          'void onMessage(const String &name, float value) {',
          ...messages,
          '}',
          'String msgLine;',
          'void readMessages() {',
          '  while (Serial.available()) {',
          '    char ch = Serial.read();',
          "    if (ch == '\\n' || ch == '\\r') {",
          "      int sp = msgLine.indexOf(' ');",
          '      if (msgLine.length()) onMessage(sp < 0 ? msgLine : msgLine.substring(0, sp), sp < 0 ? 1 : msgLine.substring(sp + 1).toFloat());',
          '      msgLine = "";',
          '    } else if (msgLine.length() < 64) msgLine += ch;',
          '  }',
          '}',
          '',
        ]
      : []),
    'void setup() {',
    ...setup,
    ...startScripts,
    '}',
    '',
    'void loop() {',
    ...events,
    ...(messages.length ? ['  readMessages();'] : []),
    ...p.scripts.map((_, i) => `  if (T[${i}].on) script${i}();`),
    '}',
    '',
  ].join('\n');
  return { lang: 'cpp', code, libs };
}

// ---------------------------------------------------------------- MicroPython

const PY_HELPERS = `def txt(v):
    if isinstance(v, str):
        return v
    if v == int(v):
        return str(int(v))
    return ('%.2f' % v).rstrip('0').rstrip('.')


def clampf(x, a, b):
    return a if x < a else b if x > b else x


def percent(raw):
    return round(raw * 100 / 1023)


def percent2(raw):
    return round(raw * 200 / 1023 - 100)


def tmp36(raw, volts):
    return round((raw * volts / 1023 - 0.5) * 1000) / 10


def ntc(raw, high):
    raw = min(1022, max(1, raw))
    r = 10000 * (1023 / raw - 1) if high else 10000 * raw / (1023 - raw)
    return round((1 / (1 / 298.15 + math.log(r / 10000) / 3950) - 273.15) * 10) / 10


def mapf(x, a, b, c, d):
    return c if b == a else c + (x - a) * (d - c) / (b - a)


def rnd(a, b):
    lo, hi = round(min(a, b)), round(max(a, b))
    return lo + int(urandom.getrandbits(16) * (hi - lo + 1) / 65536)


def sgn(x):
    return -1 if x < 0 else 1


def mod(a, b):
    return 0 if b == 0 else a % abs(b)


def channel(c, i):
    return ((int(c) >> (16 - 8 * int(clampf(i, 0, 2)))) & 255) * 100 / 255


def rgb(r, g, b):
    return (int(clampf(round(r), 0, 255)) << 16) | (int(clampf(round(g), 0, 255)) << 8) | int(clampf(round(b), 0, 255))


def hsv(h, s, v):
    h = (h % 360) / 60
    s, v = clampf(s / 100, 0, 1), clampf(v / 100, 0, 1)
    c = v * s
    x = c * (1 - abs(h % 2 - 1))
    m = v - c
    r, g, b = [(c, x, 0), (x, c, 0), (0, c, x), (0, x, c), (x, 0, c), (c, 0, x)][min(5, int(h))]
    return rgb((r + m) * 255, (g + m) * 255, (b + m) * 255)


def interp(keys, t, color):
    if t <= keys[0][0]:
        return keys[0][1]
    for (ta, va, ea), (tb, vb, _) in zip(keys, keys[1:]):
        if t < tb:
            f = (t - ta) / (tb - ta) if tb > ta else 1
            f = 0 if ea == 0 else f * f * (3 - 2 * f) if ea == 2 else f
            if not color:
                return va + (vb - va) * f
            ch = lambda c, sh: (int(c) >> sh) & 255
            return rgb(*[ch(va, sh) + (ch(vb, sh) - ch(va, sh)) * f for sh in (16, 8, 0)])
    return keys[-1][1]
`;

const PY_RUNTIME = `# ---- board
_objs = {}


def _release(n):
    o = _objs.pop(n, None)
    if isinstance(o, PWM):
        o.deinit()


def _pwm(n, freq):
    o = _objs.get(n)
    if not isinstance(o, PWM):
        _release(n)
        o = _objs[n] = PWM(Pin(n))
    if o.freq() != freq:
        o.freq(freq)
    return o


def dw(n, v):
    o = _objs.get(n)
    if not isinstance(o, Pin):
        _release(n)
        o = _objs[n] = Pin(n, Pin.OUT)
    o.value(1 if v else 0)


def pw(n, pct):
    _pwm(n, 1000).duty_u16(int(clampf(pct, 0, 100) * 655.35))


def sv(n, angle):
    _pwm(n, 50).duty_u16(int((500 + clampf(angle, 0, 180) * 2000 / 180) * 65535 / 20000))


_tone_until = {}


def tn(n, f, ms=0):
    _pwm(n, int(clampf(f, 31, 20000))).duty_u16(32768)
    _tone_until[n] = time.ticks_add(time.ticks_ms(), int(ms)) if ms > 0 else None


def nt(n):
    _tone_until.pop(n, None)
    _release(n)


def dr(n):
    return _objs[n].value() if isinstance(_objs.get(n), Pin) else Pin(n, Pin.IN).value()


_adc = {}


def ar(n):
    if n not in _adc:
        _adc[n] = ${'ADC_MAKE'}
    return _adc[n].read_u16() >> 6
`;

export function toMicroPython(p: LProgram, title: string): Generated {
  const board = BOARDS[p.board as keyof typeof BOARDS];
  const texts = textVars(p);
  const sonars = p.config.filter((c) => c.op === 'us');
  const dhts = p.config.filter((c) => c.op === 'dht');
  const segDio = new Map(p.config.filter((c) => c.op === 'seg').map((c) => [c.clk, c.dio]));
  const pyName = (n: string) => 'v_' + n.replace(/[^A-Za-z0-9_]/g, '_');
  const uses = new Set<string>();

  const ex = (e: LExpr): string => {
    if (typeof e === 'number') return numLit(e);
    if (typeof e === 'string') return quote(e);
    switch (e.op) {
      case 'var': return pyName(e.name);
      case 'msg': return 'msg';
      case 'millis': return 'time.ticks_diff(time.ticks_ms(), T0)';
      case 'dr': return `dr(${e.pin})`;
      case 'ar': return `ar(${e.pin})`;
      case 'us': uses.add('sonar'); return `sonar(${sonars.findIndex((s) => s.trig === e.pin)})`;
      case 'dht': uses.add('dht'); return `dht_value(${dhts.findIndex((d) => d.pin === e.pin)}, '${e.q}')`;
      case 'bin': {
        const a = ex(e.a);
        const b = ex(e.b);
        switch (e.o) {
          case '/': return `(${a} / ${b} if ${b} else 0)`;
          case '%': return `mod(${a}, ${b})`;
          case '^': return `(${a} ** ${b})`;
          case 'and': return `(${a} and ${b})`;
          case 'or': return `(${a} or ${b})`;
          case '==': case '!=': {
            const ts = typeof e.a === 'string' || typeof e.b === 'string' || (typeof e.a === 'object' && e.a.op === 'join') || (typeof e.b === 'object' && e.b.op === 'join');
            return ts ? `(txt(${a}) ${e.o} txt(${b}))` : `(${a} ${e.o} ${b})`;
          }
          default: return `(${a} ${e.o} ${b})`;
        }
      }
      case 'not': return `(not ${ex(e.a)})`;
      case 'neg': return `(-${ex(e.a)})`;
      case 'fn': {
        const a = (e.args ?? []).map(ex);
        switch (e.f) {
          case 'abs': return `abs(${a[0]})`;
          case 'round': return `round(${a[0]})`;
          case 'floor': case 'ceil': case 'sqrt': return `math.${e.f}(${a[0]})`;
          case 'sin': case 'cos': case 'tan': return `math.${e.f}(math.radians(${a[0]}))`;
          case 'min': return `min(${a[0]}, ${a[1]})`;
          case 'max': return `max(${a[0]}, ${a[1]})`;
          case 'pow': return `(${a[0]} ** ${a[1]})`;
          case 'constrain': return `clampf(${a.join(', ')})`;
          case 'map': return `mapf(${a.join(', ')})`;
          case 'random': return `rnd(${a[0]}, ${a[1]})`;
          case 'sign': return `sgn(${a[0]})`;
          case 'percent': case 'percent2': case 'channel': case 'tmp36': case 'ntc': return `${e.f}(${a.join(', ')})`;
        }
        return '0';
      }
      case 'rgb': return `rgb(${ex(e.r)}, ${ex(e.g)}, ${ex(e.b)})`;
      case 'hsv': return `hsv(${ex(e.h)}, ${ex(e.s)}, ${ex(e.v)})`;
      case 'join': return `(txt(${ex(e.a)}) + txt(${ex(e.b)}))`;
      case 'interp': {
        const keys: [number, number | string, string][] = e.keys ?? [];
        const k = keys.map(([t, v, ease]) => `(${numLit(t)}, ${numLit(typeof v === 'string' ? parseInt(v.replace('#', ''), 16) : v)}, ${ease === 'step' ? 0 : ease === 'smooth' ? 2 : 1})`).join(', ');
        return `interp((${k},), ${ex(e.t)}, ${e.color ? 'True' : 'False'})`;
      }
    }
    return '0';
  };

  const allVars = p.vars.map((v) => pyName(v.name));
  const scripts: string[] = [];
  p.scripts.forEach((s, si) => {
    const lines: string[] = [];
    const block = (list: LStmt[], d: number) => {
      if (!list.length) lines.push('    '.repeat(d) + 'pass');
      for (const st of list) stmt(st, d);
    };
    const stmt = (st: LStmt, d: number) => {
      const L = (x: string) => lines.push('    '.repeat(d) + x);
      switch (st.op) {
        case 'dw': return L(`dw(${st.pin}, ${ex(st.v)})`);
        case 'pw': return L(`pw(${st.pin}, ${ex(st.v)})`);
        case 'sv': return L(`sv(${st.pin}, ${ex(st.v)})`);
        case 'tn': return L(st.ms !== undefined ? `tn(${st.pin}, ${ex(st.f)}, ${ex(st.ms)})` : `tn(${st.pin}, ${ex(st.f)})`);
        case 'nt': return L(`nt(${st.pin})`);
        case 'px': uses.add('neo'); return L(`px(${st.pin}, ${ex(st.i)}, ${ex(st.c)})`);
        case 'pf': uses.add('neo'); return L(`pf(${st.pin}, ${ex(st.c)})`);
        case 'ps': uses.add('neo'); return L(`ps(${st.pin})`);
        case 'pb': uses.add('neo'); return L(`BRIGHT[${st.pin}] = clampf(${ex(st.v)}, 0, 100)`);
        case 'rb': uses.add('neo'); return L(`rainbow(${st.pin}, ${ex(st.v)})`);
        case 'lt': uses.add('lcd'); return L(`lcd_text(${st.addr}, int(${ex(st.row)}), txt(${ex(st.v)}))`);
        case 'lc': uses.add('lcd'); return L(`lcd_clear(${st.addr})`);
        case 'st': uses.add('seg'); return L(`seg_show(${st.pin}, ${segDio.get(st.pin)}, seg_text(${ex(st.v)}))`);
        case 'sc': uses.add('seg'); return L(`seg_show(${st.pin}, ${segDio.get(st.pin)}, '    ')`);
        case 'print': return L(`print(txt(${ex(st.v)}))`);
        case 'emit': return L(`print('@' + ${quote(st.name)}, txt(${ex(st.v)}))`);
        case 'set': return L(`${pyName(st.name)} = ${ex(st.v)}`);
        case 'msg': return L(`msg = ${ex(st.v)}`);
        case 'wait': return L(`await asyncio.sleep_ms(int(${ex(st.ms)}))`);
        case 'stop': return L('return');
        case 'if':
          L(`if ${ex(st.c)}:`);
          block(st.then ?? [], d + 1);
          if (st.else?.length) {
            L('else:');
            block(st.else, d + 1);
          }
          return;
        case 'repeat':
          L(`for _ in range(int(${ex(st.n)})):`);
          return block(st.body ?? [], d + 1);
        case 'forever':
          L('while True:');
          block(st.body ?? [], d + 1);
          return lines.push('    '.repeat(d + 1) + 'await asyncio.sleep_ms(0)');
        case 'while':
        case 'until':
          L(`while ${st.op === 'until' ? 'not ' : ''}${ex(st.c)}:`);
          block(st.body ?? [], d + 1);
          return lines.push('    '.repeat(d + 1) + 'await asyncio.sleep_ms(0)');
        case 'for': {
          const v = pyName(st.name);
          const [to, by] = [`_to${d}`, `_by${d}`];
          L(`${v} = ${ex(st.from)}`);
          L(`${to}, ${by} = ${ex(st.to)}, ${ex(st.by)}`);
          L(`while (${v} <= ${to}) if ${by} >= 0 else (${v} >= ${to}):`);
          block(st.body ?? [], d + 1);
          return lines.push('    '.repeat(d + 1) + `${v} += ${by} if ${by} else 1`);
        }
      }
      L(`pass  # (${st.op} is not available on this board)`);
    };
    block(s.body, 1);
    const globals = allVars.length ? [`    global ${allVars.join(', ')}`] : [];
    scripts.push([`# ${s.name}`, `async def script${si}(msg):`, ...globals, ...lines].join('\n'));
  });

  const pinDecl = Object.entries(p.pins).map(([sym, pin]) => {
    const label = board.pins.find((b) => b.id === pin.id)?.label ?? pin.id;
    const val = pin.num === 255 ? (p.board === 'pico' ? "'LED'" : '2') : String(pin.num);
    return `${sym} = ${val}${label !== String(pin.num) ? `  # ${label}` : ''}`;
  });
  const setup: string[] = [];
  const decl: string[] = [];
  for (const c of p.config) {
    switch (c.op) {
      case 'out': setup.push(`    _objs[${c.pin}] = Pin(${c.pin}, Pin.OUT, value=0)`); break;
      case 'in': setup.push(`    _objs[${c.pin}] = Pin(${c.pin}, Pin.IN)`); break;
      case 'pullup': setup.push(`    _objs[${c.pin}] = Pin(${c.pin}, Pin.IN, Pin.PULL_UP)`); break;
      case 'neo': uses.add('neo'); setup.push(`    STRIPS[${c.pin}] = neopixel.NeoPixel(Pin(${c.pin}), ${c.count})`, `    BRIGHT[${c.pin}] = 100`); break;
      case 'lcd': uses.add('lcd'); setup.push(`    lcd_init(${c.addr}, ${c.sda}, ${c.scl})`); break;
      case 'seg': uses.add('seg'); setup.push(`    seg_show(${c.clk}, ${c.dio}, '    ')`); break;
      case 'us': uses.add('sonar'); decl.push(`SONARS.append([Pin(${c.trig}, Pin.OUT, value=0), Pin(${c.echo}, Pin.IN), 0, 400])`); break;
      case 'dht': uses.add('dht'); decl.push(`DHTS.append([dht.${Number(c.kind) === 11 ? 'DHT11' : 'DHT22'}(Pin(${c.pin})), 0, 22, 50])`); break;
    }
  }
  const adcMake = p.board === 'esp8266' ? 'ADC(0)' : p.board === 'esp32' ? 'ADC(Pin(n), atten=ADC.ATTN_11DB)' : 'ADC(Pin(n))';
  const extras: string[] = [];
  if (uses.has('neo')) {
    extras.push(`STRIPS = {}
BRIGHT = {}
_BUF = {}


def px(n, i, c):
    s = STRIPS[n]
    i = int(i)
    if 0 <= i < len(s):
        _BUF.setdefault(n, [0] * len(s))[i] = int(c)


def pf(n, c):
    _BUF[n] = [int(c)] * len(STRIPS[n])


def rainbow(n, offset):
    k = len(STRIPS[n])
    _BUF[n] = [hsv(offset + i * 360 / k, 100, 100) for i in range(k)]


def ps(n):
    s, f = STRIPS[n], BRIGHT.get(n, 100) / 100
    for i, c in enumerate(_BUF.get(n, [0] * len(s))):
        s[i] = (int(((c >> 16) & 255) * f), int(((c >> 8) & 255) * f), int((c & 255) * f))
    s.write()
`);
  }
  if (uses.has('lcd')) {
    extras.push(`_LCD = {}


def _lcd_nibble(a, v, rs):
    v = (v & 0xF0) | rs | 0x08
    _LCD[a].writeto(a, bytes([v | 0x04]))
    _LCD[a].writeto(a, bytes([v]))


def _lcd_byte(a, b, rs):
    _lcd_nibble(a, b & 0xF0, rs)
    _lcd_nibble(a, (b << 4) & 0xF0, rs)


def lcd_init(a, sda, scl):
    _LCD[a] = SoftI2C(sda=Pin(sda), scl=Pin(scl), freq=100000)
    time.sleep_ms(50)
    for _ in range(3):
        _lcd_nibble(a, 0x30, 0)
        time.sleep_ms(5)
    _lcd_nibble(a, 0x20, 0)
    for b in (0x28, 0x0C, 0x01, 0x06):
        _lcd_byte(a, b, 0)
    time.sleep_ms(2)


def lcd_text(a, row, s):
    _lcd_byte(a, 0x80 | (0x40 if row else 0), 0)
    for ch in (s + ' ' * 16)[:16]:
        _lcd_byte(a, ord(ch) if ord(ch) < 128 else 63, 1)


def lcd_clear(a):
    _lcd_byte(a, 0x01, 0)
    time.sleep_ms(2)
`);
  }
  if (uses.has('seg')) {
    extras.push(`_SEG = [0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F]
_SEG_L = {'-': 0x40, 'A': 0x77, 'B': 0x7C, 'C': 0x39, 'D': 0x5E, 'E': 0x79, 'F': 0x71, 'H': 0x76, 'L': 0x38, 'O': 0x3F, 'P': 0x73, 'U': 0x3E}


def _seg_line(n, high):
    if high:
        Pin(n, Pin.IN)
    else:
        Pin(n, Pin.OUT, value=0)
    time.sleep_us(40)


def _seg_send(clk, dio, data):
    _seg_line(dio, True)
    _seg_line(clk, True)
    _seg_line(dio, False)
    for b in data:
        for _ in range(8):
            _seg_line(clk, False)
            _seg_line(dio, b & 1)
            b >>= 1
            _seg_line(clk, True)
        _seg_line(clk, False)
        _seg_line(dio, True)
        _seg_line(clk, True)
        _seg_line(clk, False)
    _seg_line(clk, False)
    _seg_line(dio, False)
    _seg_line(clk, True)
    _seg_line(dio, True)


def seg_show(clk, dio, s):
    d = []
    for c in s:
        if c == '.' and d:
            d[-1] |= 0x80
        elif len(d) < 4:
            d.append(_SEG[ord(c) - 48] if '0' <= c <= '9' else _SEG_L.get(c.upper(), 0))
    _seg_send(clk, dio, [0x40])
    _seg_send(clk, dio, [0xC0] + (d + [0, 0, 0, 0])[:4])
    _seg_send(clk, dio, [0x8F])


def seg_text(v):
    s = txt(v)
    return ('%4s' % s[:4]) if not isinstance(v, str) else ('%-4s' % s[:4])
`);
  }
  if (uses.has('sonar')) {
    extras.push(`SONARS = []


def sonar(i):
    s = SONARS[i]
    if s[2] == 0 or time.ticks_diff(time.ticks_ms(), s[2]) >= 60:
        s[2] = time.ticks_ms()
        s[0].value(1)
        time.sleep_us(10)
        s[0].value(0)
        t = time_pulse_us(s[1], 1, 25000)
        s[3] = round(t / 5.8) / 10 if t > 0 else 400
    return s[3]
`);
  }
  if (uses.has('dht')) {
    extras.push(`DHTS = []


def dht_value(i, q):
    d = DHTS[i]
    if d[1] == 0 or time.ticks_diff(time.ticks_ms(), d[1]) >= 2000:
        d[1] = time.ticks_ms()
        try:
            d[0].measure()
            d[2], d[3] = d[0].temperature(), d[0].humidity()
        except OSError:
            pass
    return d[3] if q == 'h' else d[2]
`);
  }

  const events: string[] = [];
  const decls: string[] = [];
  const starts: string[] = [];
  const messages: string[] = [];
  p.scripts.forEach((s, i) => {
    const on = s.on;
    switch (on.on) {
      case 'start': starts.push(`    start(${i}, 0)`); break;
      case 'every': decls.push(`    ev${i} = Every(${on.ms})`); events.push(`        if ev${i}.due():`, `            start(${i}, time.ticks_ms())`); break;
      case 'rise':
      case 'fall':
        decls.push(`    ev${i} = Edge(${on.db ?? 0})`);
        events.push(`        if ev${i}.update(${ex(on.c)}) == ${on.on === 'rise' ? 1 : -1}:`, `            start(${i}, ${on.on === 'rise' ? 1 : 0})`);
        break;
      case 'above':
      case 'below':
        decls.push(`    ev${i} = Cross(${numLit(on.th)}, ${numLit(on.hy ?? 1)}, ${on.on === 'above' ? 'True' : 'False'})`);
        events.push(`        x = ${ex(on.v)}`, `        if ev${i}.update(x):`, `            start(${i}, x)`);
        break;
      case 'change':
        decls.push(`    ev${i} = Change(${numLit(on.step ?? 1)})`);
        events.push(`        x = ${ex(on.v)}`, `        if ev${i}.update(x):`, `            start(${i}, x)`);
        break;
      case 'message':
        messages.push(`    if name == ${quote(on.name)}:`, `        start(${i}, value)`);
        break;
    }
  });

  const code = [
    `# ${title}`,
    `# Made with OpenExhibit Studio for ${board.name} (MicroPython). Copy it to the board as main.py.`,
    ...p.parts.map((q) => `#   ${q.name}: ${q.label}${q.pins ? ` on ${q.pins}` : ''}`),
    'import asyncio',
    'import math',
    'import sys',
    'import time',
    'import urandom',
    'from machine import ADC, PWM, Pin, SoftI2C, time_pulse_us',
    ...(uses.has('neo') ? ['import neopixel'] : []),
    ...(uses.has('dht') ? ['import dht'] : []),
    '',
    ...pinDecl,
    '',
    ...p.vars.map((v) => `${pyName(v.name)} = ${typeof v.value === 'string' || texts.has(v.name) ? quote(String(v.value ?? '')) : numLit(Number(v.value) || 0)}`),
    'T0 = time.ticks_ms()',
    '',
    PY_HELPERS,
    PY_RUNTIME.replace('ADC_MAKE', adcMake),
    ...extras,
    ...decl,
    '',
    '# ---- events',
    `class Edge:
    def __init__(self, db):
        self.db, self.last, self.raw, self.since = db, None, None, 0

    def update(self, now):
        now = bool(now)
        t = time.ticks_ms()
        if self.last is None:
            self.last = self.raw = now
            return 0
        if now != self.raw:
            self.raw, self.since = now, t
        if self.raw != self.last and time.ticks_diff(t, self.since) >= self.db:
            self.last = self.raw
            return 1 if self.last else -1
        return 0


class Every:
    def __init__(self, ms):
        self.ms, self.next = ms, time.ticks_add(time.ticks_ms(), ms)

    def due(self):
        t = time.ticks_ms()
        if time.ticks_diff(t, self.next) < 0:
            return False
        self.next = time.ticks_add(t, self.ms) if time.ticks_diff(t, self.next) > self.ms else time.ticks_add(self.next, self.ms)
        return True


class Cross:
    def __init__(self, th, hy, up):
        self.th, self.hy, self.up, self.armed = th, hy, up, False

    def update(self, v):
        if self.up:
            if v < self.th - self.hy:
                self.armed = True
            fire = self.armed and v > self.th
        else:
            if v > self.th + self.hy:
                self.armed = True
            fire = self.armed and v < self.th
        if fire:
            self.armed = False
        return fire


class Change:
    def __init__(self, step):
        self.step, self.last = step, None

    def update(self, v):
        if self.last is None:
            self.last = v
            return False
        if abs(v - self.last) < self.step:
            return False
        self.last = v
        return True
`,
    '',
    '# ---- scripts run side by side',
    ...scripts.flatMap((s) => [s, '', '']),
    `SCRIPTS = [${p.scripts.map((_, i) => `script${i}`).join(', ')}]`,
    '_running = [False] * len(SCRIPTS)',
    '',
    '',
    'async def _run(i, msg):',
    '    try:',
    '        await SCRIPTS[i](msg)',
    '    finally:',
    '        _running[i] = False',
    '',
    '',
    'def start(i, msg):',
    '    if not _running[i]:',
    '        _running[i] = True',
    '        asyncio.create_task(_run(i, msg))',
    '',
    '',
    'def on_message(name, value):',
    ...(messages.length ? messages : ['    pass']),
    '',
    '',
    'try:',
    '    import select',
    '    _poll = select.poll()',
    '    _poll.register(sys.stdin, select.POLLIN)',
    'except Exception:',
    '    _poll = None',
    '_line = []',
    '',
    '',
    'def read_messages():',
    '    while _poll and _poll.poll(0):',
    '        ch = sys.stdin.read(1)',
    '        if not ch:',
    '            break',
    "        if ch in '\\r\\n':",
    "            text = ''.join(_line).strip()",
    '            del _line[:]',
    '            if text:',
    "                name, _, value = text.partition(' ')",
    '                try:',
    '                    value = float(value) if value else 1',
    '                except ValueError:',
    '                    pass',
    '                on_message(name, value)',
    '        elif len(_line) < 64:',
    '            _line.append(ch)',
    '',
    '',
    'async def main():',
    ...(setup.length ? setup : ['    pass']),
    ...decls,
    ...starts,
    '    while True:',
    ...events,
    '        for n, until in list(_tone_until.items()):',
    '            if until is not None and time.ticks_diff(time.ticks_ms(), until) >= 0:',
    '                nt(n)',
    '        read_messages()',
    '        await asyncio.sleep_ms(5)',
    '',
    '',
    'asyncio.run(main())',
    '',
  ].join('\n');
  return { lang: 'micropython', code, libs: [] };
}

export function generate(p: LProgram, title: string, lang: 'cpp' | 'micropython'): Generated {
  return lang === 'cpp' ? toArduino(p, title) : toMicroPython(p, title);
}

export { exprWalk };
