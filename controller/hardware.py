import glob, os, threading, time
try:
    from gpiozero import DigitalOutputDevice
except Exception:
    DigitalOutputDevice = None

def list_probes():
    out = []
    for p in sorted(glob.glob("/sys/bus/w1/devices/28-*")):
        try: t = int(open(p + "/w1_slave").read().split("t=")[1]) / 1000
        except Exception: t = None
        out.append({"id": os.path.basename(p), "temp": t})
    return out

class DS18B20:
    def __init__(self, dev_id):
        self.path = f"/sys/bus/w1/devices/{dev_id}/w1_slave" if dev_id else None
        self.temp, self.stamp, self.alive = None, 0, True
        if self.path: threading.Thread(target=self._run, daemon=True).start()
    def _run(self):
        while self.alive:
            try:
                l = open(self.path).read().splitlines()
                if l[0].endswith("YES"):
                    t = int(l[1].split("t=")[1]) / 1000
                    if -10 < t < 130: self.temp, self.stamp = t, time.time()
            except Exception: pass
            time.sleep(0.2)
    def read(self): return self.temp if self.temp is not None and time.time() - self.stamp < 5 else None
    def close(self): self.alive = False

class Relay:
    """On/off output for pumps (set active_low for typical relay boards)."""
    def __init__(self, pin, active_low=False):
        self.on = False
        self.dev = DigitalOutputDevice(int(pin), active_high=not active_low, initial_value=False) if (pin is not None and DigitalOutputDevice) else None
    def set(self, v):
        self.on = bool(v)
        if self.dev: self.dev.on() if self.on else self.dev.off()
    def close(self):
        self.set(False)
        if self.dev: self.dev.close()

class SSRHeater:
    """Time-proportional (slow PWM) SSR drive. `window` = PWM cycle length in seconds (clamped 1-30).
    On-time per cycle = window * duty%. Duty changes apply immediately (lowering it cuts the pulse
    short), and the 5 s watchdog is checked every 50 ms regardless of window length."""
    def __init__(self, pin, window=2.0):
        self.dev = DigitalOutputDevice(int(pin)) if (pin is not None and DigitalOutputDevice) else None
        self.window = max(1.0, min(30.0, float(window)))
        self.duty, self.cmd, self.alive, self.state = 0.0, 0.0, True, None
        threading.Thread(target=self._run, daemon=True).start()
    def set(self, duty): self.duty, self.cmd = max(0.0, min(100.0, duty)), time.time()
    def _w(self, v):
        if v == self.state: return
        self.state = v
        if self.dev: self.dev.on() if v else self.dev.off()
    def _run(self):
        t0 = time.time()
        while self.alive:
            now = time.time()
            if now - self.cmd > 5: self.duty = 0
            if now - t0 >= self.window: t0 = now
            self._w(1 if now - t0 < self.window * self.duty / 100 else 0)
            time.sleep(0.05)
        self._w(0)
    def close(self):
        self.alive = False; time.sleep(0.2)
        if self.dev: self.dev.close()

class LagSensor:
    """Simulation helper: wraps a sensor with a first-order lag, like a probe in a thermowell (tau in real seconds)."""
    def __init__(self, src, tau):
        self.src, self.tau, self.v = src, tau, src.read()
        threading.Thread(target=self._run, daemon=True).start()
    def _run(self):
        while True:
            self.v += (self.src.read() - self.v) * min(1.0, 0.1 / self.tau); time.sleep(0.1)
    def read(self): return self.v
    def close(self): pass

class SimKettle:
    def __init__(self, liters=20, watts=5500, speed=10):
        self.t, self.amb, self.duty, self.m, self.w, self.speed = 20.0, 20.0, 0.0, liters, watts, speed
        threading.Thread(target=self._run, daemon=True).start()
    def _run(self):
        while True:
            p = self.w * self.duty / 100 - 4 * (self.t - self.amb)
            self.t = min(100.0, self.t + p * 0.5 * self.speed / (self.m * 4186)); time.sleep(0.5)
    def read(self): return self.t
    def set(self, d): self.duty = d
    def close(self): pass
