"""Runs a generated MicroPython main.py under CPython with a fake `machine` module.

python3 -I mpy_sim.py main.py SECONDS [input=value ...]  -> prints a JSON log of what the program did.
Inputs: 'pin2=0@1.0' sets digital pin 2 to 0 at 1.0 s; 'adc26=700' sets an analogue reading.
"""

import asyncio
import json
import os
import random
import sys
import threading
import time
import types

LOG = []
T0 = time.monotonic()
INPUTS = {}
SCHEDULE = []


def now_ms():
    return int((time.monotonic() - T0) * 1000)


def log(*what):
    LOG.append([now_ms()] + list(what))


class Pin:
    OUT, IN, PULL_UP = 1, 0, 2

    def __init__(self, n, mode=None, pull=None, value=None):
        self.n, self.mode = n, mode
        if value is not None:
            self.value(value)

    def value(self, v=None):
        if v is None:
            return INPUTS.get(f"pin{self.n}", 1 if self.mode == 0 else 0)
        log("dw", self.n, int(v))


class PWM:
    def __init__(self, pin, freq=1000, duty_u16=0):
        self.n, self._f = pin.n, freq

    def freq(self, f=None):
        if f is None:
            return self._f
        self._f = f
        log("freq", self.n, f)

    def duty_u16(self, d):
        log("duty", self.n, d)

    def deinit(self):
        log("deinit", self.n)


class ADC:
    ATTN_11DB = 3

    def __init__(self, pin, atten=None):
        self.n = pin.n if isinstance(pin, Pin) else pin

    def read_u16(self):
        return INPUTS.get(f"adc{self.n}", 512) << 6


class SoftI2C:
    def __init__(self, sda=None, scl=None, freq=0):
        log("i2c", sda.n, scl.n)

    def writeto(self, addr, data):
        LOG.append([now_ms(), "i2c-w", addr, list(data)]) if len(LOG) < 20000 else None


def time_pulse_us(pin, level, timeout):
    return 1160  # 20 cm


class NeoPixel:
    def __init__(self, pin, n):
        self.n, self.buf = pin.n, [(0, 0, 0)] * n

    def __len__(self):
        return len(self.buf)

    def __setitem__(self, i, c):
        self.buf[i] = c

    def write(self):
        log("neo", self.n, [list(c) for c in self.buf])


class DHT:
    def __init__(self, pin):
        self.n = pin.n

    def measure(self):
        pass

    def temperature(self):
        return 23.5

    def humidity(self):
        return 48


machine = types.ModuleType("machine")
machine.Pin, machine.PWM, machine.ADC, machine.SoftI2C, machine.time_pulse_us = Pin, PWM, ADC, SoftI2C, time_pulse_us
neopixel = types.ModuleType("neopixel")
neopixel.NeoPixel = NeoPixel
dht = types.ModuleType("dht")
dht.DHT11 = dht.DHT22 = DHT
urandom = types.ModuleType("urandom")
urandom.getrandbits = random.getrandbits
sys.modules.update({"machine": machine, "neopixel": neopixel, "dht": dht, "urandom": urandom})

time.ticks_ms = now_ms
time.ticks_diff = lambda a, b: a - b
time.ticks_add = lambda a, b: a + b
time.sleep_ms = lambda ms: time.sleep(ms / 1000)
time.sleep_us = lambda us: None
asyncio.sleep_ms = lambda ms: asyncio.sleep(ms / 1000)


def schedule():
    while True:
        t = now_ms()
        for item in list(SCHEDULE):
            key, value, at = item
            if t >= at:
                INPUTS[key] = value
                log("input", key, value)
                SCHEDULE.remove(item)
        time.sleep(0.005)


def main():
    path, secs = sys.argv[1], float(sys.argv[2])
    for arg in sys.argv[3:]:
        key, _, rest = arg.partition("=")
        value, _, at = rest.partition("@")
        if at:
            SCHEDULE.append((key, int(value), int(float(at) * 1000)))
        else:
            INPUTS[key] = int(value)

    def stop():
        time.sleep(secs)
        sys.stdout.write(json.dumps(LOG) + "\n")
        sys.stdout.flush()
        os._exit(0)

    threading.Thread(target=stop, daemon=True).start()
    threading.Thread(target=schedule, daemon=True).start()
    code = open(path).read()
    exec(compile(code, path, "exec"), {"__name__": "__main__"})


main()
