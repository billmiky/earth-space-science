"""Download monthly NOAA gridded observations for each hotspot.

Temperature: GHCN_CAMS 0.5° monthly mean 2 m air temperature (NOAA CPC, via NOAA PSL).
Precipitation: PREC/L 0.5° monthly precipitation over land (NOAA CPC, via NOAA PSL).
Raw CSVs go to ./raw/ (not committed). Run: python3 fetch_data.py
"""
import csv, io, json, math, os, time, urllib.request

BASE = "https://psl.noaa.gov/thredds/ncss/grid/Datasets/"
SETS = {"t": ("ghcncams/air.mon.mean.nc", "air"),
        "p": ("precl/0.5deg/precip.mon.mean.0.5x0.5.nc", "precip")}
HERE = os.path.dirname(os.path.abspath(__file__))
os.makedirs(os.path.join(HERE, "raw"), exist_ok=True)

def fetch(url):
    for attempt in range(6):
        try:
            with urllib.request.urlopen(url, timeout=180) as r:
                return r.read().decode()
        except Exception as e:
            print("  retry", e, flush=True); time.sleep(3 * 2 ** attempt)
    raise RuntimeError("failed: " + url)

def get(path, var, lat, lon, y0=1950, y1=2026):
    rows = []
    for a in range(y0, y1 + 1, 10):  # the server times out on long requests: ask a decade at a time
        b = min(a + 9, y1)
        url = (f"{BASE}{path}?var={var}&latitude={lat}&longitude={lon % 360:.3f}"
               f"&time_start={a}-01-01T00:00:00Z&time_end={b}-12-01T00:00:00Z&accept=csv")
        rows += list(csv.reader(io.StringIO(fetch(url))))[1:]
    out = {}
    for r in rows:
        v = float(r[4]) if r[4] not in ("", "NaN", "nan") else math.nan
        if v > 1e19 or v < -1e19: v = math.nan
        out[r[0][:7]] = v
    return out, (float(r[2]), float(r[3]))

def probe(path, var, lat, lon):
    s, cell = get(path, var, lat, lon, 1991, 2000)
    return good(s, "1991", "2000"), cell

def good(series, a="1950", b="2025"):
    vals = [v for k, v in series.items() if a <= k[:4] <= b]
    return vals and sum(not math.isnan(v) for v in vals) / len(vals) > 0.95

from concurrent.futures import ThreadPoolExecutor

def job(L, key):
    path, var = SETS[key]
    fn = os.path.join(HERE, "raw", f"{L['id']}_{key}.json")
    if os.path.exists(fn): return
    # nearest grid cell first; if it is ocean/missing, nudge 0.5 degrees toward land
    tries = [(0, 0)] + [(dy, dx) for dy in (-.5, 0, .5) for dx in (-.5, 0, .5) if (dy, dx) != (0, 0)]
    for dy, dx in tries:
        ok, cell = probe(path, var, L["lat"] + dy, L["lon"] + dx)
        if ok: break
    else:
        print("NO GOOD CELL", L["id"], key, flush=True); return
    s, cell = get(path, var, L["lat"] + dy, L["lon"] + dx)
    json.dump({"cell": cell, "data": s}, open(fn, "w"))
    print(L["id"], key, "cell", cell, "missing", sum(math.isnan(v) for v in s.values()), flush=True)

locs = json.load(open(os.path.join(HERE, "locations.json")))
with ThreadPoolExecutor(4) as ex:
    for f in [ex.submit(job, L, k) for L in locs for k in SETS]:
        f.result()
