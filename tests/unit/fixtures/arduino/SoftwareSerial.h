// A host stand-in for SoftwareSerial: what is written to it is recorded (as "uart <rx>: bytes in hex").
#pragma once
#include "Arduino.h"
struct SoftwareSerial {
  int rx, tx;
  SoftwareSerial(int r, int t) : rx(r), tx(t) {}
  void begin(long) {}
  size_t write(const uint8_t *b, size_t n) {
    std::string s = "uart " + std::to_string(rx) + ":";
    char h[8];
    for (size_t i = 0; i < n; i++) { snprintf(h, sizeof h, " %02X", b[i]); s += h; }
    fakeLog.push_back("t" + std::to_string(fakeMillis) + " " + s);
    return n;
  }
};
