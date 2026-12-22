// ExhibitLive: live-test firmware for OpenExhibit Studio's circuit designer.
//
// Upload it once (Studio → Circuits → Test on board → Prepare board). Studio then runs your
// program on the computer and this firmware carries out each pin command and reports the inputs,
// so you can try a circuit on real parts before uploading the finished program.
//
// One command per line at 115200 baud ('n' is the Arduino pin or GPIO number; 255 = on-board LED):
//   ?                hello            -> "ExhibitLive 1 <board>"
//   M n o|i|u|a      pin mode: output, input, input with pull-up, analogue input (reported)
//   W n 0|1          digital write    P n 0..255   PWM
//   S n angle        servo            T n Hz ms    tone (ms 0: until t)   t n   stop tone
//   N n count        NeoPixels        X n first rrggbb…   set pixels      Y n   show
//   L addr sda scl   16x2 I2C display l addr row text      C addr          clear
//   G clk dio        TM1637 display   g clk text   (spaces as _)
//   U trig echo      distance sensor  H n 11|22    DHT temperature/humidity sensor
//   R                everything off
// Reports: "d n 0|1", "a n 0..1023", "u trig cm", "h n °C %", "err text".
//
// Needs the "Adafruit NeoPixel" library, plus "Servo" (AVR) or "ESP32Servo" (ESP32).
// Studio → Circuits → Board tools installs them.

#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_NeoPixel.h>
#if defined(ARDUINO_ARCH_ESP32)
#include <ESP32Servo.h>
#else
#include <Servo.h>
#endif

#if defined(ARDUINO_AVR_MEGA2560)
#define BOARD "mega"
#define MAXP 70
#elif defined(ARDUINO_AVR_NANO)
#define BOARD "nano"
#define MAXP 22
#elif defined(ARDUINO_ARCH_AVR)
#define BOARD "uno"
#define MAXP 20
#elif defined(ARDUINO_ARCH_ESP32)
#define BOARD "esp32"
#define MAXP 40
#elif defined(ARDUINO_ARCH_ESP8266)
#define BOARD "esp8266"
#define MAXP 18
#elif defined(ARDUINO_ARCH_RP2040)
#define BOARD "pico"
#define MAXP 30
#else
#define BOARD "arduino"
#define MAXP 40
#endif

#ifndef LED_BUILTIN
#define LED_BUILTIN 13
#endif

enum : uint8_t { M_NONE, M_OUT, M_IN, M_PULLUP, M_ADC };

uint8_t mode[MAXP];
int16_t lastVal[MAXP];
unsigned long lastSent[MAXP];

Servo servos[6];
int16_t servoPin[6];
uint8_t nServos = 0;

Adafruit_NeoPixel *strips[3];
int16_t stripPin[3];
uint8_t nStrips = 0;

uint8_t lcdAddr[2];
TwoWire *lcdBus[2];
uint8_t nLcd = 0;

int16_t segClk[2], segDio[2];
uint8_t nSeg = 0;

int16_t usTrig[3], usEcho[3];
uint8_t nUs = 0, usNext = 0;
unsigned long usAt = 0;

int16_t dhtPin[2];
uint8_t dhtKind[2];
uint8_t nDht = 0, dhtNext = 0;
unsigned long dhtAt = 0;

int16_t tonePin[4];
uint8_t nTones = 0;

char line[240];
uint8_t len = 0;

// The text after the command letter and `tokens` numbers.
char *after(char *s, uint8_t tokens) {
  char *p = s + 1;
  for (uint8_t i = 0; i < tokens; i++) { while (*p == ' ') p++; while (*p && *p != ' ') p++; }
  if (*p == ' ') p++;
  return p;
}

int pinOf(long n) { return n == 255 ? LED_BUILTIN : (int)n; }
bool tracked(long n) { return n >= 0 && n < MAXP; }

// ---------------------------------------------------------------- 16x2 display (PCF8574 backpack)

