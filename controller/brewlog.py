"""Brew-day logging: live recorder, Word (.docx) log with a mash graph, optional upload to Google Drive via rclone."""
import glob, json, os, re, subprocess, time

LOG_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
os.makedirs(LOG_DIR, exist_ok=True)

def _dur(s):
    h, m = divmod(int(round(s / 60)), 60)
    return f"{h} h {m:02d} min" if h else f"{m} min"
def _clock(t): return time.strftime("%I:%M %p", time.localtime(t)).lstrip("0")
def _date(t): return time.strftime("%A, %B %d, %Y", time.localtime(t))

class BrewLog:
    """Appends JSON lines as the brew runs, so a power cut loses at most a few seconds of data."""
    def __init__(self): self.id, self.path, self.last = None, None, 0
    def start(self, name, recipe, brewery, unit):
        t = time.time(); self.id = time.strftime("%Y-%m-%d_%H%M%S", time.localtime(t))
        self.path, self.last = os.path.join(LOG_DIR, self.id + ".jsonl"), 0
        self._w({"k": "start", "t": t, "name": name, "brewery": brewery, "unit": unit, "recipe": recipe})
    def _w(self, rec):
        with open(self.path, "a") as f: f.write(json.dumps(rec) + "\n")
    def event(self, kind, text, **kw):
        if self.id: self._w({"k": "e", "t": time.time(), "kind": kind, "text": text, **kw})
    def sample(self, temps, sp, step, now):
        if self.id and now - self.last >= 5:
            self.last = now
            self._w({"k": "s", "t": now, "sp": sp, "step": step, **{n: temps.get(n) for n in ("hlt", "mash", "boil", "chiller")}})

def load_run(path):
    start, ev, sm = None, [], []
    for line in open(path):
        try: r = json.loads(line)
        except Exception: continue          # a half-written last line after a power cut
        if r["k"] == "start": start = r
        elif r["k"] == "e": ev.append(r)
        elif r["k"] == "s": sm.append(r)
    return start, ev, sm

def mash_graph(path, steps, sm, m0, m1, unit):
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    f = (lambda c: c * 9 / 5 + 32) if unit != "C" else (lambda c: c)
    pts = [s for s in sm if m0 <= s["t"] <= m1 and s.get("mash") is not None]
    if len(pts) < 2: return False
    x = [(s["t"] - m0) / 60 for s in pts]
    fig, ax = plt.subplots(figsize=(8, 4), dpi=150)
    ax.plot(x, [f(s["mash"]) for s in pts], color="#d9480f", lw=2, label="Mash tun")
    hl = [(a, f(s["hlt"])) for a, s in zip(x, pts) if s.get("hlt") is not None]
    if hl: ax.plot(*zip(*hl), color="#868e96", lw=1, alpha=.8, label="HLT")
    sp = [(a, f(s["sp"])) for a, s in zip(x, pts) if s.get("sp") is not None]
    if sp: ax.plot(*zip(*sp), "--", color="#1c7ed6", lw=1.5, label="Set point")
    top = ax.get_ylim()[1]
    for e in steps:
        if e.get("stype") == "mash" and m0 <= e["t"] < m1:
            xs = (e["t"] - m0) / 60
            ax.axvline(xs, color="#adb5bd", ls=":", lw=1)
            ax.text(xs + .3, top, e["label"], rotation=90, va="top", ha="left", fontsize=7, color="#495057")
    ax.set_xlabel("Minutes since mash start"); ax.set_ylabel("Temperature (\u00b0%s)" % ("C" if unit == "C" else "F"))
    ax.set_title("Mash temperature"); ax.grid(alpha=.25); ax.legend(loc="lower right", fontsize=8)
    fig.tight_layout(); fig.savefig(path); plt.close(fig); return True

def load_ferm(run_id):
    """Tilt fermentation data for a brew, or None."""
    p = os.path.join(LOG_DIR, run_id + ".ferm")
    if not os.path.exists(p): return None
    info = {"start": None, "stop": None, "samples": []}
    for line in open(p):
        try: r = json.loads(line)
        except Exception: continue
        if r.get("k") == "start": info["start"] = r
        elif r.get("k") == "stop": info["stop"] = r
        elif r.get("k") == "s": info["samples"].append(r)
    return info if info["start"] else None

