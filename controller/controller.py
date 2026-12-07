import collections, json, os, threading, time
import hardware as hw
from pid import PID, RelayAutotuner
from brew import Sequencer
import notify, brewlog, tilt, ferment, lagcomp

CFG_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
DEFAULT = {"unit": "F", "name": "Brew House", "sounds": {},
           "probes": {"hlt": "", "mash": "", "boil": "", "chiller": ""},
           "pins": {"hlt_heater": 17, "boil_heater": 27, "pump_water": 22, "pump_mash": 23},
           "active_low": {"pump_water": False, "pump_mash": False},
           "max": {"hlt": 90.0, "boil": 105.0, "mash": 85.0},
           "ntfy": {"server": "https://ntfy.sh", "topic": ""},
           "gdrive": {"remote": "", "folder": "Brew Logs"},   # rclone remote name + Drive folder for brew logs
           "library": {"repo": "", "branch": "main", "token": ""},   # Brewhouse recipe repo on GitHub (read-only token)
           "tilts": {"slots": [{"color": "", "name": "", "sg_offset": 0.0, "temp_offset": 0.0} for _ in range(4)]},   # up to 4 Tilts, by colour
           "ferment": {"log_minutes": 15, "upload_hours": 12, "stable_hours": 24, "stable_sg": 0.002},
           "calibration": {n: {"offset": 0.0, "gain": 1.0, "lag_s": 0.0} for n in ("hlt", "mash", "boil", "chiller")},   # corrected = raw * gain + offset (deg C); lag_s = probe/thermowell response time (0 = off)
           "pwm": {"hlt": 2.0, "boil": 5.0},   # heater PWM cycle length, seconds
           "boil_temp": 98.0, "herms_offset": 12.0,
           "gains": {"hlt": [5.0, 0.01, 0.0], "boil": [5.0, 0.01, 0.0], "outer": [1.5, 0.02, 0.0]}}

def merge(base, new):
    for k, v in new.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict): merge(base[k], v)
        else: base[k] = v
    return base

class Kettle:
    def __init__(self, name, sensor, heater, max_temp, gains):
        self.name, self.sensor, self.heater, self.max_temp = name, sensor, heater, max_temp
        self.pid = PID(*gains); self.tuner = None
        self.mode, self.setpoint, self.manual, self.note = "off", 0.0, 0.0, ""
        self.pv, self.output, self.hlt_sp, self.fault = None, 0.0, None, None
        self.raw, self.hist = None, collections.deque(maxlen=10)    # uncorrected probe reading + recent history
        self.cal_val, self.comp = None, lagcomp.LagComp()           # calibrated reading, and its lag compensator

