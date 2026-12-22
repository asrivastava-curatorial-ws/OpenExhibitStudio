// MicroPython in the simulator: the official MicroPython WebAssembly build runs the program, with
// our `machine`, `neopixel` and `dht` modules (and a small `asyncio`) in front of it. They call a
// JavaScript module `_oex`, which works the pins through the same runtime as simulated Arduino
// sketches, so outputs become operations for the core and inputs come back from it. The calls are
// synchronous (the program runs in a worker, waiting with blocking requests), so time.sleep() and
// busy loops behave as on a board.
import { Runtime, type Io } from './arduino';
import type { Devices } from './devices';

/** Input/output that can wait: flushes operations and refreshes inputs with a blocking request. */
export interface SyncIo extends Io {
  /** Sends what is queued and refreshes the inputs, first waiting `ms` (on the core's side). */
  sync(waitMs: number): void;
  /** True once the run has been stopped. */
  stopped(): boolean;
}

const PY_MACHINE = `
import _oex

_BOARD = _oex.board()
_irqs = []
_timers = []


def _num(p):
    if isinstance(p, Pin):
        return p._n
    if isinstance(p, str):
        n = _oex.pinnum(p)
        if n < 0:
            raise ValueError("no pin %s on this board" % p)
        return n
    return int(p)


def _service():
    if _irqs:
        for r in _irqs:
            v = _oex.din(r[0]._n)
            if v != r[3]:
                r[3] = v
                if (v and r[2] & Pin.IRQ_RISING) or (not v and r[2] & Pin.IRQ_FALLING):
                    r[1](r[0])
    if _timers:
        t = _oex.now()
        for tm in list(_timers):
            if t >= tm._next:
                if tm._mode == Timer.ONE_SHOT:
                    _timers.remove(tm)
                else:
                    tm._next = tm._next + tm._period if t - tm._next < tm._period else t + tm._period
                tm._cb(tm)


def _sleep_ms(ms):
    end = _oex.now() + ms
    while True:
        _service()
        left = end - _oex.now()
        if left <= 0:
            _oex.sleep(0)
            return
        step = left
        if _timers:
            step = min(step, max(1, min(tm._next for tm in _timers) - _oex.now()))
        if _irqs:
            step = min(step, 20)
        _oex.sleep(step)


class Pin:
    IN = 0
    OUT = 1
    OPEN_DRAIN = 2
    PULL_UP = 1
    PULL_DOWN = 2
    PULL_HOLD = 4
    IRQ_RISING = 1
    IRQ_FALLING = 2
    ALT = 3

    def __init__(self, id, mode=-1, pull=-1, value=None, **kw):
        self._n = _num(id)
        self._mode = 0
        self._v = 0
        if mode != -1 or value is not None:
            self.init(mode, pull, value)

    def init(self, mode=-1, pull=-1, value=None, **kw):
        if mode == Pin.OUT:
            m = 1
        elif pull == Pin.PULL_UP or mode == Pin.OPEN_DRAIN:
            m = 2
        else:
            m = 0
        if mode == Pin.OUT and value is not None:
            self._v = 1 if value else 0
            _oex.digitalWrite(self._n, self._v)
        self._mode = m
        _oex.pinMode(self._n, m)
        if m == 1:
            _oex.digitalWrite(self._n, self._v)

    def value(self, v=None):
        if v is None:
            if self._mode == 1:
                return self._v
            return _oex.din(self._n)
        self._v = 1 if v else 0
        if self._mode == 1:
            _oex.digitalWrite(self._n, self._v)

    def __call__(self, v=None):
        return self.value(v)

    def on(self):
        self.value(1)

    def off(self):
        self.value(0)

    def high(self):
        self.value(1)

    def low(self):
        self.value(0)

    def toggle(self):
        self.value(0 if self._v else 1)

    def irq(self, handler=None, trigger=3, **kw):
        global _irqs
        _irqs = [r for r in _irqs if r[0]._n != self._n]
        if handler:
            _irqs.append([self, handler, trigger, _oex.din(self._n)])
        return self


class Signal:
    def __init__(self, pin, *a, invert=False, **kw):
        self._p = pin if isinstance(pin, Pin) else Pin(pin, *a, **kw)
        self._inv = invert

    def value(self, v=None):
        if v is None:
            return self._p.value() ^ (1 if self._inv else 0)
        self._p.value((1 if v else 0) ^ (1 if self._inv else 0))

    def on(self):
        self.value(1)

    def off(self):
        self.value(0)


class PWM:
    def __init__(self, pin, freq=None, duty_u16=None, duty=None, duty_ns=None, **kw):
        self._n = _num(pin)
        self._f = freq or 1000
        self._d = 0
        self.init(freq, duty_u16, duty, duty_ns)

    def init(self, freq=None, duty_u16=None, duty=None, duty_ns=None, **kw):
        if freq:
            self._f = freq
        if duty_u16 is not None:
            self._d = int(duty_u16)
        elif duty is not None:
            self._d = int(duty) * 64
        elif duty_ns is not None:
            self._d = int(duty_ns * self._f * 65535 / 1000000000)
        self._out()

    def _out(self):
        _oex.pwm(self._n, self._f, max(0, min(65535, self._d)))

    def freq(self, f=None):
        if f is None:
            return self._f
        self._f = f
        self._out()

    def duty_u16(self, d=None):
        if d is None:
            return self._d
        self._d = int(d)
        self._out()

    def duty(self, d=None):
        if d is None:
            return self._d // 64
        self._d = int(d) * 64
        self._out()

    def duty_ns(self, ns=None):
        if ns is None:
            return int(self._d * 1000000000 / 65535 / self._f)
        self._d = int(ns * self._f * 65535 / 1000000000)
        self._out()

    def deinit(self):
        _oex.pwm(self._n, 0, 0)


class ADC:
    ATTN_0DB = 0
    ATTN_2_5DB = 1
    ATTN_6DB = 2
    ATTN_11DB = 3
    WIDTH_9BIT = 0
    WIDTH_10BIT = 1
    WIDTH_11BIT = 2
    WIDTH_12BIT = 3
    CORE_TEMP = 4

    def __init__(self, pin, atten=None, **kw):
        if _BOARD == "pico" and isinstance(pin, int) and pin < 5:
            pin = 26 + pin if pin < 4 else -4
        self._n = _num(pin) if not (isinstance(pin, int) and pin == -4) else -4

    def read_u16(self):
        if self._n == -4:
            return 14000
        return _oex.ain(self._n) * 65535 // 1023

    def read(self):
        if _BOARD == "esp32":
            return _oex.ain(self._n) * 4095 // 1023
        return _oex.ain(self._n)

    def read_uv(self):
        return _oex.ain(self._n) * 3300000 // 1023

    def atten(self, a):
        pass

    def width(self, w):
        pass


class I2C:
    def __init__(self, id=-1, scl=None, sda=None, freq=400000, **kw):
        self._buf = None

    def scan(self):
        return [int(x) for x in _oex.lcds().split(",") if x]

    def writeto(self, addr, buf, stop=True):
        _oex.i2c(addr, "".join("%02x" % b for b in bytes(buf)))
        return len(buf)

    def writevto(self, addr, vector, stop=True):
        for b in vector:
            self.writeto(addr, b)

    def readfrom(self, addr, n, stop=True):
        return bytes(n)

    def readfrom_into(self, addr, buf, stop=True):
        for i in range(len(buf)):
            buf[i] = 0

    def writeto_mem(self, addr, mem, buf, addrsize=8):
        self.writeto(addr, bytes([mem]) + bytes(buf))

    def readfrom_mem(self, addr, mem, n, addrsize=8):
        return bytes(n)

    def readfrom_mem_into(self, addr, mem, buf, addrsize=8):
        for i in range(len(buf)):
            buf[i] = 0

    def start(self):
        self._buf = []

    def stop(self):
        if self._buf:
            self.writeto(self._buf[0] >> 1, bytes(self._buf[1:]))
        self._buf = None

    def write(self, buf):
        if self._buf is not None:
            self._buf.extend(bytes(buf))
        return len(buf)

    def readinto(self, buf, nack=True):
        for i in range(len(buf)):
            buf[i] = 0


SoftI2C = I2C


class Timer:
    ONE_SHOT = 0
    PERIODIC = 1

    def __init__(self, id=-1, **kw):
        self._cb = None
        if kw:
            self.init(**kw)

    def init(self, mode=1, period=-1, freq=-1, callback=None, tick_hz=1000, **kw):
        if freq > 0:
            period = 1000 / freq
        self._mode = mode
        self._period = max(1, period)
        self._cb = callback
        self._next = _oex.now() + self._period
        if self not in _timers:
            _timers.append(self)

    def deinit(self):
        if self in _timers:
            _timers.remove(self)


class UART:
    def __init__(self, *a, **kw):
        pass

    def write(self, b):
        print(bytes(b).decode())
        return len(b)

    def any(self):
        return 0

    def read(self, n=-1):
        return None

    def readline(self):
        return None


def time_pulse_us(pin, level, timeout_us=1000000):
    return _oex.pulse(_num(pin), level, timeout_us)


def reset():
    raise SystemExit


def soft_reset():
    raise SystemExit


def freq(f=None):
    return 125000000 if _BOARD == "pico" else 240000000


def unique_id():
    return b"OEXSIM01"


def idle():
    _sleep_ms(1)


def lightsleep(ms=0):
    _sleep_ms(ms)


def deepsleep(ms=0):
    _sleep_ms(ms)
    raise SystemExit


def disable_irq():
    return 0


def enable_irq(state=0):
    pass
`;

