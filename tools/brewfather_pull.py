"""Pull every recipe from Brewfather into imports/brewfather/<id>.json (run by the GitHub Action).
Needs env BREWFATHER_USER_ID and BREWFATHER_API_KEY (API key with "Read Recipes" scope)."""
import base64, json, os, sys, time, urllib.request, urllib.error

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "imports", "brewfather")
uid, key = os.environ.get("BREWFATHER_USER_ID", "").strip(), os.environ.get("BREWFATHER_API_KEY", "").strip()
if not uid or not key:
    sys.exit("Set the BREWFATHER_USER_ID and BREWFATHER_API_KEY repository secrets first.")
auth = "Basic " + base64.b64encode(f"{uid}:{key}".encode()).decode()

def get(url):
    for attempt in range(5):
        req = urllib.request.Request(url, headers={"Authorization": auth, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r: return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429: time.sleep(int(e.headers.get("Retry-After", "30"))); continue
            sys.exit(f"Brewfather API error {e.code}: {e.read().decode()[:300]}")
    sys.exit("Brewfather API kept rate-limiting; try again later.")

os.makedirs(OUT, exist_ok=True)
seen, after = set(), None
while True:
    url = "https://api.brewfather.app/v2/recipes?complete=true&limit=50" + (f"&start_after={after}" if after else "")
    page = get(url)
    for r in page:
        rid = r.get("_id") or r.get("name", "recipe")
        safe = "".join(c for c in rid if c.isalnum() or c in "-_")[:80]
        with open(os.path.join(OUT, safe + ".json"), "w") as f: json.dump(r, f, indent=1)
        seen.add(safe + ".json")
    if len(page) < 50: break
    after = page[-1]["_id"]
for name in os.listdir(OUT):                       # drop recipes that were deleted in Brewfather
    if name.endswith(".json") and name not in seen: os.remove(os.path.join(OUT, name))
print(f"Pulled {len(seen)} recipes from Brewfather")
