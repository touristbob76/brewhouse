import threading, urllib.request

def send(cfg, title, msg, prio=3, tags=""):
    """Push a notification through an ntfy server (https://ntfy.sh by default). No-op if no topic is set."""
    n = cfg.get("ntfy", {}); topic = (n.get("topic") or "").strip()
    if not topic: return
    url = (n.get("server") or "https://ntfy.sh").rstrip("/") + "/" + topic
    h = {"Title": title.encode("ascii", "ignore").decode() or "Brew House", "Priority": str(prio)}
    if tags: h["Tags"] = tags
    def go():
        try: urllib.request.urlopen(urllib.request.Request(url, data=msg.encode(), headers=h), timeout=5).read()
        except Exception as e: print("ntfy failed:", e)
    threading.Thread(target=go, daemon=True).start()
