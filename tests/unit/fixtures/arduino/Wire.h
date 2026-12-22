#pragma once
#include "Arduino.h"
struct FakeWire {
  std::string cur;
  void begin() {}
  void beginTransmission(int a) { char b[16]; snprintf(b, sizeof b, "i2c %02x:", a); cur = b; }
  void write(int v) { char b[8]; snprintf(b, sizeof b, " %d", v & 255); cur += b; }
  int endTransmission() { fakeLog.push_back(cur); return 0; }
};
extern FakeWire Wire;
