# exhibit_live.py: live-test firmware for MicroPython boards (ESP32, ESP8266, Raspberry Pi Pico).
#
# Studio copies it to the board as main.py (Circuits -> Test on board -> Prepare board). Studio
# then runs your program on the computer; this script carries out each pin command and reports
# the inputs. Same line protocol as firmware/ExhibitLive/ExhibitLive.ino.
import sys
import time
from machine import ADC, PWM, Pin, SoftI2C, time_pulse_us

try:
    import select

    _poll = select.poll()
    _poll.register(sys.stdin, select.POLLIN)
except Exception:  # noqa: BLE001 - older ports
    _poll = None
try:
    import neopixel
except ImportError:
    neopixel = None
try:
    import dht
except ImportError:
    dht = None

BOARD = {"rp2": "pico", "esp32": "esp32", "esp8266": "esp8266"}.get(sys.platform, sys.platform)
LED = {"rp2": "LED", "esp32": 2, "esp8266": 2}.get(sys.platform, 2)

modes = {}
objs = {}
last = {}
sent = {}
tones = {}
strips = {}
lcds = {}
segs = {}
sensors = []
dhts = []
state = {"us": 0, "us_at": 0, "dht": 0, "dht_at": 0}


def pin_id(n):
    return LED if n == 255 else n


def out(*parts):
    print(" ".join(str(p) for p in parts))


def release(n):
    o = objs.pop(n, None)
    if isinstance(o, PWM):
        try:
            o.deinit()
        except Exception:  # noqa: BLE001
            pass


def pwm(n, freq):
    o = objs.get(n)
    if not isinstance(o, PWM):
        release(n)
        o = PWM(Pin(pin_id(n)))
        objs[n] = o
    try:
        o.freq(freq)
    except Exception:  # noqa: BLE001 - some ports refuse very low or high frequencies
        pass
    return o


def adc(n):
    if sys.platform == "esp8266":
        return ADC(0)
    if sys.platform == "esp32":
        return ADC(Pin(n), atten=ADC.ATTN_11DB)
    return ADC(Pin(n))


# ---------------------------------------------------------------- 16x2 display (PCF8574 backpack)


def lcd_nibble(i2c, a, v, rs):
    v = (v & 0xF0) | rs | 0x08
    i2c.writeto(a, bytes([v | 0x04]))
    i2c.writeto(a, bytes([v]))


def lcd_byte(i2c, a, b, rs):
    lcd_nibble(i2c, a, b & 0xF0, rs)
    lcd_nibble(i2c, a, (b << 4) & 0xF0, rs)


def lcd_init(i2c, a):
    time.sleep_ms(50)
    for _ in range(3):
        lcd_nibble(i2c, a, 0x30, 0)
        time.sleep_ms(5)
    lcd_nibble(i2c, a, 0x20, 0)
    for b in (0x28, 0x0C, 0x01, 0x06):
        lcd_byte(i2c, a, b, 0)
    time.sleep_ms(2)


def lcd_text(i2c, a, row, text):
    lcd_byte(i2c, a, 0x80 | (0x40 if row else 0), 0)
    for ch in (text + " " * 16)[:16]:
        lcd_byte(i2c, a, ord(ch) if ord(ch) < 128 else 63, 1)


# ---------------------------------------------------------------- TM1637 4-digit display

DIGITS = [0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F]
LETTERS = {"-": 0x40, "A": 0x77, "B": 0x7C, "C": 0x39, "D": 0x5E, "E": 0x79, "F": 0x71, "H": 0x76, "L": 0x38, "O": 0x3F, "P": 0x73, "U": 0x3E}


def seg_code(c):
    if "0" <= c <= "9":
        return DIGITS[ord(c) - 48]
    return LETTERS.get(c.upper(), 0)


def seg_line(n, high):
    if high:
        Pin(n, Pin.IN)
    else:
        Pin(n, Pin.OUT, value=0)
    time.sleep_us(40)


def seg_write(clk, dio, b):
    for _ in range(8):
        seg_line(clk, False)
        seg_line(dio, b & 1)
        b >>= 1
        seg_line(clk, True)
    seg_line(clk, False)
    seg_line(dio, True)
    seg_line(clk, True)
    seg_line(clk, False)


def seg_cmd(clk, dio, data):
    seg_line(dio, True)
    seg_line(clk, True)
    seg_line(dio, False)
    for b in data:
        seg_write(clk, dio, b)
    seg_line(clk, False)
    seg_line(dio, False)
    seg_line(clk, True)
    seg_line(dio, True)


def seg_show(clk, dio, text):
    d = []
    for c in text.replace("_", " "):
        if c == "." and d:
            d[-1] |= 0x80
        elif len(d) < 4:
            d.append(seg_code(c))
    d = (d + [0, 0, 0, 0])[:4]
    seg_cmd(clk, dio, [0x40])
    seg_cmd(clk, dio, [0xC0] + d)
    seg_cmd(clk, dio, [0x8F])


# ---------------------------------------------------------------- commands


def reset():
    for n in list(tones):
        tones.pop(n)
    for n in list(objs):
        release(n)
    for n, p in list(modes.items()):
        if p == "o":
            try:
                Pin(pin_id(n), Pin.OUT, value=0)
            except Exception:  # noqa: BLE001
                pass
    for s in strips.values():
        s.fill((0, 0, 0))
        s.write()
    for d in (modes, last, sent, strips, lcds, segs):
        d.clear()
    del sensors[:]
    del dhts[:]


