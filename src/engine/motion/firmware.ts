// The ExhibitMotion firmware (Arduino C++; Uno, Nano, Mega, ESP32, ESP8266, Pico): servos on pins and on PCA9685
// boards, steppers (step and direction), PWM and digital outputs, driven live from the computer over USB, and —
// when a rig is baked in — its animations played on their own: buttons start them, an idle one loops, a DFPlayer
// Mini plays their sound.
//
// Live protocol (bytes; the servo command is the same as a Pololu Maestro's compact protocol):
//   0x84 ch lo hi             servo target in quarter microseconds (lo, hi: 7 bits each; 0 = off).
//                             ch 0–63: a pin; 64–127: PCA9685 output (64 + 16 × board + output), board i at 0x40 + i.
//   0xA1 ch lo hi             PWM 0–255 on a pin
//   0xA2 ch v                 digital out (0 or 1)
//   0xA3 ch dir en            a stepper: step pin ch, direction pin, enable pin (127: none)
//   0xA4 ch b0 b1 b2 b3       stepper target (28 bits, 7 a byte, low first, offset by 2^27)
//   0xA5 ch s0 s1 s2 a0 a1 a2 stepper speed and acceleration (steps/s, steps/s², 21 bits each)
//   0xAA                      hello: the board answers “ExhibitMotion 1”
//   0xAB                      stop the baked show (live commands also pause it for 3 s)

import type { MotionChannel, MotionRig } from '../../shared/model';
import { resolveHandles, toUnits } from './curve';