class Controller:
    def __init__(self, sim=False):
        self.sim, self.hw, self.pumps, self._prev, self.cal_pts, self.lag_rec = sim, [], {}, {}, {}, {}
        self.cfg = json.loads(json.dumps(DEFAULT))
        if os.path.exists(CFG_FILE):
            f = json.load(open(CFG_FILE))
            for sect in ("pins", "active_low"):      # older configs: pump_recirc (P1) -> pump_water, pump_transfer (P2) -> pump_mash
                d = f.get(sect, {})
                if "pump_recirc" in d: d["pump_water"] = d.pop("pump_recirc")
                if "pump_transfer" in d: d["pump_mash"] = d.pop("pump_transfer")
            merge(self.cfg, f)
        self.log = brewlog.BrewLog(); self.seq = Sequencer(self); self.built = False
        self.build()
        self.scanner = tilt.SimTilts() if sim else tilt.TiltScanner()
        self.ferm = ferment.FermentManager(self)
        threading.Thread(target=brewlog.recover, args=(self.cfg,), daemon=True).start()
        threading.Thread(target=self._loop, daemon=True).start()

    def build(self):
        if self.sim and self.built: return
        self.seq.stop('settings changed') if self.built else None
        for h in self.hw: h.close()
        c, p = self.cfg, self.cfg["pins"]
        if self.sim:
            sh, sb, sm = hw.SimKettle(), hw.SimKettle(30), hw.SimKettle(20, 0)
            self.pumps = {"water": hw.Relay(None), "mash": hw.Relay(None)}
            def couple():
                while True:
                    if self.pumps["mash"].on: sm.t += 0.1 * (sh.t - sm.t)
                    time.sleep(0.5)
            threading.Thread(target=couple, daemon=True).start()
            sens = dict(hlt=sh, mash=sm, boil=sb, chiller=hw.SimKettle(2, 0)); heat = dict(hlt=sh, boil=sb); self.hw = []
        else:
            sens = {n: hw.DS18B20(c["probes"][n]) for n in ("hlt", "mash", "boil", "chiller")}
            heat = dict(hlt=hw.SSRHeater(p["hlt_heater"], c["pwm"]["hlt"]), boil=hw.SSRHeater(p["boil_heater"], c["pwm"]["boil"]))
            self.pumps = {n: hw.Relay(p["pump_" + n], c["active_low"]["pump_" + n]) for n in ("water", "mash")}
            self.hw = list(sens.values()) + list(heat.values()) + list(self.pumps.values())
        g = c["gains"]
        self.hlt = Kettle("hlt", sens["hlt"], heat["hlt"], c["max"]["hlt"], g["hlt"])
        self.boil = Kettle("boil", sens["boil"], heat["boil"], c["max"]["boil"], g["boil"])
        self.mash = Kettle("mash", sens["mash"], None, c["max"]["mash"], g["hlt"])
        self.chiller = Kettle("chiller", sens["chiller"], None, 100.0, g["hlt"])   # wort chiller outlet probe (sensor only)
        self.kettles = [self.hlt, self.boil, self.mash, self.chiller]
        self.outer = PID(*g["outer"], 0.0, c["herms_offset"])
        self.built = True

    def update_cfg(self, new):
        merge(self.cfg, new); json.dump(self.cfg, open(CFG_FILE, "w"), indent=1); self.build()

    def get(self, n): return next(k for k in self.kettles if k.name == n)

    def _corrected(self, name, raw):
        c = self.cfg["calibration"].get(name, {})
        return raw * c.get("gain", 1.0) + c.get("offset", 0.0)

    def lag(self, probe, action, value=None):
        """Thermowell lag: measure it from a step change, or set it by hand. Returns (ok, message)."""
        self.get(probe); cal = self.cfg["calibration"].setdefault(probe, {"offset": 0.0, "gain": 1.0})
        def save(): json.dump(self.cfg, open(CFG_FILE, "w"), indent=1)
        if action == "start":
            self.lag_rec[probe] = []; return True, "Recording. Move the probe from the first bath into the second one now, then click Finish when the reading stops changing."
        if action == "cancel": self.lag_rec.pop(probe, None); return True, "Measurement cancelled."
        if action == "finish":
            data = self.lag_rec.pop(probe, None)
            if data is None: return False, "No measurement is running."
            tau, msg = lagcomp.estimate_lag(data)
            if tau is None: return False, msg
            cal["lag_s"] = tau; save(); return True, msg + " It has been applied."
        if action == "set":
            v = float(value)
            if not 0 <= v <= 300: return False, "Enter a value between 0 and 300 seconds."
            cal["lag_s"] = round(v, 1); save(); return True, "Lag compensation off." if v == 0 else f"Lag set to {v:g} seconds."
        return False, "Unknown action."

    def calibrate(self, probe, action, reference=None):
        """Probe calibration. 'offset' = one reference point; 'point' = two-point (offset + gain); 'reset' clears it."""
        k = self.get(probe); cal = self.cfg["calibration"].setdefault(probe, {"offset": 0.0, "gain": 1.0})
        def save(): json.dump(self.cfg, open(CFG_FILE, "w"), indent=1)
        if action == "reset":
            cal.update(offset=0.0, gain=1.0); self.cal_pts.pop(probe, None); save(); return True, "Calibration reset."
        h = list(k.hist)[-8:]
        if len(h) < 4: return False, "No reading yet. Check the probe is connected and assigned in Settings."
        if max(h) - min(h) > 0.3: return False, "The reading is still changing. Wait until it settles, then try again."
        raw, ref = sum(h) / len(h), float(reference)
        if action == "offset":
            off = ref - raw * cal["gain"]
            if abs(off) > 10: return False, "That would shift the probe by more than 10 C. Check the reference temperature and the probe."
            cal["offset"] = round(off, 3); self.cal_pts.pop(probe, None); save()
            return True, "Calibrated: the probe now reads the reference."
        if action == "point":
            p = self.cal_pts.get(probe)
            if not p:
                self.cal_pts[probe] = (raw, ref); return True, "Point 1 saved. Put the probe in a second reference at least 18 F (10 C) different, then capture point 2."
            r1, f1 = p
            if abs(raw - r1) < 10: return False, "The two points are too close together. Use references at least 18 F (10 C) apart, such as ice water and boiling water."
            g = (ref - f1) / (raw - r1); o = f1 - g * r1
            if not 0.9 <= g <= 1.1 or abs(o) > 10: return False, "Those two points do not look right. Check both references and try again."
            cal.update(gain=round(g, 5), offset=round(o, 3)); self.cal_pts.pop(probe); save()
            return True, "Two-point calibration saved."
        return False, "Unknown action."

    def set_mode(self, name, mode, setpoint=0.0, manual=0.0):
        k = self.get(name)
        if not k.heater or k.fault: return
        k.pid.reset(); self.outer.reset()
        k.mode, k.setpoint, k.manual = mode, float(setpoint), float(manual)
        k.tuner = RelayAutotuner(k.setpoint) if mode == "autotune" else None

    def set_pump(self, name, on): self.pumps[name].set(on)

    def all_off(self):
        for k in (self.hlt, self.boil): k.mode = "off"
        for p in self.pumps.values(): p.set(False)

    def set_gains(self, name, kp, ki, kd):
        self.get(name).pid.set(kp, ki, kd); self.cfg["gains"][name] = [kp, ki, kd]
        json.dump(self.cfg, open(CFG_FILE, "w"), indent=1)

    def clear_fault(self):
        for k in self.kettles: k.fault = None

    def notify(self, title, msg, prio=3, tags=""): notify.send(self.cfg, title, msg, prio, tags)

    def tilt_reading(self, color):
        """Calibrated reading for a Tilt colour (None if it has not been heard)."""
        r = self.scanner.data.get(color)
        if not r: return None
        s = next((s for s in self.cfg["tilts"]["slots"] if s.get("color") == color), {})
        return dict(sg=round(r["sg"] + s.get("sg_offset", 0.0), 4), temp_f=round(r["temp_f"] + s.get("temp_offset", 0.0), 1),
                    raw_sg=r["sg"], raw_temp_f=r["temp_f"], rssi=r.get("rssi"), age=time.time() - r["t"])

    def tilts_state(self):
        out = []
        for i, s in enumerate(self.cfg["tilts"]["slots"]):
            if s.get("color"):
                out.append(dict(slot=i, color=s["color"], name=s.get("name") or s["color"].title(), fermenting=s["color"] in self.ferm.active,
                                **(self.tilt_reading(s["color"]) or dict(sg=None, temp_f=None, age=None))))
        return out

    def finalize_log(self, status, results):
        rid, self.log.id = self.log.id, None
        if rid: threading.Thread(target=self._finish_log, args=(rid, status, results, json.loads(json.dumps(self.cfg)), time.time()), daemon=True).start()

    def _finish_log(self, rid, status, results, cfg, end_t):
        meta = brewlog.finalize(rid, status, results, cfg, end_t)
        if meta and status == "Completed":                  # brew day done: start logging the assigned Tilt
            start = brewlog.load_run(os.path.join(brewlog.LOG_DIR, rid + ".jsonl"))[0] or {}
            color = start.get("recipe", {}).get("tilt")
            if color: self.ferm.start(rid, color, start.get("name", "Brew"))

    def _trip(self, k, why):
        k.fault, k.mode = why, "off"
        self.log.event("fault", f"{k.name}: {why}")
        if k.heater: self.seq.stop("fault: " + why)
        self.notify("FAULT - " + self.cfg.get("name", "Brew House"), f"{k.name}: {why}. Heaters and pumps are off.", 5, "rotating_light")

    def _notify_events(self):
        q, p = self.seq.state(), self._prev
        if q["running"]:
            s = q["step"]
            if p.get("idx") != q["idx"]:
                if s["type"] in ("wait", "log"): self.notify("Action needed", s["label"], 4, "bell")
                else: self.notify("Step started", s["label"], 3)
            elif p.get("phase") == "heating" and q["phase"] in ("timing", "ready"):
                self.notify("At temperature", s["label"] + ": target reached", 3, "thermometer")
            due = {h["i"] for h in q["hops"] if h["status"] == "due"}
            for h in q["hops"]:
                if h["i"] in due - p.get("due", set()): self.notify("Add hops", h["name"], 5, "herb")
            self._prev = dict(running=True, idx=q["idx"], phase=q["phase"], due=due)
        else:
            if p.get("running") and q.get("finished"): self.notify("Brew day complete", "All steps finished.", 4, "tada")
            self._prev = dict(running=False)

    def _loop(self):
        while True:
            now = time.time()
            for k in self.kettles:
                k.raw = k.sensor.read()
                if k.raw is not None: k.hist.append(k.raw)
                if k.raw is None: k.pv, k.cal_val = None, None; k.comp.reset()
                else:
                    k.cal_val = self._corrected(k.name, k.raw)
                    k.pv = k.comp.update(now, k.cal_val, self.cfg["calibration"].get(k.name, {}).get("lag_s", 0.0))   # thermowell lag compensation
                    if k.name in self.lag_rec: self.lag_rec[k.name].append((now, k.raw))
                if k.heater and k.mode != "off":
                    if k.pv is None: self._trip(k, "temp probe lost")
                    elif k.pv > k.max_temp: self._trip(k, f"over temp {k.pv:.1f}C")
            self.seq.tick(now)
            if self.seq.running:
                st = self.seq.steps[self.seq.idx]
                self.log.sample({k.name: k.pv for k in self.kettles}, st["temp"] if st["type"] == "mash" else None, self.seq.idx, now)
            try: self._notify_events()
            except Exception as e: print('notify error:', e)
            for k in (self.hlt, self.boil):
                try: d = self._duty(k, now)
                except Exception as e: self._trip(k, f"error: {e}"); d = 0
                k.output = d if k.mode != "off" else 0.0
                k.heater.set(k.output)
            time.sleep(1.0)

    def _duty(self, k, now):
        k.note = ""
        if k.mode == "off": return 0.0
        if k.mode == "manual": return k.manual
        if k.mode == "pid": return k.pid.update(k.pv, k.setpoint, now)
        if k.mode == "herms":
            if self.mash.pv is None: self._trip(k, "mash probe lost"); return 0.0
            if not self.pumps["mash"].on: k.note = "mash pump off - heater held off"; return 0.0
            off = self.outer.update(self.mash.pv, k.setpoint, now)
            k.hlt_sp = min(k.setpoint + off, k.max_temp - 2)
            return k.pid.update(k.pv, k.hlt_sp, now)
        if k.mode == "autotune":
            d = k.tuner.update(k.pv, now)
            if k.tuner.done: self.set_gains(k.name, *k.tuner.result); k.mode = "off"; return 0.0
            return d
        return 0.0

    def state(self):
        ks = {k.name: dict(pv=k.pv, raw=k.raw, cal=k.cal_val, cal_pending=k.name in self.cal_pts, lag_s=self.cfg["calibration"].get(k.name, {}).get("lag_s", 0.0), measuring_lag=k.name in self.lag_rec, mode=k.mode, setpoint=k.setpoint, output=round(k.output, 1), hlt_sp=k.hlt_sp,
                           fault=k.fault, note=k.note, has_heater=bool(k.heater), gains=self.cfg["gains"].get(k.name))
              for k in self.kettles}
        return dict(kettles=ks, pumps={n: p.on for n, p in self.pumps.items()}, seq=self.seq.state(), tilts=self.tilts_state(), sim=self.sim)
