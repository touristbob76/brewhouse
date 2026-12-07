"""Lag compensation for slow (thermowell) temperature probes.

A probe in a thermowell behaves like a first-order lag with time constant tau: while the liquid warms at rate r the probe reads
about r*tau too low.  Adding tau * (measured rate of change) back to the reading recovers the liquid temperature."""
import collections, math

class LagComp:
    def __init__(self, window=8.0, max_boost=12.0, smooth=0.4):
        self.buf, self.window, self.max_boost, self.smooth, self.out = collections.deque(), window, max_boost, smooth, None
    def reset(self): self.buf.clear(); self.out = None
    def update(self, now, x, tau):
        """x = calibrated reading (C) at time `now` (s).  Returns the lag-compensated temperature."""
        self.window = max(8.0, min(20.0, tau / 5))        # slower probes get a longer window, which keeps the rate estimate quiet
        b = self.buf; b.append((now, x))
        while b and now - b[0][0] > self.window: b.popleft()
        if tau <= 0 or len(b) < 5 or b[-1][0] - b[0][0] < self.window * 0.5:
            self.out = x; return x
        n = len(b); mt = sum(t for t, _ in b) / n; mx = sum(v for _, v in b) / n
        den = sum((t - mt) ** 2 for t, _ in b)
        slope = sum((t - mt) * (v - mx) for t, v in b) / den if den > 0 else 0.0          # least-squares rate of change, C/s
        target = x + max(-self.max_boost, min(self.max_boost, tau * slope))
        self.out = target if self.out is None else self.out + self.smooth * (target - self.out)
        return self.out

def _median(v): s = sorted(v); n = len(s); return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2

def estimate_lag(samples):
    """samples = [(time_s, raw_C)] recorded across a step change (probe moved from one water bath to another).
    Fits the exponential approach between 15% and 85% of the change; returns (tau_seconds or None, message)."""
    if len(samples) < 20: return None, "Not enough data. Record for at least 30 seconds after the move."
    t0 = samples[0][0]; ts = [t - t0 for t, _ in samples]; xs = [x for _, x in samples]
    T0, Tf = _median(xs[:5]), _median(xs[-8:])
    if abs(Tf - T0) < 8: return None, "The temperature change was too small. Use baths at least 15 F (8 C) apart."
    if max(xs[-8:]) - min(xs[-8:]) > 0.4: return None, "The reading had not settled at the end. Wait until it stops changing, then click Finish."
    pts = []
    for t, x in zip(ts, xs):
        f = (x - T0) / (Tf - T0)
        if 0.15 <= f <= 0.85: pts.append((t, math.log(1 - f)))
    if len(pts) < 5: return None, "The response was too fast or too coarse to measure. Move the probe between baths a little sooner before clicking Finish."
    n = len(pts); mt = sum(t for t, _ in pts) / n; my = sum(y for _, y in pts) / n
    sxx = sum((t - mt) ** 2 for t, _ in pts); sxy = sum((t - mt) * (y - my) for t, y in pts); syy = sum((y - my) ** 2 for _, y in pts)
    if sxx == 0 or sxy >= 0: return None, "The curve did not look like a probe warming up or cooling down."
    r2 = sxy * sxy / (sxx * syy) if syy > 0 else 0
    tau = -sxx / sxy
    if r2 < 0.85: return None, f"The response was irregular (fit {r2:.2f}). Keep the probe still and try again."
    return round(tau, 1), f"Measured response lag: {tau:.1f} seconds."