void lcdNibble(TwoWire *w, uint8_t a, uint8_t v, uint8_t rs) {
  v = (v & 0xF0) | rs | 0x08;
  w->beginTransmission(a); w->write(v | 0x04); w->endTransmission();
  delayMicroseconds(1);
  w->beginTransmission(a); w->write(v); w->endTransmission();
  delayMicroseconds(50);
}
void lcdByte(TwoWire *w, uint8_t a, uint8_t b, uint8_t rs) { lcdNibble(w, a, b & 0xF0, rs); lcdNibble(w, a, b << 4, rs); }
void lcdInit(TwoWire *w, uint8_t a) {
  delay(50);
  for (uint8_t i = 0; i < 3; i++) { lcdNibble(w, a, 0x30, 0); delay(5); }
  lcdNibble(w, a, 0x20, 0);
  lcdByte(w, a, 0x28, 0); lcdByte(w, a, 0x0C, 0); lcdByte(w, a, 0x01, 0); delay(2); lcdByte(w, a, 0x06, 0);
}
void lcdText(TwoWire *w, uint8_t a, uint8_t row, const char *s) {
  lcdByte(w, a, 0x80 | (row ? 0x40 : 0), 0);
  for (uint8_t i = 0; i < 16; i++) { char c = *s ? *s++ : ' '; lcdByte(w, a, (uint8_t)c, 1); }
}

// ---------------------------------------------------------------- TM1637 4-digit display

const uint8_t DIGITS[] = {0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f};
uint8_t segCode(char c) {
  if (c >= '0' && c <= '9') return DIGITS[c - '0'];
  switch (c) {
    case '-': return 0x40; case 'A': case 'a': return 0x77; case 'b': case 'B': return 0x7c;
    case 'C': case 'c': return 0x39; case 'd': case 'D': return 0x5e; case 'E': case 'e': return 0x79;
    case 'F': case 'f': return 0x71; case 'H': case 'h': return 0x76; case 'L': case 'l': return 0x38;
    case 'o': case 'O': return 0x3f; case 'P': case 'p': return 0x73; case 'U': case 'u': return 0x3e;
  }
  return 0;
}
// Open-drain lines: drive low, or let the module's pull-up raise them.
void segLine(int pin, bool high) { if (high) pinMode(pin, INPUT); else { pinMode(pin, OUTPUT); digitalWrite(pin, LOW); } delayMicroseconds(40); }
void segStart(int clk, int dio) { segLine(dio, true); segLine(clk, true); segLine(dio, false); }
void segStop(int clk, int dio) { segLine(clk, false); segLine(dio, false); segLine(clk, true); segLine(dio, true); }
void segWrite(int clk, int dio, uint8_t b) {
  for (uint8_t i = 0; i < 8; i++) { segLine(clk, false); segLine(dio, b & 1); b >>= 1; segLine(clk, true); }
  segLine(clk, false); segLine(dio, true); segLine(clk, true); segLine(clk, false);
}
void segShow(int clk, int dio, const char *s) {
  uint8_t d[4] = {0, 0, 0, 0}; uint8_t n = 0;
  for (; *s && n < 4; s++) {
    if (*s == '.' && n > 0) { d[n - 1] |= 0x80; continue; }
    d[n++] = segCode(*s == '_' ? ' ' : *s);
  }
  segStart(clk, dio); segWrite(clk, dio, 0x40); segStop(clk, dio);
  segStart(clk, dio); segWrite(clk, dio, 0xC0); for (uint8_t i = 0; i < 4; i++) segWrite(clk, dio, d[i]); segStop(clk, dio);
  segStart(clk, dio); segWrite(clk, dio, 0x8F); segStop(clk, dio);
}

// ---------------------------------------------------------------- DHT11 / DHT22

bool waitLevel(int pin, int level, unsigned long us) {
  unsigned long s = micros();
  while (digitalRead(pin) != level) if (micros() - s > us) return false;
  return true;
}
bool dhtRead(int pin, uint8_t kind, float &t, float &h) {
  uint8_t d[5] = {0, 0, 0, 0, 0};
  pinMode(pin, OUTPUT); digitalWrite(pin, LOW);
  delay(kind == 11 ? 20 : 2);
  pinMode(pin, INPUT_PULLUP);
  noInterrupts();
  bool ok = waitLevel(pin, LOW, 120) && waitLevel(pin, HIGH, 120) && waitLevel(pin, LOW, 120);
  for (uint8_t i = 0; ok && i < 40; i++) {
    ok = waitLevel(pin, HIGH, 90);
    unsigned long s = micros();
    ok = ok && waitLevel(pin, LOW, 120);
    if (micros() - s > 45) d[i / 8] |= 1 << (7 - i % 8);
  }
  interrupts();
  if (!ok || (uint8_t)(d[0] + d[1] + d[2] + d[3]) != d[4]) return false;
  if (kind == 11) { h = d[0]; t = d[2] + d[3] / 10.0; }
  else { h = ((d[0] << 8) | d[1]) / 10.0; t = (((d[2] & 0x7F) << 8) | d[3]) / 10.0; if (d[2] & 0x80) t = -t; }
  return true;
}

