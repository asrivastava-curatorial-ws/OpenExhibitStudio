// Runs the firmware on the host: commands come from stdin as numbers (bytes) or "t <ms>" (time) or "loop <n>";
// what the firmware does is printed.
#include "Arduino.h"
#include <iostream>
#include <sstream>
unsigned long fakeMillis = 0;
std::vector<std::string> fakeLog;
FakeSerial Serial;
#include "Wire.h"
FakeWire Wire;
void setup();
void loop();
int main() {
  setup();
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream is(line);
    std::string w;
    is >> w;
    if (w == "t") { unsigned long t; is >> t; fakeMillis = t; }
    else if (w == "loop") { int n = 1; is >> n; for (int i = 0; i < n; i++) loop(); }
    else if (w == "send") { int b; while (is >> b) Serial.in.push_back((uint8_t)b); }
  }
  for (auto &l : fakeLog) std::cout << l << "\n";
  std::cout << "serial:" << Serial.out;
  return 0;
}