const OUTPUTS = String.raw`
#include <Wire.h>
#if defined(ESP32)
  #define EM_LEDC 1
#elif defined(ARDUINO_ARCH_ESP8266)
  #include <Servo.h>
#else
  #include <Servo.h>
#endif

#define EM_PINS 64
#define EM_PCA_BOARDS 4

// ---------------------------------------------------------------- servos on pins
#if defined(EM_LEDC)
static int8_t emLedc[EM_PINS];
static uint8_t emLedcNext = 0;
static void emServoPin(uint8_t pin, uint16_t qus) {
  if (pin >= EM_PINS) return;
  if (qus == 0) {
    if (emLedc[pin] >= 0) {
      #if ESP_ARDUINO_VERSION_MAJOR >= 3
      ledcWrite(pin, 0);
      #else
      ledcWrite(emLedc[pin], 0);
      #endif
    }
    return;
  }
  if (emLedc[pin] < 0) {
    if (emLedcNext >= 16) return;
    emLedc[pin] = emLedcNext++;
    #if ESP_ARDUINO_VERSION_MAJOR >= 3
    ledcAttach(pin, 50, 14);
    #else
    ledcSetup(emLedc[pin], 50, 14);
    ledcAttachPin(pin, emLedc[pin]);
    #endif
  }
  uint32_t duty = (uint32_t)qus * 16383UL / 80000UL;
  #if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, duty);
  #else
  ledcWrite(emLedc[pin], duty);
  #endif
}
#else
static Servo emServo[EM_PINS];
static void emServoPin(uint8_t pin, uint16_t qus) {
  if (pin >= EM_PINS) return;
  if (qus == 0) {
    if (emServo[pin].attached()) emServo[pin].detach();
    return;
  }
  if (!emServo[pin].attached()) emServo[pin].attach(pin);
  emServo[pin].writeMicroseconds(qus / 4);
}
#endif

// ---------------------------------------------------------------- PCA9685 boards
static bool emPcaReady[EM_PCA_BOARDS];
static void emPcaWrite(uint8_t board, uint8_t reg, uint8_t v) {
  Wire.beginTransmission(0x40 + board);
  Wire.write(reg);
  Wire.write(v);
  Wire.endTransmission();
}
static void emPcaInit(uint8_t board) {
  static bool wire = false;
  if (!wire) { Wire.begin(); wire = true; }
  emPcaWrite(board, 0x00, 0x10);          // sleep
  emPcaWrite(board, 0xFE, 121);           // 25 MHz / (4096 × 50 Hz) − 1
  emPcaWrite(board, 0x00, 0x00);          // wake
  delay(1);
  emPcaWrite(board, 0x00, 0xA0);          // restart, auto-increment
  emPcaReady[board] = true;
}
static void emServoPca(uint8_t out, uint16_t qus) {
  uint8_t board = out / 16, n = out % 16;
  if (board >= EM_PCA_BOARDS) return;
  if (!emPcaReady[board]) emPcaInit(board);
  uint16_t off = qus == 0 ? 0 : (uint16_t)((uint32_t)qus * 4096UL / 80000UL);
  Wire.beginTransmission(0x40 + board);
  Wire.write(0x06 + 4 * n);
  Wire.write(0);
  Wire.write(0);
  Wire.write(off & 0xFF);
  Wire.write(qus == 0 ? 0x10 : (off >> 8));          // 0x10: fully off
  Wire.endTransmission();
}

static void emServo1(uint8_t ch, uint16_t qus) {
  if (ch < 64) emServoPin(ch, qus);
  else emServoPca(ch - 64, qus);
}

// ---------------------------------------------------------------- steppers
struct EmStepper {
  int8_t step, dir, en;
  long pos, target;
  float speed, maxSpeed, accel, owed;
  unsigned long last;
};
#define EM_STEPPERS 8
static EmStepper emSt[EM_STEPPERS];
static uint8_t emStN = 0;
static EmStepper *emStepper(uint8_t pin) {
  for (uint8_t i = 0; i < emStN; i++) if (emSt[i].step == (int8_t)pin) return &emSt[i];
  return 0;
}
static void emStepperSetup(uint8_t pin, uint8_t dir, uint8_t en) {
  EmStepper *s = emStepper(pin);
  if (!s) {
    if (emStN >= EM_STEPPERS) return;
    s = &emSt[emStN++];
    s->pos = s->target = 0;
    s->speed = 0;
    s->maxSpeed = 800;
    s->accel = 1600;
    s->owed = 0;
  }
  s->step = pin;
  s->dir = dir;
  s->en = en == 127 ? -1 : en;
  s->last = micros();
  pinMode(pin, OUTPUT);
  pinMode(dir, OUTPUT);
  if (s->en >= 0) { pinMode(s->en, OUTPUT); digitalWrite(s->en, LOW); }
}
static void emStepperRun(EmStepper &s) {
  unsigned long now = micros();
  float dt = (now - s.last) * 1e-6f;
  s.last = now;
  if (dt > 0.05f) dt = 0.05f;
  long togo = s.target - s.pos;
  float want = 0;
  if (togo != 0) {
    float lim = sqrtf(2.0f * s.accel * fabsf((float)togo));
    want = (togo > 0 ? 1.0f : -1.0f) * (lim < s.maxSpeed ? lim : s.maxSpeed);
  }
  float dv = s.accel * dt;
  if (s.speed < want) s.speed = (s.speed + dv > want) ? want : s.speed + dv;
  else s.speed = (s.speed - dv < want) ? want : s.speed - dv;
  if (fabsf(s.speed) < 1.0f && togo == 0) { s.speed = 0; s.owed = 0; return; }
  s.owed += fabsf(s.speed) * dt;
  int d = s.speed > 0 ? 1 : -1;
  while (s.owed >= 1.0f) {
    s.owed -= 1.0f;
    if ((d > 0 && s.pos >= s.target) || (d < 0 && s.pos <= s.target)) { s.owed = 0; break; }
    digitalWrite(s.dir, d > 0 ? HIGH : LOW);
    digitalWrite(s.step, HIGH);
    delayMicroseconds(3);
    digitalWrite(s.step, LOW);
    s.pos += d;
  }
}

// ---------------------------------------------------------------- live commands
static uint8_t emBuf[8];
static uint8_t emLen = 0, emNeed = 0;
static unsigned long emLiveAt = 0;
static uint8_t emArgs(uint8_t op) {
  switch (op) {
    case 0x84: case 0xA1: case 0xA3: return 3;
    case 0xA2: return 2;
    case 0xA4: return 5;
    case 0xA5: return 7;
    case 0xAA: case 0xAB: return 0;
  }
  return 255;
}
static void emStopShow();
static void emCommand() {
  uint8_t op = emBuf[0];
  emLiveAt = millis();
  switch (op) {
    case 0x84: emServo1(emBuf[1], (uint16_t)emBuf[2] | ((uint16_t)emBuf[3] << 7)); break;
    case 0xA1: pinMode(emBuf[1], OUTPUT); analogWrite(emBuf[1], (emBuf[2] | (emBuf[3] << 7)) & 255); break;
    case 0xA2: pinMode(emBuf[1], OUTPUT); digitalWrite(emBuf[1], emBuf[2] ? HIGH : LOW); break;
    case 0xA3: emStepperSetup(emBuf[1], emBuf[2], emBuf[3]); break;
    case 0xA4: {
      EmStepper *s = emStepper(emBuf[1]);
      long v = (long)emBuf[2] | ((long)emBuf[3] << 7) | ((long)emBuf[4] << 14) | ((long)emBuf[5] << 21);
      if (s) s->target = v - 134217728L;
      break;
    }
    case 0xA5: {
      EmStepper *s = emStepper(emBuf[1]);
      if (s) {
        s->maxSpeed = (float)((long)emBuf[2] | ((long)emBuf[3] << 7) | ((long)emBuf[4] << 14));
        s->accel = (float)((long)emBuf[5] | ((long)emBuf[6] << 7) | ((long)emBuf[7] << 14));
      }
      break;
    }
    case 0xAA: Serial.println(F("ExhibitMotion 1")); break;
    case 0xAB: emStopShow(); break;
  }
}
static void emSerial() {
  while (Serial.available()) {
    uint8_t b = Serial.read();
    if (b & 0x80) {
      emBuf[0] = b;
      emLen = 1;
      emNeed = emArgs(b);
      if (emNeed == 255) { emLen = 0; continue; }
    } else if (emLen > 0 && emLen < 8) {
      emBuf[emLen++] = b;
    } else continue;
    if (emLen == emNeed + 1) { emCommand(); emLen = 0; }
  }
}
`;