// ---------------------------------------------------------------- commands

void reset() {
  for (uint8_t i = 0; i < nServos; i++) servos[i].detach();
  nServos = 0;
  for (uint8_t i = 0; i < nStrips; i++) { strips[i]->clear(); strips[i]->show(); delete strips[i]; }
  nStrips = 0; nLcd = 0; nSeg = 0; nUs = 0; nDht = 0;
  for (uint8_t i = 0; i < nTones; i++) noTone(tonePin[i]);
  nTones = 0;
  for (int p = 0; p < MAXP; p++) {
    if (mode[p] == M_OUT) digitalWrite(p, LOW);
    mode[p] = M_NONE;
  }
  digitalWrite(LED_BUILTIN, LOW);
}

int servoFor(int pin) {
  for (uint8_t i = 0; i < nServos; i++) if (servoPin[i] == pin) return i;
  if (nServos >= 6) return -1;
  servoPin[nServos] = pin;
  servos[nServos].attach(pin);
  return nServos++;
}

Adafruit_NeoPixel *stripFor(int pin) {
  for (uint8_t i = 0; i < nStrips; i++) if (stripPin[i] == pin) return strips[i];
  return 0;
}

uint8_t hexv(char c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }

void command(char *s) {
  char cmd = s[0];
  char *rest = s + 1;
  long a = strtol(rest, &rest, 10);
  long b = strtol(rest, &rest, 10);
  long c = strtol(rest, &rest, 10);
  int pin = pinOf(a);
  switch (cmd) {
    case '?': Serial.println(F("ExhibitLive 1 " BOARD)); break;
    case 'R': reset(); break;
    case 'M': {
      char m = *after(s, 1);
      uint8_t md = m == 'o' ? M_OUT : m == 'u' ? M_PULLUP : m == 'a' ? M_ADC : M_IN;
      if (md == M_OUT) pinMode(pin, OUTPUT); else if (md == M_PULLUP) pinMode(pin, INPUT_PULLUP); else if (md == M_IN) pinMode(pin, INPUT);
      if (tracked(a)) { mode[a] = md; lastVal[a] = -1; lastSent[a] = 0; }
      break;
    }
    case 'W': pinMode(pin, OUTPUT); digitalWrite(pin, b ? HIGH : LOW); if (tracked(a)) mode[a] = M_OUT; break;
    case 'P': pinMode(pin, OUTPUT); analogWrite(pin, constrain(b, 0, 255)); if (tracked(a)) mode[a] = M_OUT; break;
    case 'S': { int i = servoFor(pin); if (i >= 0) servos[i].write(constrain(b, 0, 180)); else Serial.println(F("err too many servos")); break; }
    case 'T': {
      bool known = false;
      for (uint8_t i = 0; i < nTones; i++) known |= tonePin[i] == pin;
      if (!known && nTones < 4) tonePin[nTones++] = pin;
      if (c > 0) tone(pin, b, c); else tone(pin, b);
      if (tracked(a)) mode[a] = M_OUT;
      break;
    }
    case 't': noTone(pin); break;
    case 'N': {
      if (stripFor(pin) || nStrips >= 3) break;
      Adafruit_NeoPixel *n = new Adafruit_NeoPixel(constrain(b, 1, 300), pin, NEO_GRB + NEO_KHZ800);
      n->begin(); n->clear(); n->show();
      stripPin[nStrips] = pin; strips[nStrips++] = n;
      break;
    }
    case 'X': {
      Adafruit_NeoPixel *n = stripFor(pin);
      if (!n) break;
      char *p = after(s, 2);
      for (long i = b; p[0] && p[1] && p[2] && p[3] && p[4] && p[5]; i++, p += 6) {
        uint32_t col = 0;
        for (uint8_t k = 0; k < 6; k++) col = (col << 4) | hexv(p[k]);
        n->setPixelColor(i, col);
      }
      break;
    }
    case 'Y': { Adafruit_NeoPixel *n = stripFor(pin); if (n) n->show(); break; }
    case 'L': {
      if (nLcd >= 2) break;
      TwoWire *w = &Wire;
#if defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_ESP8266)
      Wire.begin((int)b, (int)c);
#elif defined(ARDUINO_ARCH_RP2040)
      if (b % 4 == 2) w = &Wire1;
      w->setSDA(b); w->setSCL(c); w->begin();
#else
      Wire.begin();
#endif
      lcdAddr[nLcd] = a; lcdBus[nLcd] = w; nLcd++;
      lcdInit(w, a);
      break;
    }
    case 'l': {
      for (uint8_t i = 0; i < nLcd; i++) if (lcdAddr[i] == a) {
        lcdText(lcdBus[i], a, b, after(s, 2));
      }
      break;
    }
    case 'C': for (uint8_t i = 0; i < nLcd; i++) if (lcdAddr[i] == a) { lcdByte(lcdBus[i], a, 0x01, 0); delay(2); } break;
    case 'G': if (nSeg < 2) { segClk[nSeg] = pin; segDio[nSeg] = pinOf(b); segShow(pin, pinOf(b), "    "); nSeg++; } break;
    case 'g': {
      char *p = after(s, 1);
      for (uint8_t i = 0; i < nSeg; i++) if (segClk[i] == pin) segShow(segClk[i], segDio[i], p);
      break;
    }
    case 'U': if (nUs < 3) { usTrig[nUs] = pin; usEcho[nUs] = pinOf(b); pinMode(pin, OUTPUT); pinMode(pinOf(b), INPUT); nUs++; } break;
    case 'H': if (nDht < 2) { dhtPin[nDht] = pin; dhtKind[nDht] = b == 11 ? 11 : 22; nDht++; dhtAt = millis() - 1500; } break;
  }
}

