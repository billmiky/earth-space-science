# El Niño impacts map — data build

The map itself is the hand-written page `unit5-hurricanes-blizzards/enso-impacts.html`
(no build step). This folder only rebuilds its data file.

- `locations.json` — the hotspot cities, the **expected** El Niño signal for each season
  (`[direction, reliability]`: direction +1 wetter/warmer, −1 drier/cooler; reliability
  1 weak, 2 moderate, 3 strong), and the student-facing note. Expected signals follow NOAA
  Climate.gov / CPC El Niño impact maps (Ropelewski & Halpert 1987) and regional services.
- `fetch_data.py` — downloads monthly NOAA GHCN-CAMS temperature and PREC/L precipitation
  for each city's grid cell into `raw/` (gitignored). The PSL server rate-limits, so this
  takes a while.
- `build_data.py` — reads NOAA CPC's ONI, finds El Niño years and strengths, computes
  seasonal anomalies vs. a trend line through ENSO-neutral years, and writes the JSON.

To refresh (e.g. as the current El Niño goes on):

```bash
cd src-interactives/enso-impacts
rm -rf raw && python3 fetch_data.py
python3 build_data.py ../../unit5-hurricanes-blizzards/enso-impacts-data.json
```
