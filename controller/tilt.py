"""Tilt hydrometer support. A Tilt broadcasts its gravity and temperature as a Bluetooth (iBeacon) advertisement;
the Pi just listens (no pairing). Needs the `bleak` package and the Pi's built-in Bluetooth."""
import asyncio, math, random, threading, time

# Each colour has its own beacon UUID: A495BB<10..80>-C5B1-4B44-B512-1370F02D74DE
UUIDS = {f"a495bb{n:02x}c5b14b44b5121370f02d74de": c for n, c in
         ((0x10, "red"), (0x20, "green"), (0x30, "black"), (0x40, "purple"), (0x50, "orange"), (0x60, "blue"), (0x70, "yellow"), (0x80, "pink"))}
COLORS = list(UUIDS.values())

def parse_ibeacon(d):
    """Apple manufacturer data -> (colour, specific gravity, temp F) or None.  major = temp F, minor = SG x 1000
    (Tilt Pro: temp x 10 and SG x 10000, recognised by minor >= 5000)."""
    if len(d) < 22 or d[0] != 0x02 or d[1] != 0x15: return None
    color = UUIDS.get(bytes(d[2:18]).hex())
    if not color: return None
    major, minor = int.from_bytes(d[18:20], "big"), int.from_bytes(d[20:22], "big")
    sg, temp = (minor / 10000, major / 10) if minor >= 5000 else (minor / 1000, float(major))
    if not (0.9 <= sg <= 1.3) or not (20 <= temp <= 200): return None      # ignores test / invalid packets
    return color, sg, temp

class TiltScanner:
    """Background Bluetooth listener. .data = {colour: {sg, temp_f, rssi, t}}, .status = text for the Settings screen."""
    def __init__(self):
        self.data, self.status, self.last = {}, "starting...", time.time()
        threading.Thread(target=lambda: asyncio.run(self._main()), daemon=True).start()

    async def _main(self):
        try: from bleak import BleakScanner
        except ImportError:
            self.status = "the bleak package is not installed (sudo apt install python3-bleak, or pip install bleak)"; return
        def cb(device, adv):
            r = parse_ibeacon(adv.manufacturer_data.get(0x004C, b""))
            if r:
                self.data[r[0]] = {"sg": r[1], "temp_f": r[2], "rssi": adv.rssi, "t": time.time()}; self.last = time.time()
        while True:
            try:
                async with BleakScanner(cb):
                    self.status = "scanning"; self.last = time.time()
                    while time.time() - self.last < 900 or self.data: # restart the scan if it goes quiet for 15 min
                        await asyncio.sleep(5)
                        if time.time() - self.last > 900: break
            except Exception as e:
                self.status = "Bluetooth problem: " + str(e)[:120]
            await asyncio.sleep(10)

class SimTilts:
    """Simulated Tilts (BREW_SIM=1): a red and a blue one fermenting. speed = simulated seconds per real second."""
    status = "simulation"
    def __init__(self, speed=3000): self.t0, self.speed = time.time(), speed
    @property
    def data(self):
        now = time.time(); d = (now - self.t0) * self.speed / 86400
        r = lambda s: random.uniform(-s, s)
        return {"red": {"sg": 1.010 + 0.042 * math.exp(-d / 2.5) + r(.0004), "temp_f": 66 + 1.5 * math.sin(d * 6.28) + r(.1), "rssi": -61, "t": now},
                "blue": {"sg": 1.016 + 0.049 * math.exp(-d / 3.5) + r(.0004), "temp_f": 64 + r(.2), "rssi": -72, "t": now}}
