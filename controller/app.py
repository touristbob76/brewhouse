import os
import json, time
from flask import Flask, jsonify, request, Response, send_from_directory
from werkzeug.utils import secure_filename
from controller import Controller
import brew, brewlog, library, hardware as hw

ctl = Controller(sim=os.environ.get("BREW_SIM") == "1")
app = Flask(__name__, static_folder="static", static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024
SOUNDS = os.path.join(app.static_folder, "sounds"); os.makedirs(SOUNDS, exist_ok=True)

@app.get("/api/sounds")
def sounds(): return jsonify(sorted(os.listdir(SOUNDS)))
@app.post("/api/sounds")
def upload_sound():
    f = request.files["file"]; n = secure_filename(f.filename)
    if not n.lower().endswith((".mp3", ".wav", ".ogg", ".m4a")): return "unsupported type", 400
    f.save(os.path.join(SOUNDS, n)); return "ok"

@app.get("/")
def index(): return app.send_static_file("index.html")
@app.get("/manifest.webmanifest")
def manifest():
    n = ctl.cfg.get("name", "Brew House")
    m = {"name": n, "short_name": n[:12], "start_url": "/phone", "scope": "/", "display": "standalone", "orientation": "portrait",
         "background_color": "#14161a", "theme_color": "#14161a",
         "icons": [{"src": f"/icon-{s}.png", "sizes": f"{s}x{s}", "type": "image/png", "purpose": "any maskable"} for s in (192, 512)]}
    return Response(json.dumps(m), mimetype="application/manifest+json")
@app.post("/api/notify/test")
def notify_test(): ctl.notify("Test", "Notifications from " + ctl.cfg.get("name", "Brew House") + " are working.", 3, "beer"); return "ok"
@app.get("/api/tilts")
def tilts():
    det = [dict(color=c, sg=r["sg"], temp_f=r["temp_f"], rssi=r.get("rssi"), age=time.time() - r["t"]) for c, r in ctl.scanner.data.items()]
    return jsonify(status=ctl.scanner.status, detected=det, slots=ctl.tilts_state())
@app.get("/api/ferment")
def ferment_status(): return jsonify(ctl.ferm.status())
@app.post("/api/ferment/<color>/stop")
def ferment_stop(color): ctl.ferm.stop(color); return "ok"
@app.post("/api/ferment/<color>/upload")
def ferment_upload(color): ctl.ferm.push_now(color); return "ok"
@app.get("/api/logs")
def logs(): return jsonify(brewlog.list_logs())
@app.post("/api/logs/<rid>/upload")
def log_upload(rid):
    ok, msg = brewlog.upload(rid, ctl.cfg); return jsonify(ok=ok, msg=msg)
@app.get("/logs/<path:name>")
def log_file(name):
    if not name.endswith(".docx"): return "not found", 404
    return send_from_directory(brewlog.LOG_DIR, name, as_attachment=True)
@app.get("/phone")
def phone(): return app.send_static_file("phone.html")
@app.get("/display")
def display(): return app.send_static_file("display.html")
@app.get("/api/state")
def state(): return jsonify(ctl.state())
@app.get("/api/config")
def get_cfg(): return jsonify(ctl.cfg)
@app.post("/api/config")
def set_cfg(): ctl.update_cfg(request.json); return "ok"
@app.get("/api/probes")
def probes(): return jsonify(hw.list_probes())
@app.get("/api/recipe")
def get_recipe(): return jsonify(brew.load_recipe())
@app.post("/api/recipe")
def set_recipe(): brew.save_recipe(request.json); return "ok"
@app.get("/api/library")
def library_list():
    try: return jsonify(ok=True, **library.list_recipes(ctl.cfg))
    except Exception as e: return jsonify(ok=False, msg=str(e)), 400
@app.post("/api/library/load")
def library_load():
    if ctl.seq.running: return jsonify(ok=False, msg="Stop the brew day before loading a different recipe"), 400
    j = request.get_json(silent=True) or {}
    try: r = library.load_next(ctl.cfg) if j.get("next") else library.load(ctl.cfg, str(j.get("path", "")))
    except Exception as e: return jsonify(ok=False, msg=str(e)), 400
    return jsonify(ok=True, name=r.get("name"))
@app.post("/api/<name>/mode")
def mode(name):
    j = request.json; ctl.set_mode(name, j["mode"], j.get("setpoint", 0), j.get("manual", 0)); return "ok"
@app.post("/api/<name>/gains")
def gains(name):
    j = request.json; ctl.set_gains(name, *[float(j[x]) for x in ("kp", "ki", "kd")]); return "ok"
@app.post("/api/pump/<name>")
def pump(name): ctl.set_pump(name, request.json["on"]); return "ok"
@app.post("/api/seq/<action>")
def seq(action):
    j, s = request.get_json(silent=True) or {}, ctl.seq
    {"start": s.start, "stop": s.stop, "skip": s.skip,
     "power": lambda: s.set_power(j["value"]), "ack": lambda: s.ack(j["i"]), "finish": lambda: s.finish(j)}[action]()
    return "ok"
@app.post("/api/calibrate")
def calibrate():
    j = request.get_json(silent=True) or {}
    try: ok, msg = ctl.calibrate(j["probe"], j["action"], j.get("reference"))
    except Exception as e: ok, msg = False, "Invalid request: " + str(e)
    return jsonify(ok=ok, msg=msg), (200 if ok else 400)
@app.post("/api/lag")
def lag():
    j = request.get_json(silent=True) or {}
    try: ok, msg = ctl.lag(j["probe"], j["action"], j.get("value"))
    except Exception as e: ok, msg = False, "Invalid request: " + str(e)
    return jsonify(ok=ok, msg=msg), (200 if ok else 400)
@app.post("/api/clear")
def clear(): ctl.clear_fault(); return "ok"

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)
