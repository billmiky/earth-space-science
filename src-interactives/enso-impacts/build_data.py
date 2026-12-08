"""Turn the raw NOAA downloads into the small JSON the map reads.

Run after fetch_data.py:  python3 build_data.py ../../unit5-hurricanes-blizzards/enso-impacts-data.json

Method (described to students in the map's "How we measured" panel):
* El Niño / La Niña winters come from NOAA CPC's Oceanic Niño Index (ONI): an episode is
  5+ overlapping 3-month seasons at or above +0.5 °C (La Niña: at or below -0.5 °C).
  A year Y counts as an El Niño year if its Dec–Feb (Y/Y+1) ONI is part of an episode.
  Strength = the highest ONI from Jun–Aug Y to Mar–May Y+1:
  weak 0.5–0.9, moderate 1.0–1.4, strong 1.5–1.9, very strong >= 2.0.
* Seasons of an El Niño year Y: Jun–Aug Y, Sep–Nov Y, Dec Y–Feb Y+1, Mar–May Y+1.
* "Normal" for each place and season = a straight-line trend fitted to the
  ENSO-neutral years (no El Niño or La Niña), 1950 onward. Using a trend removes most of
  the long-term warming, so old and new El Niños are compared fairly.
* Temperature anomaly = season mean minus the trend (°C). Precipitation anomaly =
  season total minus the trend (mm) and as a percent of the trend.
"""
import json, math, os, sys, urllib.request
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
SEAS = ["DJF","JFM","FMA","MAM","AMJ","MJJ","JJA","JAS","ASO","SON","OND","NDJ"]
MONTHS = {"JJA": [(0,6),(0,7),(0,8)], "SON": [(0,9),(0,10),(0,11)],
          "DJF": [(0,12),(1,1),(1,2)], "MAM": [(1,3),(1,4),(1,5)]}
DAYS = [31,28,31,30,31,30,31,31,30,31,30,31]

def oni_table():
    txt = urllib.request.urlopen("https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt").read().decode()
    rows = [l.split() for l in txt.splitlines()[1:] if l.strip()]
    return [(int(r[1]), SEAS.index(r[0]), float(r[3])) for r in rows]

def episodes(oni, sign):
    flag = [False] * len(oni)
    i = 0
    while i < len(oni):
        j = i
        while j < len(oni) and sign * oni[j][2] >= 0.5: j += 1
        if j - i >= 5:
            for k in range(i, j): flag[k] = True
        i = max(j, i + 1)
    return {(y, s): f for (y, s, _), f in zip(oni, flag)}

oni = oni_table()
val = {(y, s): v for y, s, v in oni}
nino, nina = episodes(oni, 1), episodes(oni, -1)
last_y, last_s, last_v = oni[-1]

events, neutral = [], []
for Y in range(1950, last_y + 1):
    k = (Y + 1, 0) if (Y + 1, 0) in val else None   # DJF of Y/Y+1
    window = [val[(Y, s)] for s in range(6, 12) if (Y, s) in val] + \
             [val[(Y + 1, s)] for s in range(0, 4) if (Y + 1, s) in val]
    if k is None:
        # season still in progress: count it if the newest ONI season is part of an El Niño episode
        if window and nino.get((last_y, last_s)) and last_y == Y:
            events.append({"y": Y, "peak": round(max(window), 2), "live": True})
        continue
    if nino[k]:
        events.append({"y": Y, "peak": round(max(window), 2)})
    elif not nina[k]:
        neutral.append(Y)
for e in events:
    p = e["peak"]
    e["cat"] = "weak" if p < 1.0 else "moderate" if p < 1.5 else "strong" if p < 2.0 else "very strong"
nino_years = {e["y"] for e in events}

def season_value(data, Y, season, kind):
    vals = []
    for dy, m in MONTHS[season]:
        y = Y + dy
        v = data.get(f"{y}-{m:02d}")
        if v is None or (isinstance(v, float) and math.isnan(v)): return None
        if kind == "t": vals.append(v - 273.15 if v > 150 else v)
        else:
            nd = DAYS[m - 1] + (1 if m == 2 and (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)) else 0)
            vals.append(v * nd)          # PREC/L is mm/day (monthly mean) -> monthly total
    return sum(vals) / 3 if kind == "t" else sum(vals)

def fit(xs, ys):
    n = len(xs); mx = sum(xs) / n; my = sum(ys) / n
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
    return lambda x: my + b * (x - mx)

locs = json.load(open(os.path.join(HERE, "locations.json")))
out_locs = []
for L in locs:
    if not all(os.path.exists(os.path.join(HERE, "raw", f"{L['id']}_{k}.json")) for k in "tp"):
        print("skipping (no raw data yet):", L["id"]); continue
    rec = dict(L); rec["obs"] = {}; rec["normal"] = {}; rec["cell"] = {}
    for kind in ("t", "p"):
        raw = json.load(open(os.path.join(HERE, "raw", f"{L['id']}_{kind}.json")))
        rec["cell"][kind] = raw["cell"]
        data = raw["data"]
        for season in MONTHS:
            pts = [(Y, season_value(data, Y, season, kind)) for Y in neutral if Y >= 1950]
            pts = [(x, v) for x, v in pts if v is not None]
            trend = fit([x for x, _ in pts], [v for _, v in pts])
            norm = sum(trend(y) for y in range(1991, 2021)) / 30
            rec["normal"].setdefault(season, {})[kind] = round(norm, 1)
            for e in events:
                v = season_value(data, e["y"], season, kind)
                if v is None: continue
                base = trend(e["y"])
                o = rec["obs"].setdefault(season, {}).setdefault(str(e["y"]), {})
                if kind == "t":
                    o["t"] = round(v - base, 2)
                else:
                    o["p"] = round(v - base, 1)
                    o["pp"] = round(100 * (v - base) / base) if base >= 30 else None
    out_locs.append(rec)

out = {
    "built": date.today().isoformat(),
    "oniLatest": {"season": SEAS[last_s], "year": last_y, "value": last_v},
    "events": events,
    "neutralYears": neutral,
    "locs": out_locs,
}
json.dump(out, open(sys.argv[1], "w"), separators=(",", ":"), ensure_ascii=False)
print("events", len(events), "neutral", len(neutral), "locs", len(out_locs))