void setup() {
  Serial.begin(115200);
#if defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_RP2040)
  analogReadResolution(10);
#endif
#if defined(ARDUINO_ARCH_ESP8266)
  analogWriteRange(255);
#endif
  pinMode(LED_BUILTIN, OUTPUT);
  for (int p = 0; p < MAXP; p++) { mode[p] = M_NONE; lastVal[p] = -1; lastSent[p] = 0; }
  Serial.println(F("ExhibitLive 1 " BOARD));
}

void loop() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (len) { line[len] = 0; command(line); len = 0; }
    } else if (len < sizeof(line) - 1) {
      line[len++] = ch;
    }
  }
  unsigned long now = millis();
  for (int p = 0; p < MAXP; p++) {
    uint8_t m = mode[p];
    if (m == M_IN || m == M_PULLUP) {
      int v = digitalRead(p);
      if (v != lastVal[p] || now - lastSent[p] > 1000) {
        lastVal[p] = v; lastSent[p] = now;
        Serial.print(F("d ")); Serial.print(p); Serial.print(' '); Serial.println(v);
      }
    } else if (m == M_ADC && now - lastSent[p] >= 20) {
      int v = analogRead(p);
      if (abs(v - lastVal[p]) >= 3 || now - lastSent[p] > 1000) {
        lastVal[p] = v; lastSent[p] = now;
        Serial.print(F("a ")); Serial.print(p); Serial.print(' '); Serial.println(v);
      }
    }
  }
  if (nUs && now - usAt >= 60) {
    usAt = now;
    uint8_t i = usNext++ % nUs;
    digitalWrite(usTrig[i], LOW); delayMicroseconds(2);
    digitalWrite(usTrig[i], HIGH); delayMicroseconds(10); digitalWrite(usTrig[i], LOW);
    unsigned long us = pulseIn(usEcho[i], HIGH, 25000UL);
    Serial.print(F("u ")); Serial.print(usTrig[i]); Serial.print(' '); Serial.println(us ? us / 58.0 : 400.0, 1);
  }
  if (nDht && now - dhtAt >= 2000) {
    dhtAt = now;
    uint8_t i = dhtNext++ % nDht;
    float t, h;
    if (dhtRead(dhtPin[i], dhtKind[i], t, h)) {
      Serial.print(F("h ")); Serial.print(dhtPin[i]); Serial.print(' '); Serial.print(t, 1); Serial.print(' '); Serial.println(h, 1);
    } else {
      Serial.println(F("err the temperature sensor does not answer"));
    }
  }
}