def ferm_graph(path, samples, unit):
    import datetime
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt, matplotlib.dates as md
    from matplotlib.ticker import FormatStrFormatter
    if len(samples) < 2: return False
    x = [datetime.datetime.fromtimestamp(s["t"]) for s in samples]
    tc = (lambda f: f) if unit != "C" else (lambda f: (f - 32) * 5 / 9)
    fig, ax = plt.subplots(figsize=(8, 4), dpi=150)
    ax.plot(x, [s["sg"] for s in samples], color="#d9480f", lw=2, label="Gravity (SG)")
    ax.set_ylabel("Specific gravity"); ax.yaxis.set_major_formatter(FormatStrFormatter("%.3f"))
    ax2 = ax.twinx(); ax2.plot(x, [tc(s["temp_f"]) for s in samples], color="#1c7ed6", lw=1.2, alpha=.85, label="Temperature")
    ax2.set_ylabel("Temperature (\u00b0%s)" % ("C" if unit == "C" else "F"))
    ax.xaxis.set_major_formatter(md.DateFormatter("%b %d")); fig.autofmt_xdate()
    h1, l1 = ax.get_legend_handles_labels(); h2, l2 = ax2.get_legend_handles_labels()
    ax.legend(h1 + h2, l1 + l2, loc="upper right", fontsize=8); ax.grid(alpha=.25); ax.set_title("Fermentation")
    fig.tight_layout(); fig.savefig(path); plt.close(fig); return True

