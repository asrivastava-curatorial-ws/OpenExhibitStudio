// A host stand-in for the Arduino API, so firmware can be compiled and run in tests (records what it does).
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cmath>
#include <string>
#include <deque>
#include <vector>
#define HIGH 1
#define LOW 0
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define PROGMEM
#define F(s) (s)
#define memcpy_P memcpy
typedef bool boolean;
typedef uint8_t byte;
extern unsigned long fakeMillis;
extern std::vector<std::string> fakeLog;
inline unsigned long millis() { return fakeMillis; }
inline unsigned long micros() { return fakeMillis * 1000UL; }
inline void delay(unsigned long) {}
inline void delayMicroseconds(unsigned int) {}
inline void pinMode(int, int) {}
inline void digitalWrite(int p, int v) { char b[64]; snprintf(b, sizeof b, "dw %d %d", p, v); fakeLog.push_back(b); }
inline int digitalRead(int) { return HIGH; }
inline void analogWrite(int p, int v) { char b[64]; snprintf(b, sizeof b, "aw %d %d", p, v); fakeLog.push_back(b); }
struct FakeSerial {
  std::deque<uint8_t> in;
  std::string out;
  void begin(long) {}
  int available() { return (int)in.size(); }
  int read() { int b = in.front(); in.pop_front(); return b; }
  void println(const char *s) { out += s; out += "\n"; }
  void write(const uint8_t *, int) {}
};
extern FakeSerial Serial;
