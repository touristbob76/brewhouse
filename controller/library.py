"""Recipe library: fetch recipes from the private Brewhouse GitHub repo and load them as the brew-day recipe.
Config (Settings > Recipe library): cfg["library"] = {"repo": "owner/name", "branch": "main", "token": "<read-only token>"}."""
import base64, json, urllib.request, urllib.error, urllib.parse
import brew

API = "https://api.github.com"

def _get(cfg, path):
    lib = cfg.get("library") or {}
    repo, token, branch = (lib.get("repo") or "").strip(), (lib.get("token") or "").strip(), (lib.get("branch") or "main").strip()
    if not repo or not token: raise ValueError("Set the recipe library repo and token in Settings first")
    url = f"{API}/repos/{repo}/contents/{urllib.parse.quote(path)}?ref={urllib.parse.quote(branch)}"
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                                               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "brewhouse-controller"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404: return None
        raise ValueError(f"GitHub error {e.code}: {e.read().decode(errors='ignore')[:200]}")
    except urllib.error.URLError as e:
        raise ValueError(f"Can't reach GitHub: {e.reason}")

def _json(cfg, path):
    j = _get(cfg, path)
    if j is None: return None
    if j.get("content"): return json.loads(base64.b64decode(j["content"]).decode())
    with urllib.request.urlopen(j["download_url"], timeout=20) as r: return json.load(r)

def list_recipes(cfg):
    """Recipes in the library, newest first, plus which one was sent as the next brew day."""
    files = _get(cfg, "recipes") or []
    nxt = _json(cfg, "brewday/next.json") or {}
    out = []
    for f in files:
        if f.get("type") != "file" or not f["name"].endswith(".json"): continue
        out.append(dict(path=f["path"], name=f["name"][:-5].replace("-", " ").title()))
    return dict(recipes=sorted(out, key=lambda x: x["name"]), next=nxt)

def to_controller(r, current):
    """Turn a Brewhouse recipe file into the controller's recipe.json (keeps the Tilt choice if the recipe has none)."""
    c = (r.get("computed") or {}).get("controller")
    if not c: raise ValueError("This recipe has no brew-day data yet. Open it in the Brewhouse app and Save once.")
    out = brew.load_recipe()
    out.update(json.loads(json.dumps(c)))
    if not out.get("tilt"): out["tilt"] = current.get("tilt", "")
    return out

def load(cfg, path):
    if not path.startswith("recipes/") or not path.endswith(".json") or ".." in path: raise ValueError("Bad recipe path")
    r = _json(cfg, path)
    if r is None: raise ValueError("Recipe not found in the library")
    rec = to_controller(r, brew.load_recipe())
    brew.save_recipe(rec)
    return rec

def load_next(cfg):
    nxt = _json(cfg, "brewday/next.json") or {}
    if not nxt.get("path"): raise ValueError("No recipe has been sent from the Brewhouse app yet")
    return load(cfg, nxt["path"])