const PY_NEOPIXEL = `
import _oex
from machine import _num


class NeoPixel:
    ORDER = (1, 0, 2, 3)

    def __init__(self, pin, n, bpp=3, timing=1):
        self.pin = pin
        self.n = n
        self.bpp = bpp
        self._px = [(0, 0, 0)] * n
        self._num = _num(pin)
        _oex.neo(self._num, n)

    def __len__(self):
        return self.n

    def __setitem__(self, i, c):
        self._px[i] = tuple(c)

    def __getitem__(self, i):
        return self._px[i]

    def fill(self, c):
        self._px = [tuple(c)] * self.n

    def write(self):
        _oex.show(self._num, "".join("%02x%02x%02x" % (c[0] & 255, c[1] & 255, c[2] & 255) for c in self._px))
`;

const PY_DHT = `
import _oex
from machine import _num


class _DHT:
    def __init__(self, pin):
        self._n = _num(pin)
        _oex.dht(self._n, self._kind)

    def measure(self):
        pass

    def temperature(self):
        return _oex.dhtval(self._n, "t")

    def humidity(self):
        return _oex.dhtval(self._n, "h")


class DHT11(_DHT):
    _kind = 11


class DHT22(_DHT):
    _kind = 22
`;

const PY_ASYNCIO = `
import time
import machine
from time import ticks_ms, ticks_add, ticks_diff


class CancelledError(BaseException):
    pass


class TimeoutError(Exception):
    pass


_tasks = []
_current = None


class Task:
    def __init__(self, coro):
        self.coro = coro
        self.wake = ticks_ms()
        self.done = False
        self.result = None
        self.exc = None
        self.wait = None
        self._cancel = False

    def cancel(self):
        if self.done:
            return False
        self._cancel = True
        self.wait = None
        self.wake = ticks_ms()
        return True

    def __iter__(self):
        while not self.done:
            yield self
        if self.exc is not None:
            raise self.exc
        return self.result

    __await__ = __iter__


def sleep_ms(ms):
    yield ("s", ticks_add(ticks_ms(), max(0, int(ms))))


def sleep(s):
    yield ("s", ticks_add(ticks_ms(), max(0, int(s * 1000))))


def create_task(coro):
    t = Task(coro)
    _tasks.append(t)
    return t


def current_task():
    return _current


def _ready(t, now):
    if t.done:
        return False
    if t._cancel:
        return True
    if t.wait is not None:
        if isinstance(t.wait, Task):
            return t.wait.done
        return t.wait()
    return ticks_diff(t.wake, now) <= 0


def _step(t):
    global _current
    _current = t
    try:
        if t._cancel:
            t._cancel = False
            r = t.coro.throw(CancelledError())
        else:
            r = t.coro.send(None)
    except StopIteration as e:
        t.done = True
        t.result = e.value
        return
    except CancelledError:
        t.done = True
        return
    except Exception as e:
        t.done = True
        t.exc = e
        import sys
        sys.print_exception(e)
        return
    finally:
        _current = None
    t.wait = None
    if isinstance(r, tuple) and len(r) == 2 and r[0] == "s":
        t.wake = r[1]
    elif isinstance(r, Task) or callable(r):
        t.wait = r
    else:
        t.wake = ticks_ms()


def _loop(until=None):
    while True:
        machine._service()
        now = ticks_ms()
        ran = False
        for t in list(_tasks):
            if _ready(t, now):
                _step(t)
                ran = True
        for t in [t for t in _tasks if t.done]:
            _tasks.remove(t)
        if until is not None and until.done:
            return
        if not _tasks:
            return
        if not ran:
            now = ticks_ms()
            waits = [ticks_diff(t.wake, now) for t in _tasks if t.wait is None and not t.done]
            ms = min(waits) if waits else 10
            if any(t.wait is not None for t in _tasks):
                ms = min(ms, 10)
            if ms > 0:
                time.sleep_ms(ms)


def run(coro):
    t = coro if isinstance(coro, Task) else create_task(coro)
    _loop(t)
    if t.exc is not None:
        raise t.exc
    return t.result


async def gather(*aws, return_exceptions=False):
    ts = [a if isinstance(a, Task) else create_task(a) for a in aws]
    res = []
    for t in ts:
        try:
            res.append(await t)
        except Exception as e:
            if return_exceptions:
                res.append(e)
            else:
                raise
    return res


async def wait_for(aw, timeout):
    t = aw if isinstance(aw, Task) else create_task(aw)
    end = ticks_add(ticks_ms(), int(timeout * 1000))
    while not t.done:
        if ticks_diff(end, ticks_ms()) <= 0:
            t.cancel()
            raise TimeoutError()
        await sleep_ms(5)
    if t.exc is not None:
        raise t.exc
    return t.result


def wait_for_ms(aw, ms):
    return wait_for(aw, ms / 1000)


class Event:
    def __init__(self):
        self.state = False

    def set(self):
        self.state = True

    def clear(self):
        self.state = False

    def is_set(self):
        return self.state

    def wait(self):
        if not self.state:
            yield (lambda: self.state)
        return True


class ThreadSafeFlag(Event):
    def wait(self):
        if not self.state:
            yield (lambda: self.state)
        self.state = False


class Lock:
    def __init__(self):
        self.held = False

    def locked(self):
        return self.held

    def acquire(self):
        if self.held:
            yield (lambda: not self.held)
        self.held = True
        return True

    def release(self):
        self.held = False

    async def __aenter__(self):
        await self.acquire()
        return self

    async def __aexit__(self, *a):
        self.release()


class Loop:
    def create_task(self, c):
        return create_task(c)

    def run_forever(self):
        _loop()

    def run_until_complete(self, c):
        return run(c)

    def stop(self):
        pass

    def close(self):
        pass


def get_event_loop(*a):
    return Loop()


def new_event_loop():
    return Loop()
`;