def command(line):
    parts = line.split(" ")
    c = parts[0]
    num = [int(p) for p in parts[1:4] if p.lstrip("-").isdigit()]
    a = num[0] if num else 0
    b = num[1] if len(num) > 1 else 0
    if c == "?":
        out("ExhibitLive 1", BOARD)
    elif c == "R":
        reset()
    elif c == "M":
        m = parts[2] if len(parts) > 2 else "i"
        release(a)
        modes[a] = m
        last[a] = -1
        sent[a] = 0
        if m == "o":
            objs[a] = Pin(pin_id(a), Pin.OUT, value=0)
        elif m == "u":
            objs[a] = Pin(pin_id(a), Pin.IN, Pin.PULL_UP)
        elif m == "i":
            objs[a] = Pin(pin_id(a), Pin.IN)
        else:
            objs[a] = adc(a)
    elif c == "W":
        o = objs.get(a)
        if not isinstance(o, Pin) or modes.get(a) != "o":
            release(a)
            o = objs[a] = Pin(pin_id(a), Pin.OUT)
            modes[a] = "o"
        o.value(1 if b else 0)
    elif c == "P":
        pwm(a, 1000).duty_u16(max(0, min(255, b)) * 257)
        modes[a] = "o"
    elif c == "S":
        p = pwm(a, 50)
        us = 500 + max(0, min(180, b)) * 2000 // 180
        p.duty_u16(us * 65535 // 20000)
    elif c == "T":
        if b > 0:
            pwm(a, b).duty_u16(32768)
            ms = num[2] if len(num) > 2 else 0
            tones[a] = time.ticks_add(time.ticks_ms(), ms) if ms > 0 else None
    elif c == "t":
        if a in tones:
            tones.pop(a)
            release(a)
    elif c == "N":
        if neopixel and a not in strips:
            strips[a] = neopixel.NeoPixel(Pin(pin_id(a)), max(1, min(300, b)))
    elif c == "X":
        s = strips.get(a)
        hexs = parts[3] if len(parts) > 3 else ""
        if s:
            for k in range(len(hexs) // 6):
                i = b + k
                if i < len(s):
                    v = int(hexs[k * 6 : k * 6 + 6], 16)
                    s[i] = ((v >> 16) & 255, (v >> 8) & 255, v & 255)
    elif c == "Y":
        if a in strips:
            strips[a].write()
    elif c == "L":
        i2c = SoftI2C(sda=Pin(b), scl=Pin(num[2] if len(num) > 2 else 0), freq=100000)
        lcds[a] = i2c
        lcd_init(i2c, a)
    elif c == "l":
        if a in lcds:
            lcd_text(lcds[a], a, b, line.split(" ", 3)[3] if line.count(" ") >= 3 else "")
    elif c == "C":
        if a in lcds:
            lcd_byte(lcds[a], a, 0x01, 0)
            time.sleep_ms(2)
    elif c == "G":
        segs[a] = b
        seg_show(a, b, "    ")
    elif c == "g":
        if a in segs:
            seg_show(a, segs[a], line.split(" ", 2)[2] if line.count(" ") >= 2 else "")
    elif c == "U":
        sensors.append((a, Pin(a, Pin.OUT, value=0), Pin(b, Pin.IN)))
    elif c == "H":
        if dht:
            dhts.append((a, dht.DHT11(Pin(a)) if b == 11 else dht.DHT22(Pin(a))))


def report(now):
    for n, m in modes.items():
        o = objs.get(n)
        if o is None:
            continue
        if m in ("i", "u"):
            v = o.value()
            if v != last.get(n) or time.ticks_diff(now, sent.get(n, 0)) > 1000:
                last[n] = v
                sent[n] = now
                out("d", n, v)
        elif m == "a" and time.ticks_diff(now, sent.get(n, 0)) >= 20:
            v = o.read_u16() >> 6
            if abs(v - last.get(n, -10)) >= 3 or time.ticks_diff(now, sent.get(n, 0)) > 1000:
                last[n] = v
                sent[n] = now
                out("a", n, v)
    for n, until in list(tones.items()):
        if until is not None and time.ticks_diff(now, until) >= 0:
            tones.pop(n)
            release(n)
    if sensors and time.ticks_diff(now, state["us_at"]) >= 60:
        state["us_at"] = now
        trig_n, trig, echo = sensors[state["us"] % len(sensors)]
        state["us"] += 1
        trig.value(1)
        time.sleep_us(10)
        trig.value(0)
        t = time_pulse_us(echo, 1, 25000)
        out("u", trig_n, round(t / 58, 1) if t > 0 else 400)
    if dhts and time.ticks_diff(now, state["dht_at"]) >= 2000:
        state["dht_at"] = now
        n, sensor = dhts[state["dht"] % len(dhts)]
        state["dht"] += 1
        try:
            sensor.measure()
            out("h", n, sensor.temperature(), sensor.humidity())
        except Exception:  # noqa: BLE001
            out("err the temperature sensor does not answer")


def main():
    out("ExhibitLive 1", BOARD)
    buf = ""
    while True:
        while _poll is None or _poll.poll(0):
            ch = sys.stdin.read(1)
            if not ch:
                break
            if ch in "\r\n":
                if buf:
                    try:
                        command(buf.strip())
                    except Exception as e:  # noqa: BLE001
                        out("err", e)
                    buf = ""
            elif len(buf) < 400:
                buf += ch
            if _poll is None:
                break
        report(time.ticks_ms())
        time.sleep_ms(1)


main()
