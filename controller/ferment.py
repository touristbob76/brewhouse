"""Fermentation logging from a Tilt: records gravity + temperature on a schedule after the brew day, and keeps the brew's
Google Doc up to date (graph + table). Several fermentations can run at once (one per Tilt colour)."""
import json, os, threading, time
import brewlog

ACTIVE = os.path.join(brewlog.LOG_DIR, "ferm_active.json")

def _read(path):
    out = []
    if os.path.exists(path):
        for line in open(path):
            try: out.append(json.loads(line))
            except Exception: pass
    return out

class FermentManager:
    def __init__(self, ctl):
        self.ctl, self.lock, self.push_lock = ctl, threading.RLock(), threading.Lock()
        self.active = json.load(open(ACTIVE)) if os.path.exists(ACTIVE) else {}   # resumes after a restart
        threading.Thread(target=self._loop, daemon=True).start()

    def _path(self, rid): return os.path.join(brewlog.LOG_DIR, rid + ".ferm")
    def _save(self): json.dump(self.active, open(ACTIVE, "w"), indent=1)
    def _w(self, rid, rec):
        with open(self._path(rid), "a") as f: f.write(json.dumps(rec) + "\n")
    def samples(self, rid): return [r for r in _read(self._path(rid)) if r.get("k") == "s"]
    def _opts(self):
        f = self.ctl.cfg.get("ferment", {}); return float(f.get("log_minutes", 15)) * 60, float(f.get("upload_hours", 12)) * 3600
    def _tilt_name(self, color):
        s = next((s for s in self.ctl.cfg["tilts"]["slots"] if s.get("color") == color), {})
        return s.get("name") or color.title()

    def start(self, rid, color, brew_name):
        with self.lock:
            if color in self.active and self.active[color]["run_id"] != rid: self.stop(color)   # a Tilt can only be in one fermenter
            now = time.time()
            self.active[color] = dict(run_id=rid, name=brew_name, color=color, started=now, last_log=0, last_upload=now, done_notified=False)
            self._save(); self._w(rid, {"k": "start", "t": now, "color": color, "tilt": self._tilt_name(color)})
            self._sample(self.active[color])
        self.ctl.notify("Fermentation logging started", f"{brew_name}: {self._tilt_name(color)} Tilt", 3, "beer")

    def stop(self, color):
        with self.lock:
            a = self.active.pop(color, None)
            if not a: return
            self._save(); self._sample(a, keep_time=True); self._w(a["run_id"], {"k": "stop", "t": time.time()})
        threading.Thread(target=self._push, args=(a["run_id"],), daemon=True).start()

    def push_now(self, color):
        a = self.active.get(color)
        if a: threading.Thread(target=self._push, args=(a["run_id"],), daemon=True).start()

    def _push(self, rid):
        with self.push_lock:
            try: brewlog.rebuild(rid, json.loads(json.dumps(self.ctl.cfg)), upload_now=True)
            except Exception as e: print("fermentation doc update failed:", e)

    def _sample(self, a, keep_time=False):
        r = self.ctl.tilt_reading(a["color"])
        if not r or r["age"] > 600: return False
        self._w(a["run_id"], {"k": "s", "t": time.time(), "sg": r["sg"], "temp_f": r["temp_f"]})
        if not keep_time: a["last_log"] = time.time()
        return True

    def _check_done(self, a):
        """Tell the brewer once gravity has stopped moving (after it has actually dropped)."""
        if a.get("done_notified"): return
        f = self.ctl.cfg.get("ferment", {}); hours, band = float(f.get("stable_hours", 24)), float(f.get("stable_sg", 0.002))
        s = self.samples(a["run_id"]); now = time.time()
        if len(s) < 6 or now - s[0]["t"] < hours * 3600 * 0.99: return
        win = [x["sg"] for x in s if x["t"] >= now - hours * 3600]
        if len(win) >= 3 and max(win) - min(win) <= band and s[0]["sg"] - win[-1] >= 0.004:
            a["done_notified"] = True; self._save()
            self.ctl.notify("Fermentation looks finished", f'{a["name"]}: gravity steady at {win[-1]:.3f} for {hours:g} h', 4, "tada")

    def _tick(self):
        now = time.time(); every, up = self._opts()
        for a in list(self.active.values()):
            if now - a["last_log"] >= every and self._sample(a): self._check_done(a)
            if up > 0 and a["last_log"] and now - a["last_upload"] >= up:
                a["last_upload"] = now; self._save(); self.push_now(a["color"])

    def _loop(self):
        while True:
            time.sleep(10)
            try: self._tick()
            except Exception as e: print("fermentation logging error:", e)

    def status(self):
        out = []
        for c, a in self.active.items():
            r = self.ctl.tilt_reading(c) or {}
            out.append(dict(color=c, name=a["name"], tilt_name=self._tilt_name(c), run_id=a["run_id"], started=a["started"],
                            readings=len(self.samples(a["run_id"])), last_upload=a["last_upload"], done=a.get("done_notified", False),
                            sg=r.get("sg"), temp_f=r.get("temp_f")))
        return out