/** C++ for a value 0–1 → int16 ×10000 and back. */
const q = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 10000)));
const qt = (s: number) => Math.max(-32767, Math.min(32767, Math.round(s * 1000)));

function channelLine(ch: MotionChannel): string {
  const kind = { servo: 0, stepper: 1, pwm: 2, digital: 3, dmx: 9, dmx16: 9 }[ch.kind];
  const lo = toUnits({ ...ch, invert: false }, 0), hi = toUnits({ ...ch, invert: false }, 1);
  const [a, b] = ch.invert ? [hi, lo] : [lo, hi];
  return `  { ${kind}, ${ch.channel}, ${ch.dirPin ?? -1}, ${ch.enablePin ?? -1}, ${a}L, ${b}L, ${q(ch.home)}, ${Math.max(0, Math.round(ch.speed))}L },`;
}

/** The firmware: live driving only, or with a rig's animations baked in. */
export function motionSketch(rig?: MotionRig): string {
  const lines: string[] = [
    '// ExhibitMotion — made by OpenExhibit Studio (GPL-3.0-or-later).',
    rig ? `// The animations of “${rig.name.replace(/[^\x20-\x7e]/g, '?')}”, played on their own; also driven live over USB.` : '// Driven live over USB from OpenExhibit Studio (Motion workspace).',
    '',
    OUTPUTS,
  ];
  if (!rig) {
    lines.push(
      'static void emStopShow() {}',
      'void setup() {',
      '  Serial.begin(115200);',
      '  #if defined(EM_LEDC)',
      '  for (uint8_t i = 0; i < EM_PINS; i++) emLedc[i] = -1;',
      '  #endif',
      '}',
      'void loop() {',
      '  emSerial();',
      '  for (uint8_t i = 0; i < emStN; i++) emStepperRun(emSt[i]);',
      '}',
    );
    return lines.join('\n');
  }
  const chans = rig.channels.filter((c) => c.kind !== 'dmx' && c.kind !== 'dmx16' && rig.controllers.find((k) => k.id === c.controller)?.kind === 'board');
  const keyRows: string[] = [];
  const trackRows: string[] = [];
  const clipRows: string[] = [];
  rig.clips.forEach((clip, ci) => {
    const first = trackRows.length;
    chans.forEach((ch, chi) => {
      const tr = clip.tracks.find((t) => t.channel === ch.id && !t.mute && t.keys.length);
      if (!tr) return;
      const h = resolveHandles(tr.keys);
      const k0 = keyRows.length;
      tr.keys.forEach((k, i) => {
        const mode = k.mode === 'step' ? 3 : k.mode === 'linear' ? 2 : 0;
        keyRows.push(`  { ${Math.round(k.t * 1000)}UL, ${q(k.v)}, ${qt(h[i].inT)}, ${q(h[i].inV)}, ${qt(h[i].outT)}, ${q(h[i].outV)}, ${mode} },`);
      });
      trackRows.push(`  { ${chi}, ${k0}, ${tr.keys.length} },`);
    });
    // The card's track starts with the animation or later (it cannot start part-way in).
    const snd = clip.audio?.asset ? Math.max(0, Math.round((clip.audio.offset ?? 0) * 1000)) : 0;
    clipRows.push(`  { ${Math.round(clip.duration * 1000)}UL, ${clip.loop ? 1 : 0}, ${first}, ${trackRows.length - first}, ${clip.audio?.asset ? ci + 1 : 0}, ${snd}UL },  // ${clip.name.replace(/[^\x20-\x7e]/g, '?')}`);
  });
  const idle = rig.idle ? rig.clips.findIndex((c) => c.id === rig.idle) : -1;
  const triggers = (rig.triggers ?? []).map((t) => [t.pin, rig.clips.findIndex((c) => c.id === t.clip)] as [number, number]).filter(([, c]) => c >= 0);
  const df = rig.player;
  lines.push(
    '',
    '// ---------------------------------------------------------------- the rig and its animations',
    '// Channel kinds: 0 servo (quarter µs), 1 stepper (steps), 2 PWM, 3 digital.',
    'struct EmChan { int8_t kind; int16_t ch; int8_t dir, en; long lo, hi; int16_t home; long speed; };',
    'struct EmKey { unsigned long t; int16_t v, inT, inV, outT, outV; uint8_t mode; };',
    'struct EmTrack { uint8_t chan; uint16_t first, count; };',
    'struct EmClip { unsigned long ms; uint8_t loop; uint16_t first, count; uint8_t track; unsigned long snd; };',
    `#define EM_CHANS ${chans.length}`,
    `const EmChan emChans[${Math.max(1, chans.length)}] = {`,
    ...(chans.length ? chans.map(channelLine) : ['  { 3, 0, -1, -1, 0L, 0L, 0, 0L },']),
    '};',
    `const EmKey emKeys[${Math.max(1, keyRows.length)}] PROGMEM = {`,
    ...(keyRows.length ? keyRows : ['  { 0UL, 0, 0, 0, 0, 0, 0 },']),
    '};',
    `const EmTrack emTracks[${Math.max(1, trackRows.length)}] PROGMEM = {`,
    ...(trackRows.length ? trackRows : ['  { 0, 0, 0 },']),
    '};',
    `#define EM_CLIPS ${rig.clips.length}`,
    `const EmClip emClips[${Math.max(1, clipRows.length)}] PROGMEM = {`,
    ...(clipRows.length ? clipRows : ['  { 0UL, 0, 0, 0, 0 },']),
    '};',
    `#define EM_IDLE ${idle}`,
    `const uint8_t emTrig[][2] = { ${triggers.length ? triggers.map(([p, c]) => `{ ${p}, ${c} }`).join(', ') : '{ 255, 0 }'} };`,
    `#define EM_TRIGS ${triggers.length}`,
    df ? `#define EM_DF_RX ${df.rx}\n#define EM_DF_TX ${df.tx}` : '',
    String.raw`
static int8_t emClip = -1;
static unsigned long emStart = 0;
static float emNow[EM_CHANS > 0 ? EM_CHANS : 1];
static unsigned long emLast = 0;
static unsigned long emTrigAt[EM_TRIGS > 0 ? EM_TRIGS : 1];

#if defined(EM_DF_RX)
  #if defined(ESP32)
    #define EM_DF Serial2
  #else
    #include <SoftwareSerial.h>
    static SoftwareSerial emDfSerial(EM_DF_RX, EM_DF_TX);
    #define EM_DF emDfSerial
  #endif
static void emDf(uint8_t cmd, uint16_t arg) {
  uint8_t b[10] = { 0x7E, 0xFF, 0x06, cmd, 0x00, (uint8_t)(arg >> 8), (uint8_t)arg, 0, 0, 0xEF };
  uint16_t sum = 0;
  for (uint8_t i = 1; i < 7; i++) sum += b[i];
  sum = 0 - sum;
  b[7] = sum >> 8;
  b[8] = sum & 0xFF;
  EM_DF.write(b, 10);
}
#endif

static EmKey emKey(uint16_t i) { EmKey k; memcpy_P(&k, &emKeys[i], sizeof(k)); return k; }

static float emSegment(const EmKey &a, const EmKey &b, float t) {
  float dt = (b.t - a.t) / 1000.0f;
  float v0 = a.v / 10000.0f, v3 = b.v / 10000.0f;
  if (dt <= 0) return v3;
  if (a.mode == 3) return v0;
  float x = t - a.t / 1000.0f;
  if (a.mode == 2) return v0 + (v3 - v0) * x / dt;
  float x1 = a.outT / 1000.0f, x2 = dt + b.inT / 1000.0f;
  if (x1 < 0) x1 = 0; if (x1 > dt) x1 = dt;
  if (x2 < 0) x2 = 0; if (x2 > dt) x2 = dt;
  float y1 = v0 + a.outV / 10000.0f, y2 = v3 + b.inV / 10000.0f;
  float lo = 0, hi = 1, u = x / dt;
  for (uint8_t i = 0; i < 24; i++) {
    float w = 1 - u;
    float bx = 3 * w * w * u * x1 + 3 * w * u * u * x2 + u * u * u * dt;
    if (bx < x) lo = u; else hi = u;
    u = (lo + hi) / 2;
  }
  float w = 1 - u;
  return w * w * w * v0 + 3 * w * w * u * y1 + 3 * w * u * u * y2 + u * u * u * v3;
}

static float emTrackValue(const EmTrack &tr, float t) {
  EmKey a = emKey(tr.first);
  if (t <= a.t / 1000.0f || tr.count == 1) return a.v / 10000.0f;
  for (uint16_t i = 1; i < tr.count; i++) {
    EmKey b = emKey(tr.first + i);
    if (t < b.t / 1000.0f) return emSegment(a, b, t);
    a = b;
  }
  return a.v / 10000.0f;
}

static void emOutput(uint8_t i, float v, float dt) {
  const EmChan &c = emChans[i];
  if (v < 0) v = 0; if (v > 1) v = 1;
  float want = c.lo + (c.hi - c.lo) * v;
  float units = c.lo + (c.hi - c.lo) * emNow[i];
  if (c.speed > 0) {
    float step = c.speed * dt;
    if (want > units + step) want = units + step;
    if (want < units - step) want = units - step;
  }
  emNow[i] = (c.hi == c.lo) ? 0 : (want - c.lo) / (float)(c.hi - c.lo);
  switch (c.kind) {
    case 0: emServo1(c.ch, (uint16_t)(want * 4 + 0.5f)); break;
    case 1: { EmStepper *s = emStepper(c.ch); if (s) s->target = (long)want; break; }
    case 2: analogWrite(c.ch, (int)want); break;
    case 3: digitalWrite(c.ch, want >= 0.5f * (c.lo + c.hi) ? HIGH : LOW); break;
  }
}

#if defined(EM_DF_RX)
static uint8_t emSnd = 0;
static unsigned long emSndAt = 0;
#endif

static void emPlay(int8_t clip) {
  emClip = clip;
  emStart = millis();
#if defined(EM_DF_RX)
  emSnd = 0;
#endif
  if (clip < 0) return;
  EmClip c; memcpy_P(&c, &emClips[clip], sizeof(c));
#if defined(EM_DF_RX)
  if (c.track) { emSnd = c.track; emSndAt = emStart + c.snd; }   // /mp3/0001.mp3 … on the card
#endif
}

static void emStopShow() { emClip = -1; }

void setup() {
  Serial.begin(115200);
  #if defined(EM_LEDC)
  for (uint8_t i = 0; i < EM_PINS; i++) emLedc[i] = -1;
  #endif
#if defined(EM_DF_RX)
  #if defined(ESP32)
  EM_DF.begin(9600, SERIAL_8N1, EM_DF_RX, EM_DF_TX);
  #else
  EM_DF.begin(9600);
  #endif
  delay(500);
  emDf(0x06, 25);
#endif
  for (uint8_t i = 0; i < EM_TRIGS; i++) pinMode(emTrig[i][0], INPUT_PULLUP);
  for (uint8_t i = 0; i < EM_CHANS; i++) {
    const EmChan &c = emChans[i];
    if (c.kind == 1) emStepperSetup(c.ch, c.dir, c.en < 0 ? 127 : c.en);
    if (c.kind == 2 || c.kind == 3) pinMode(c.ch, OUTPUT);
    emNow[i] = c.home / 10000.0f;
    emOutput(i, emNow[i], 0);
  }
  emPlay(EM_IDLE);
  emLast = millis();
}

void loop() {
  emSerial();
  for (uint8_t i = 0; i < emStN; i++) emStepperRun(emSt[i]);
  unsigned long now = millis();
#if defined(EM_DF_RX)
  if (emSnd && (long)(now - emSndAt) >= 0) { emDf(0x12, emSnd); emSnd = 0; }
#endif
  for (uint8_t i = 0; i < EM_TRIGS; i++) {
    if (digitalRead(emTrig[i][0]) == LOW && now - emTrigAt[i] > 400) {
      emTrigAt[i] = now;
      emPlay(emTrig[i][1]);
    }
  }
  if (now - emLast < 20) return;
  float dt = (now - emLast) / 1000.0f;
  emLast = now;
  // Live commands from the computer pause the show for a while.
  if (emLiveAt && now - emLiveAt < 3000) return;
  if (emClip < 0) { if (EM_IDLE >= 0) emPlay(EM_IDLE); else return; }
  EmClip c; memcpy_P(&c, &emClips[emClip], sizeof(c));
  float t = (now - emStart) / 1000.0f;
  if (t > c.ms / 1000.0f) {
    if (c.loop) { emPlay(emClip); t = 0; }
    else { emPlay(EM_IDLE); return; }
  }
  bool done[EM_CHANS > 0 ? EM_CHANS : 1];
  for (uint8_t i = 0; i < EM_CHANS; i++) done[i] = false;
  for (uint16_t k = 0; k < c.count; k++) {
    EmTrack tr; memcpy_P(&tr, &emTracks[c.first + k], sizeof(tr));
    emOutput(tr.chan, emTrackValue(tr, t), dt);
    done[tr.chan] = true;
  }
  for (uint8_t i = 0; i < EM_CHANS; i++) if (!done[i]) emOutput(i, emChans[i].home / 10000.0f, dt);
}
`,
  );
  return lines.join('\n');
}

/** Boards the firmware is built for (Arduino CLI board names). */
export const MOTION_BOARDS: [string, string][] = [
  ['arduino:avr:uno', 'Arduino Uno'], ['arduino:avr:nano', 'Arduino Nano'], ['arduino:avr:mega', 'Arduino Mega 2560'],
  ['esp32:esp32:esp32', 'ESP32'], ['esp8266:esp8266:nodemcuv2', 'ESP8266 (NodeMCU)'], ['rp2040:rp2040:rpipico', 'Raspberry Pi Pico'],
];