const PY_BOOT = `
import sys
sys.path.insert(0, "/oexlib")
import _oex
for _k in ("asyncio", "uasyncio", "machine", "neopixel", "dht", "select", "uselect"):
    if _k in sys.modules:
        del sys.modules[_k]
import time
import machine
# One clock for everything: the simulation's (it runs ahead of real time when a test drives it).
time.ticks_ms = lambda: int(_oex.now()) & 0x3FFFFFFF
time.ticks_us = lambda: int(_oex.now() * 1000) & 0x3FFFFFFF
time.time = lambda: int(_oex.now() / 1000)
time.sleep = lambda s: machine._sleep_ms(s * 1000)
time.sleep_ms = machine._sleep_ms
time.sleep_us = lambda us: machine._sleep_ms(us / 1000) if us >= 1000 else None
del _k
`;

export const PY_FILES: Record<string, string> = {
  'machine.py': PY_MACHINE,
  'neopixel.py': PY_NEOPIXEL,
  'dht.py': PY_DHT,
  'asyncio.py': PY_ASYNCIO,
  'uasyncio.py': 'from asyncio import *\nfrom asyncio import _loop, Task\n',
  // Messages from the exhibit arrive on stdin; select reports them waiting.
  'select.py': `import _oex
POLLIN = 1
POLLOUT = 4
POLLERR = 8
POLLHUP = 16


class _Poll:
    def register(self, *a):
        pass

    def unregister(self, *a):
        pass

    def modify(self, *a):
        pass

    def poll(self, timeout=-1):
        return [(None, POLLIN)] if _oex.pending() else []

    def ipoll(self, timeout=-1, flags=0):
        return self.poll(timeout)


def poll():
    return _Poll()


def select(r, w, x, timeout=None):
    return (list(r) if _oex.pending() else [], [], [])
`,
  'uselect.py': 'from select import *\n',
};