def build_docx(path, start, ev, sm, status, res, end_t, proc_end, mash_win, png, ferm=None, ferm_png=None):
    from docx import Document
    from docx.shared import Inches
    unit = start.get("unit", "F"); R = start["recipe"]
    T = lambda c: f"{(c * 9 / 5 + 32) if unit != 'C' else c:.1f} \u00b0{'C' if unit == 'C' else 'F'}"
    d = Document(); d.add_heading(start["name"], 0)
    d.add_paragraph(f'{start["brewery"]} \u00b7 Brew log \u00b7 {_date(start["t"])}')
    def table(rows, head=None):
        t = d.add_table(rows=0, cols=len(rows[0])); t.style = "Light Grid Accent 1"
        if head:
            for c, h in zip(t.add_row().cells, head): c.text = h
        for r in rows:
            for c, v in zip(t.add_row().cells, r): c.text = str(v)
    steps = [e for e in ev if e["kind"] == "step"]
    vol = res.get("volume"); vl = res.get("volume_l")
    rows = [("Brewery", start["brewery"]), ("Brew", start["name"]), ("Started", _clock(start["t"])),
            ("Brew day ended", _clock(proc_end)), ("Total brew time", _dur(proc_end - start["t"])), ("Status", status)]
    if mash_win:
        mv = [s["mash"] for s in sm if mash_win[0] <= s["t"] <= mash_win[1] and s.get("mash") is not None]
        rows.append(("Mash duration", _dur(mash_win[1] - mash_win[0]) + (f", average {T(sum(mv) / len(mv))}" if mv else "")))
    rows.append(("Volume into fermenter", (f'{vol:g} gal ({vl:.1f} L)' if res["vunit"] == "gal" else f'{vol:g} L ({vl / 3.78541:.2f} gal)') if vol else "not recorded"))
    rows.append(("Starting gravity (OG)", f'{res["og"]:.3f}' if res.get("og") else "not recorded"))
    table(rows)
    d.add_heading("Mash temperature", 1)
    if png and os.path.exists(png): d.add_picture(png, width=Inches(6.5))
    else: d.add_paragraph("Not enough temperature data was recorded for a graph.")
    d.add_heading("Recipe", 1)
    if R.get("heat_enabled"): d.add_paragraph(f'Heat water: HLT {T(R["hlt_temp"])}, strike water {T(R["strike_temp"])}', style="List Bullet")
    for m in R["mash"]: d.add_paragraph(f'Mash \u2013 {m["name"]}: {T(m["temp"])} for {m["min"]} min', style="List Bullet")
    if R.get("mashout"): d.add_paragraph(f'Mash out: {T(R["mashout_temp"])} for {R["mashout_min"]} min', style="List Bullet")
    d.add_paragraph(f'Boil: {R["boil_min"]} min at {R["boil_power"]}% power', style="List Bullet")
    if R.get("whirlpool_min"): d.add_paragraph(f'Whirlpool: {R["whirlpool_min"]} min' + (f' at {T(R["whirlpool_temp"])}' if R.get("whirlpool_temp") else ""), style="List Bullet")
    d.add_heading("Timeline", 1)
    tl = []
    for i, e in enumerate(steps):
        if e.get("stype") == "log": continue
        t1 = steps[i + 1]["t"] if i + 1 < len(steps) else end_t
        tl.append((e["label"], _clock(e["t"]), _dur(t1 - e["t"])))
    table(tl, ("Step", "Started", "Duration"))
    due = {e["idx"]: e["t"] for e in ev if e["kind"] == "hop_due"}; added = {e["idx"]: e["t"] for e in ev if e["kind"] == "hop_added"}
    if R.get("hops") and due:
        d.add_heading("Hop additions", 1)
        table([(h["name"], f'{h["min"]} min left', _clock(due[i]) if i in due else "-", _clock(added[i]) if i in added else "not confirmed")
               for i, h in enumerate(R["hops"])], ("Hop", "Scheduled", "Due at", "Added at"))
    if ferm and ferm["samples"]:
        S = ferm["samples"]; d.add_heading("Fermentation", 1)
        TF = lambda f: f"{(f if unit != 'C' else (f - 32) * 5 / 9):.1f} \u00b0{'C' if unit == 'C' else 'F'}"
        og = res.get("og") or S[0]["sg"]; fg = S[-1]["sg"]; tl = [x["temp_f"] for x in S]
        table([("Tilt", ferm["start"].get("tilt", ferm["start"].get("color", ""))), ("Logging started", _date(ferm["start"]["t"]) + ", " + _clock(ferm["start"]["t"])),
               ("Latest reading", _date(S[-1]["t"]) + ", " + _clock(S[-1]["t"])), ("Original gravity", f"{og:.3f}" + ("" if res.get("og") else " (first Tilt reading)")),
               ("Current gravity", f"{fg:.3f}"), ("Apparent attenuation", f"{(og - fg) / (og - 1) * 100:.0f}%" if og > 1 else "-"),
               ("Estimated ABV", f"{(og - fg) * 131.25:.1f}%"), ("Temperature range", f"{TF(min(tl))} to {TF(max(tl))}"),
               ("Readings", len(S)), ("Status", "Logging stopped" if ferm["stop"] else "Logging in progress")])
        if ferm_png and os.path.exists(ferm_png): d.add_picture(ferm_png, width=Inches(6.5))
        step = max(1, len(S) // 40); rows = [(_date(x["t"])[:3] + " " + time.strftime("%b %d, %I:%M %p", time.localtime(x["t"])), f'{x["sg"]:.3f}', TF(x["temp_f"])) for x in S[::step]]
        if (len(S) - 1) % step: rows.append((_date(S[-1]["t"])[:3] + " " + time.strftime("%b %d, %I:%M %p", time.localtime(S[-1]["t"])), f'{S[-1]["sg"]:.3f}', TF(S[-1]["temp_f"])))
        table(rows, ("Time", "Gravity", "Temperature"))
    if res.get("notes"): d.add_heading("Notes", 1); d.add_paragraph(res["notes"])
    faults = [e for e in ev if e["kind"] == "fault"]
    if faults:
        d.add_heading("Faults", 1)
        for e in faults: d.add_paragraph(f'{_clock(e["t"])} \u2013 {e["text"]}', style="List Bullet")
    d.save(path)

def _meta_path(run_id): return os.path.join(LOG_DIR, run_id + ".meta.json")

def _assemble(run_id, status, results, end_t, name=None):
    """Builds the .docx (mash graph + fermentation graph) for a run and returns its meta dict."""
    start, ev, sm = load_run(os.path.join(LOG_DIR, run_id + ".jsonl"))
    if not start: return None
    end_t = end_t or time.time(); res = dict(results or {})
    if res.get("volume"): res["volume_l"] = res["volume"] * (1.0 if res.get("vunit") == "L" else 3.78541)
    steps = [e for e in ev if e["kind"] == "step"]
    proc_end = next((e["t"] for e in steps if e.get("stype") == "log"), end_t)
    ms = [i for i, e in enumerate(steps) if e.get("stype") == "mash"]
    win = (steps[ms[0]]["t"], steps[ms[-1] + 1]["t"] if ms[-1] + 1 < len(steps) else end_t) if ms else None
    if not name:
        safe = re.sub(r"[^\w\- ]+", "", start["name"]).strip() or "Brew"
        base = f'{time.strftime("%Y-%m-%d", time.localtime(start["t"]))} {safe}'; name, n = base + ".docx", 2
        while os.path.exists(os.path.join(LOG_DIR, name)): name, n = f"{base} ({n}).docx", n + 1
    meta = dict(id=run_id, name=start["name"], status=status, started=start["t"], ended=end_t, total_s=proc_end - start["t"],
                volume_l=res.get("volume_l"), og=res.get("og"), results=res, docx=None, uploaded=False, upload_msg="")
    ferm = load_ferm(run_id); unit = start.get("unit", "F")
    png, fpng = os.path.join(LOG_DIR, run_id + ".png"), os.path.join(LOG_DIR, run_id + ".ferm.png")
    try:
        ok = mash_graph(png, steps, sm, win[0], win[1], unit) if win else False
        fok = ferm_graph(fpng, ferm["samples"], unit) if ferm else False
        build_docx(os.path.join(LOG_DIR, name), start, ev, sm, status, res, end_t, proc_end, win, png if ok else None, ferm, fpng if fok else None)
        meta["docx"] = name
    except Exception as e:
        meta["error"] = f"Could not build the document: {e} (install python3-docx and python3-matplotlib)"
    meta["ferment_readings"] = len(ferm["samples"]) if ferm else 0
    return meta

def finalize(run_id, status, results, cfg, end_t=None):
    """Turns a live log into the .docx + meta file. Runs in a background thread."""
    meta = _assemble(run_id, status, results, end_t)
    if not meta: return None
    json.dump(meta, open(_meta_path(run_id), "w"), indent=1)
    if status == "Completed" and meta["docx"]: upload(run_id, cfg)
    return meta

def rebuild(run_id, cfg, upload_now=True):
    """Regenerates a brew's document (e.g. with newer fermentation data) and replaces the copy in Google Drive."""
    mp = _meta_path(run_id)
    if not os.path.exists(mp): return None
    old = json.load(open(mp))
    meta = _assemble(run_id, old.get("status", "Completed"), old.get("results"), old.get("ended"), name=old.get("docx"))
    if not meta: return None
    meta["uploaded"], meta["upload_msg"] = old.get("uploaded", False), old.get("upload_msg", "")
    json.dump(meta, open(mp, "w"), indent=1)
    if upload_now and meta["docx"] and old.get("status") == "Completed": upload(run_id, cfg, replace=old.get("uploaded", False))
    return meta

def upload(run_id, cfg, replace=False):
    """Copies the .docx to Google Drive with rclone, converting it to a Google Doc.
    replace=True first removes the previous copy (to the Drive trash) so the folder holds a single, current doc."""
    mp = _meta_path(run_id); meta = json.load(open(mp)); g = cfg.get("gdrive", {})
    remote = (g.get("remote") or "").strip().rstrip(":"); folder = (g.get("folder") or "Brew Logs").strip()
    if not meta.get("docx"): return False, "No document to upload"
    if not remote: return False, "Google Drive remote not set in Settings"
    try:
        if replace: subprocess.run(["rclone", "deletefile", f'{remote}:{folder}/{meta["docx"]}'], capture_output=True, text=True, timeout=120)
        r = subprocess.run(["rclone", "copy", os.path.join(LOG_DIR, meta["docx"]), f"{remote}:{folder}", "--drive-import-formats", "docx"],
                           capture_output=True, text=True, timeout=180)
        ok = r.returncode == 0
        msg = "Uploaded to Google Drive" if ok else ((r.stderr or "").strip().splitlines() or ["rclone failed"])[-1][:200]
    except FileNotFoundError: ok, msg = False, "rclone is not installed on the Pi"
    except Exception as e: ok, msg = False, str(e)[:200]
    meta["uploaded"], meta["upload_msg"] = ok, msg
    json.dump(meta, open(mp, "w"), indent=1)
    return ok, msg

def list_logs():
    out = [json.load(open(p)) for p in glob.glob(os.path.join(LOG_DIR, "*.meta.json"))]
    return sorted(out, key=lambda m: m.get("started", 0), reverse=True)

def recover(cfg):
    """A brew log left without a meta file means the Pi lost power mid-brew: build it from what was recorded."""
    for p in sorted(glob.glob(os.path.join(LOG_DIR, "*.jsonl"))):
        rid = os.path.basename(p)[:-6]
        if os.path.exists(_meta_path(rid)): continue
        ts = [json.loads(l).get("t", 0) for l in open(p) if l.strip().endswith("}")]
        finalize(rid, "Interrupted (power loss or restart)", None, cfg, max(ts) if ts else None)
