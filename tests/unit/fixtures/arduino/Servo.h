#pragma once
#include "Arduino.h"
struct Servo {
  int pin = -1;
  void attach(int p) { pin = p; }
  void detach() { pin = -1; }
  bool attached() { return pin >= 0; }
  void writeMicroseconds(int us) { char b[64]; snprintf(b, sizeof b, "servo %d %d", pin, us); fakeLog.push_back(b); }
};
