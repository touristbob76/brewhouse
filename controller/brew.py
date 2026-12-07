import json, os, time
RECIPE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "recipe.json")
DEFAULT = {"name": "Untitled brew", "tilt": "", "heat_enabled": True, "hlt_temp": 68.3, "strike_temp": 73.9,   # 155 F / 165 F
           "mash": [{"name": "Saccharification", "temp": 66.7, "min": 60}],
           "mashout": True, "mashout_temp": 76.7, "mashout_min": 10,                              # 170 F
           "boil_min": 60, "boil_power": 70,
           "hops": [{"name": "Bittering", "min": 60}, {"name": "Flavor", "min": 15}, {"name": "Aroma", "min": 5}],
           "whirlpool_min": 15, "whirlpool_temp": 82.2}                                           # 180 F; 0 = no hold

def load_recipe():
    r = json.load(open(RECIPE_FILE)) if os.path.exists(RECIPE_FILE) else {}
    for k, v in DEFAULT.items(): r.setdefault(k, json.loads(json.dumps(v)))
    return r
def save_recipe(r): json.dump(r, open(RECIPE_FILE, "w"), indent=1)

class Sequencer:
    """Heat water (both pumps) -> dough in -> mash -> mash out -> transfer -> boil w/ hops -> whirlpool -> record results."""
    def __init__(self, ctl):
        self.ctl, self.idx, self.steps, self.t0, self.power, self.acked = ctl, -1, [], None, 70, set()
        self.running, self.finished, self.due_logged = False, False, set()

    def start(self):
        r = load_recipe(); self.recipe = r; self.power = r["boil_power"]; s = []
        if r["heat_enabled"]:
            s.append(dict(type="heat", label="Heat water", hlt=r["hlt_temp"], boil=r["strike_temp"], btn="Water at temp - move on"))
            s.append(dict(type="wait", keep=True, label="Transfer strike water to mash tun & dough in", btn="Dough-in done - start mash"))
        s += [dict(type="mash", label=m["name"], temp=m["temp"], min=m["min"]) for m in r["mash"]]
        if r["mashout"]: s.append(dict(type="mash", label="Mash out", temp=r["mashout_temp"], min=r["mashout_min"]))
        s.append(dict(type="wait", label="Transfer wort to boil kettle", btn="Wort transferred - start boil"))
        s.append(dict(type="boil", label="Boil", min=r["boil_min"]))
        if r["whirlpool_min"] > 0:
            s.append(dict(type="whirlpool", label="Whirlpool", min=r["whirlpool_min"], temp=r["whirlpool_temp"]))
        s.append(dict(type="log", label="Record fermenter volume & gravity", btn="Finish brew day"))
        self.steps, self.acked, self.due_logged, self.running, self.finished = s, set(), set(), True, False
        self.ctl.log.start(r.get("name") or "Untitled brew", r, self.ctl.cfg.get("name", "Brew House"), self.ctl.cfg.get("unit", "F"))
        self._enter(0)

    def stop(self, reason="stopped by user"):
        was = self.running
        self.running, self.idx, self.t0, self.finished = False, -1, None, False
        self.ctl.all_off()
        if was: self.ctl.finalize_log("Stopped early (" + reason + ")", None)

    def skip(self):
        if self.running and self.steps[self.idx]["type"] != "log": self._enter(self.idx + 1)

    def finish(self, data=None):
        """Called from the 'record results' prompt: volume into fermenter + starting gravity."""
        if not (self.running and self.steps[self.idx]["type"] == "log"): return
        data, res = data or {}, {}
        try: res["volume"] = float(data["volume"]); res["vunit"] = "L" if data.get("vunit") == "L" else "gal"
        except Exception: res.pop("volume", None)
        try:
            og = float(data["og"])
            if 1.0 <= og < 1.2: res["og"] = og
        except Exception: pass
        res["notes"] = str(data.get("notes", ""))[:500]
        self._complete(res)

    def _complete(self, res):
        self.ctl.all_off(); self.running, self.idx, self.t0, self.finished = False, -1, None, True
        self.ctl.finalize_log("Completed", res)

    def ack(self, i):
        self.acked.add(int(i))
        try: self.ctl.log.event("hop_added", self.recipe["hops"][int(i)]["name"], idx=int(i))
        except Exception: pass

    def set_power(self, p):
        self.power = max(0, min(100, int(p)))
        if self.running and self.steps[self.idx]["type"] == "boil" and self.t0:
            self.ctl.set_mode("boil", "manual", manual=self.power)

    def _enter(self, i):
        c = self.ctl; self.t0 = None
        if i >= len(self.steps): self._complete({}); return
        self.idx = i; s = self.steps[i]; t = s["type"]
        c.log.event("step", s["label"], idx=i, stype=t, label=s["label"])
        if t == "wait" and s.get("keep"):          # HLT keeps holding while strike water is moved
            c.set_mode("boil", "off"); c.set_pump("mash", False); c.set_pump("water", True)   # HLT keeps circulating
        else: c.all_off()
        if t == "heat":     # water pump circulates the HLT, mash pump recirculates the strike water in the boil kettle
            c.set_pump("water", True); c.set_pump("mash", True)
            c.set_mode("hlt", "pid", s["hlt"]); c.set_mode("boil", "pid", s["boil"])
        elif t == "mash":
            c.set_pump("water", True); c.set_pump("mash", True)    # HLT loop + mash through the HERMS coil
            c.set_mode("hlt", "herms", s["temp"])
        elif t == "boil":
            c.set_mode("boil", "manual", manual=100)
        elif t == "whirlpool":
            c.set_pump("mash", True)                              # whirlpools the boil kettle
            if s["temp"]: c.set_mode("boil", "pid", s["temp"])    # timer starts when temp reached
            else: self.t0 = time.time()

    def _near(self, k, t): return k.pv is not None and abs(k.pv - t) <= 1.0

    def tick(self, now):
        if not self.running: return
        c, s = self.ctl, self.steps[self.idx]
        if s["type"] == "mash":
            if self.t0 is None and c.mash.pv is not None and c.mash.pv >= s["temp"] - 0.5: self.t0 = now
        elif s["type"] == "boil":
            if self.t0 is None and c.boil.pv is not None and c.boil.pv >= c.cfg["boil_temp"]:
                self.t0 = now; c.set_mode("boil", "manual", manual=self.power)
            if self.t0:
                for i, h in enumerate(self.recipe["hops"]):      # hop minutes = minutes REMAINING in the boil
                    if i not in self.due_logged and now - self.t0 >= (s["min"] - h["min"]) * 60:
                        self.due_logged.add(i); c.log.event("hop_due", h["name"], idx=i)
        elif s["type"] == "whirlpool" and self.t0 is None and self._near(c.boil, s["temp"]):
            self.t0 = now
        if self.t0 and "min" in s and now - self.t0 >= s["min"] * 60: self._enter(self.idx + 1)

    def state(self):
        if not self.running: return dict(running=False, finished=self.finished)
        s, now, c = self.steps[self.idx], time.time(), self.ctl
        el = (now - self.t0) if self.t0 else 0
        tot = s.get("min", 0) * 60
        if s["type"] in ("wait", "log"): ph = "waiting"
        elif s["type"] == "heat": ph = "ready" if self._near(c.hlt, s["hlt"]) and self._near(c.boil, s["boil"]) else "heating"
        else: ph = "timing" if self.t0 else "heating"
        d = dict(running=True, idx=self.idx, n=len(self.steps), step=s, power=self.power, phase=ph,
                 remaining=max(0, tot - el) if self.t0 else tot, hops=[], steps=self.steps, tilt=self.recipe.get("tilt", ""))
        if s["type"] == "boil":
            for i, h in enumerate(self.recipe["hops"]):
                left = (tot - h["min"] * 60 - el) if self.t0 else None      # seconds until this addition is due
                st = "done" if i in self.acked else ("due" if self.t0 and left <= 0 else "pending")
                d["hops"].append(dict(i=i, name=h["name"], min=h["min"], left=max(0, left) if left is not None else None, status=st))
        return d
