# Telstra coverage data

Small files cut from the ACCC's national Telstra data for one demo area: Melbourne to Lerderderg
Gorge (bbox `144.28, -37.95, 145.20, -37.44` as min lon, min lat, max lon, max lat). The city is
where the app is demonstrated, and the gorge, about 50 km to the northwest, has large predicted
dead zones. Port Phillip Bay falls in the southwest of the box and shows as not covered.

**This is modelled coverage.** It is Telstra's prediction for a handheld phone used outdoors, as at
**31 January 2026**. It is not a measurement and not current coverage.

## Files

| File | Contents |
|---|---|
| `coverage_4g_outdoor.geojson` | One MultiPolygon: where 4G is predicted outdoors |
| `coverage_5g_outdoor.geojson` | One MultiPolygon: where 5G (standalone or non-standalone) is predicted outdoors |
| `coverage_4g_gaps.geojson` | One MultiPolygon: the part of the bbox with **no** predicted 4G (5G-only spots included) |
| `sites_telstra.geojson` | One point per row of the Telstra sites list inside the area |
| `coverage_meta.json` | Source, licence, bbox, tolerance, counts, sizes, input hashes, 5G/4G check |

Every coordinate is WGS84 and written **`[longitude, latitude]`**.

Site properties: `rfnsa_id` (not guaranteed unique), `4g_mhz` and `5g_mhz` (lists of bands),
`2g_mhz` (only if listed), `co_funded`, and `co_funding_program` when there is one.

The build also writes compact copies to `mobile/src/coverage/data/`, which the app imports. Do not
edit them by hand.

## Suburbs

`mobile/src/coverage/data/suburbs.json` holds the name, state, postcode and outline of every suburb
in the area. The app uses it to ask Telstra about outages, which it does by suburb. It comes from the
Australian Bureau of Statistics (ASGS Edition 3, 2021), under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):

- `build_suburbs.py` downloads the suburb (SAL) and postal area (POA) boundaries into `data/raw/` the
  first time. Delete those two files to download them again.
- ABS postal areas only **approximate** Australia Post postcodes. A suburb that spans several is
  split, one entry per postcode. A postal area covering under 5% of a suburb is ignored.

To rebuild only this file (no ACCC downloads needed, but the virtual environment is):

```bash
scripts/coverage/.venv/bin/python -B scripts/coverage/build_suburbs.py
```

## Reading the layers

- Point inside the polygon (and not in one of its holes): predicted covered.
- Point inside the bbox but outside the polygon: predicted **not** covered.
- Point outside the bbox: **unknown**. These files say nothing about it.

## Regenerate

1. Download these from the [ACCC data release](https://data.gov.au/data/dataset/4b472a18-d0fa-409c-994a-ab17162bcb90)
   and put them, unzipped, in `data/raw/` (git-ignored):
   - `coverage-map-telstra-4g-outdoor-2026.kml`
   - `coverage-map-telstra-5g-outdoor-2026.kml`
   - `mobile-sites-telstra-2026.csv`
2. From the repo root, with Python 3.11 or newer (GDAL is not needed):

   ```bash
   ./scripts/coverage/build.sh
   ```

It builds all the files and then runs the checks and test points. To check without rebuilding:

```bash
scripts/coverage/.venv/bin/python scripts/coverage/verify_coverage.py
```

To change the area or the simplify tolerance, edit `scripts/coverage/config.json`, update
`scripts/coverage/test_points.json` to match, and rebuild.

## How the layers are made

Each KML is read once, as a stream. Shapes that cannot affect the area are skipped, the rest are
clipped to the bbox and merged, then simplified (topology-preserving, 0.0003 degrees, about 30 m)
and rounded to 5 decimal places (about 1 m). A few zero-area lines in the 4G file are skipped.

## Caveats

- Terrain, trees, buildings, weather, the phone and network load all change real reception. The
  source cells are about 100 m across, so do not rely on a result near an edge.
- Telstra says its outdoor maps lean conservative, so a phone may work where the map says it will
  not. "Not covered" does not prove there is no signal, and "covered" does not guarantee one.
- 5G is **not** entirely inside 4G in the source data. Do not assume 5G coverage implies 4G
  coverage. `coverage_meta.json` (`five_g_without_four_g`) has the size and largest patches.
- The test points' expected values are assumptions from local geography, not field measurements.

## Attribution

Show this wherever the data is displayed:

> Source: Australian Competition and Consumer Commission (ACCC), Mobile Infrastructure Report data
> release, Telstra data as at 31 January 2026,
> [CC BY 2.5 AU](https://creativecommons.org/licenses/by/2.5/au/). Clipped, merged and simplified.
> Coverage is modelled.

And wherever suburb boundaries are used:

> Suburb boundaries: Australian Bureau of Statistics, ASGS Edition 3 (2021),
> [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Clipped and simplified; postcodes are
> ABS postal areas.