/** The functions the Python modules call (registered as the JS module `_oex`). */
export function bridge(io: SyncIo, dev: Devices) {
  const rt = new Runtime(io, dev);
  /** Characters of the exhibit's messages, waiting to be read from stdin. */
  let rx = '';
  const pull = () => {
    const m = io.inputs().msgs;
    while (m.length) rx += m.shift() + '\n';
  };
  const fresh = (() => {
    let at = -1e9;
    return () => {
      if (io.now() - at > 15) {
        io.sync(0);
        at = io.now();
      }
    };
  })();
  const byName = (name: string): number => {
    const n = name.toUpperCase().replace(/^GPIO/, '').replace(/^GP/, '');
    if (name.toUpperCase() === 'LED' && dev.led !== undefined) return dev.led;
    if (/^\d+$/.test(n)) return Number(n);
    const p = dev.pins.find((q) => q.id.toUpperCase() === name.toUpperCase());
    return p ? p.num : -1;
  };
  return {
    rt,
    /** For MicroPython's stdin: the next character code, or null when nothing is waiting. */
    stdin: (): number | null => {
      pull();
      if (!rx) return null;
      const c = rx.charCodeAt(0);
      rx = rx.slice(1);
      return c;
    },
    mod: {
      pending: () => {
        fresh();
        pull();
        return rx.length;
      },
      board: () => dev.board,
      pinnum: (name: string) => byName(String(name)),
      din: (n: number) => {
        fresh();
        return rt.digitalRead(n);
      },
      ain: (n: number) => {
        fresh();
        const id = rt.id(n);
        return id ? io.inputs().ain[id] ?? 0 : 0;
      },
      pinMode: (n: number, m: number) => rt.pinMode(n, m === 1 ? 1 : m === 2 ? 2 : 0),
      digitalWrite: (n: number, v: number) => rt.digitalWrite(n, v),
      pwm: (n: number, f: number, d: number) => {
        const id = rt.id(n);
        if (!id) throw new Error(`pin ${n} does not exist on this board`);
        if (f <= 0) {
          rt.noTone(n);
          io.send({ op: 'pw', pin: id, num: n, v: 0 });
          return;
        }
        const us = (d / 65535) * (1e6 / f);
        if (dev.servo.includes(n) || (f >= 40 && f <= 60 && us >= 400 && us <= 2600 && !dev.buzzer.includes(n))) {
          if (us < 100) return; // no pulses yet
          io.send({ op: 'mode', pin: id, num: n, mode: 'servo' });
          io.send({ op: 'sv', pin: id, num: n, v: Math.max(0, Math.min(180, ((us - 500) / 2000) * 180)) });
          return;
        }
        if (dev.buzzer.includes(n) || (f !== 1000 && Math.abs(d - 32768) < 2)) {
          if (d > 0) rt.tone(n, f);
          else rt.noTone(n);
          return;
        }
        io.send({ op: 'pw', pin: id, num: n, v: (d / 65535) * 100 });
      },
      i2c: (addr: number, hex: string) => {
        const bytes: number[] = [];
        for (let i = 0; i + 2 <= hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
        rt.i2c(addr, bytes);
      },
      lcds: () => dev.lcd.join(','),
      neo: (n: number, count: number) => {
        const id = rt.id(n);
        if (id) rt.announce(`neo:${id}`, { op: 'neo', pin: id, num: n, count });
      },
      show: (n: number, hex: string) => {
        const id = rt.id(n);
        if (!id) return;
        const px: number[] = [];
        for (let i = 0; i + 6 <= hex.length; i += 6) px.push(parseInt(hex.slice(i, i + 6), 16));
        io.send({ op: 'show', pin: id, num: n, px });
      },
      dht: (n: number, kind: number) => {
        const id = rt.id(n);
        if (id) rt.announce(`dht:${id}`, { op: 'dht', pin: id, num: n, kind });
      },
      dhtval: (n: number, q: string) => {
        fresh();
        const id = rt.id(n);
        return io.inputs().dev[`dht:${id}:${q}`] ?? (q === 't' ? 22 : 50);
      },
      pulse: (n: number, level: number, timeout: number) => {
        fresh();
        const us = dev.us.find((u) => u.echo === n);
        if (!us || !level) return -1;
        rt.announce(`us:${us.trigId}`, { op: 'us', pin: us.trigId, num: us.trig, echo: us.echo });
        const cm = io.inputs().dev[`us:${us.trigId}`];
        if (cm === undefined) return -1;
        const t = Math.round(cm * 58.3);
        return t > timeout ? -1 : t;
      },
      sleep: (ms: number) => {
        if (ms <= 0) {
          io.sync(0);
          return;
        }
        const end = io.now() + ms;
        for (;;) {
          const left = end - io.now();
          if (left <= 0) break;
          io.sync(Math.min(left, 250));
          if (io.stopped()) break;
        }
      },
      now: () => io.now(),
      vus: () => 0,
    },
  };
}

/** Lines printed by the program: "@name value" lines become events for the exhibit, as on a board. */
export function printLine(io: Io, line: string): void {
  if (line.startsWith('@')) {
    const sp = line.indexOf(' ');
    const name = sp < 0 ? line.slice(1) : line.slice(1, sp);
    const raw = sp < 0 ? '1' : line.slice(sp + 1).trim();
    io.send({ op: 'emit', name, value: raw !== '' && !isNaN(Number(raw)) ? Number(raw) : raw });
  } else io.send({ op: 'print', text: line });
}

export interface MicroPythonApi {
  FS: { mkdirTree(p: string): void; writeFile(p: string, d: string): void };
  registerJsModule(name: string, mod: object): void;
  runPython(code: string): unknown;
}

/** Installs the modules into a loaded MicroPython and runs a program to its end (or until stopped). */
export function runProgram(mp: MicroPythonApi, code: string, io: SyncIo, dev: Devices, b = bridge(io, dev)): void {
  mp.registerJsModule('_oex', b.mod);
  mp.FS.mkdirTree('/oexlib');
  for (const [name, src] of Object.entries(PY_FILES)) mp.FS.writeFile(`/oexlib/${name}`, src);
  mp.runPython(PY_BOOT);
  mp.runPython(code);
  io.sync(0);
}
