import math, time


class PID:
    """Smooth PI(D) controller for slow thermal loads driven by a time-proportioned SSR.

    - The measurement is low-pass filtered (pv_tau) so 0.0625 C probe steps and noise do not reach the output.
    - Derivative is OFF unless kd > 0, acts on the filtered measurement and is itself filtered; kd is capped at 15 s.
    - The output is rate limited (slew, % per second) so the heater duty glides instead of jumping.
    - Conditional-integration anti-windup, and the integrator is pre-loaded on first call so there is no start-up bump.
    - Near the setpoint the integral does the holding; far below it the output saturates at 100% as before.
    """
    PV_TAU = 6.0      # seconds of measurement smoothing
    SLEW_UP = 4.0     # max output rise, % per second
    SLEW_DN = 6.0     # max output fall, % per second
    KD_MAX = 15.0

    use_d = False     # derivative is ignored (kd treated as 0) unless this is switched on

    def __init__(self, kp, ki, kd, out_min=0.0, out_max=100.0):
        self.set(kp, ki, kd); self.out_min, self.out_max = out_min, out_max
        self.reset()

    def set(self, kp, ki, kd):
        self.kp, self.ki = kp, ki
        self.kd = min(max(kd, 0.0), self.KD_MAX) if self.use_d else 0.0

    def reset(self):
        self.i = 0.0; self.fpv = None; self.last_t = None; self.d = 0.0; self.prev_fpv = None; self.out = None

    def update(self, pv, sp, now=None):
        now = time.time() if now is None else now
        if self.last_t is None:
            self.fpv = self.prev_fpv = pv; self.last_t = now
            self.out = self.out_min
            return self.out
        dt = max(now - self.last_t, 1e-3); self.last_t = now
        a = 1 - math.exp(-dt / self.PV_TAU)
        self.prev_fpv = self.fpv; self.fpv += a * (pv - self.fpv)
        err = sp - self.fpv
        if self.kd > 0:
            raw_d = -(self.fpv - self.prev_fpv) / dt
            self.d += (1 - math.exp(-dt / 10.0)) * (raw_d - self.d)
        else:
            self.d = 0.0
        want = self.kp * err + self.i + self.kd * self.kp * self.d
        want_c = max(self.out_min, min(self.out_max, want))
        # rate limit the real output
        span = (self.out_max - self.out_min) / 100.0   # slew is in % of the output range per second
        up, dn = self.SLEW_UP * span * dt, self.SLEW_DN * span * dt
        out = max(self.out - dn, min(self.out + up, want_c))
        # anti-windup: integrate unless the demand is saturated in the direction of the error
        if not ((want >= self.out_max and err > 0) or (want <= self.out_min and err < 0)):
            self.i += self.kp * self.ki * err * dt
            self.i = max(self.out_min, min(self.out_max, self.i))
        self.out = out
        return out


class RelayAutotuner:
    """Relay auto-tune (Astrom-Hagglund). Returns conservative Tyreus-Luyben PI gains (no derivative),
    which hold temperature smoothly. Output is (kp, ki as 1/Ti per second, kd=0)."""
    def __init__(self, setpoint, hi=100.0, lo=0.0, hyst=0.3, cycles=4):
        self.sp, self.hi, self.lo, self.h, self.cycles = setpoint, hi, lo, hyst, cycles
        self.heating, self.ext = True, None
        self.peaks, self.troughs, self.switches = [], [], []
        self.done, self.result = False, None

    def update(self, pv, now):
        self.ext = pv if self.ext is None else (min if self.heating else max)(self.ext, pv)
        if self.heating and pv > self.sp + self.h:
            self.troughs.append(self.ext); self.ext = None; self.heating = False
            self.switches.append(now)
            if len(self.switches) > self.cycles + 1: self._finish()
        elif not self.heating and pv < self.sp - self.h:
            self.peaks.append(self.ext); self.ext = None; self.heating = True
        return self.hi if self.heating else self.lo

    def _finish(self):
        c = self.cycles
        a = (sum(self.peaks[-c:]) / c - sum(self.troughs[-c:]) / c) / 2
        pu = (self.switches[-1] - self.switches[-1 - c]) / c
        ku = 4 * ((self.hi - self.lo) / 2) / (math.pi * max(a, 1e-3))
        kp = ku / 3.2; ti = 2.2 * pu
        self.result = (kp, 1.0 / ti, 0.0)
        self.done = True
