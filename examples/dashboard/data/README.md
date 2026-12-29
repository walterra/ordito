# demo data assets

## `trips.bin`

**Build-time REAL data, committed.** 200,000 real NYC yellow-taxi pickups
from **October 2026**, built by `../scripts/build-real-data.ts` into an
ordito IPC buffer (`encodeTable`, the same encoding the synthetic generator
uses). Decoded in the browser with the framework's zero-copy
`decodeTable()` — no network round-trips beyond this one file. Nothing about
the dataset is synthetic anymore: no PRNG, no jitter, no invented fares —
the only derived numbers are unit conversions and the pickup coordinates
(see “Derived vs real” below).

> **Attribution:** trip records and taxi-zone data © New York City Taxi &
> Limousine Commission (TLC), City of New York — open data
> (https://www.nyc.gov/site/tlc/about/tlc-trip-record-data.page).

### Pinned sources (both sha256-verified by the builder on every run)

| input | URL | sha256 | size |
| --- | --- | --- | --- |
| trips | `https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2026-10.parquet` | `c6f2b92a084aaea876f54fe191c0b0059fac657ffa9fc7435289ae96e1318368` | 75,037,842 B |
| zone lookup | `https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv` | `1a99e105092230f8620f301edcca7f80d3080642ff404d28ed957d3fa222c8ed` | 12,331 B |
| zone polygons (centroids only) | `https://d37ci6vzurychx.cloudfront.net/misc/taxi_zones.zip` | `f6d711917bb4340f8f644d5366c51665489eb2d426dd1a4a55677721ae5adf17` | 1,022,574 B |

All three verified reachable from this machine on **2026-12-28** (access
date). Extraction runs through the DuckDB CLI (build-time only; the demo
itself stays zero-dep and zero-fetch at runtime).

### Filter funnel (row counts in → out, exact)

| step | rows in | rows out | dropped |
| --- | --- | --- | --- |
| parquet rows as published | — | 4,366,094 | — |
| pickup inside October 2026 (local wall time) | 4,366,094 | 4,366,059 | 35 stray records (the file holds a 2009 record and some Nov-2026 ones) |
| PULocationID zone is Manhattan/Brooklyn/Queens/Bronx, **or** zone name is “JFK Airport”/“LaGuardia Airport” | 4,366,059 | 4,358,564 | 7,495 — Staten Island 596 (the map geometry has no SI), EWR/Newark 490, “Unknown”-borough zones 4,407, “Outside of NYC” 2,002 |
| `total_amount > 0` (what the rider paid) | 4,358,564 | 4,341,753 | 16,811 (zero/negative: voided, disputed, corrupt) |
| `total_amount ≤ 500` (outlier cap) | 4,341,753 | 4,341,676 | 77 |
| duration ∈ (0, 240] min | 4,341,676 | 4,287,171 | 54,505 |
| `trip_distance > 0` | 4,287,171 | 4,138,965 | 148,206 (zero-distance records) |
| `trip_distance ≤ 50 mi` (outlier cap) | 4,138,965 | **4,138,107** | 858 (impossible pickups — the file contains “trips” of 200k+ miles inside one borough) |
| deterministic sample (`ORDER BY md5(pickup ts ‖ PULocationID ‖ DOLocationID ‖ fare_amount)` + full-column tie-breakers, `LIMIT 200000`) | 4,138,107 | **200,000** | — |

### Column mapping rules (exact)

- **`ts`** — the TLC file stores naive America/New_York **wall time**. The
  builder encodes that wall time as UTC epoch seconds (i.e. `epoch()` of the
  naive timestamp), so the app’s `getUTC*` rendering shows the rider’s local
  clock and stays consistent with the `hour`/`weekday` columns. This is
  deliberately *not* the true UTC instant: in October the stored value runs
  4 h ahead of real UTC (EDT). Documented here because the app renders
  `ts` with `getUTC*` (`src/app.js formatTime`).
- **`day`** — days since 2026-10-01 (0–30), from `ts`.
- **`hour` / `weekday`** — derived from `ts` (0–23; 0 = Sunday, matching
  `Date#getUTCDay` and the heatmap).
- **`borough`** — from the pickup zone (`PULocationID`) in the zone lookup:
  Manhattan → 0, Brooklyn → 1, Queens → 2, Bronx → 3. Trips whose **zone
  name** is “JFK Airport” → 4 or “LaGuardia Airport” → 5 (both zones are
  borough-Queens in the lookup, so the name match must come first). Staten
  Island, EWR and the “Unknown”/“N/A” zones are excluded (funnel above).
- **`passengers`** — the real `passenger_count`, kept as-is. TLC leaves it
  NULL on the card/flex-fare rows where no rider count was recorded: in the
  sample, NULL → `0`, which is TLC’s own “not reported” sentinel and shares
  the `pax` histogram’s bin 0 (the UI’s bin labels were extended 1–5 → 0–9
  for the real range instead of faking counts). Sample: 29.6 % bin 0,
  max 6.
- **`payment`** — TLC `payment_type`: `0 → Card`, `1 → Cash`,
  `2/3/4 → Other` (any other code, e.g. 5 “Unknown”, also lands in Other).
  TLC’s canonical codes are 0 = Flex Fare/unknown, 1 = Cash, 2 = Credit
  card, 3 = No charge, 4 = Dispute, 5 = Unknown — the demo’s labels are the
  coarse mapping above, per the dataset decision. The “Split” label in
  `src/filters.js` `PAYMENTS` simply has **no members** in this dataset; the
  label list is left untouched (payment has no chart slot in the demo).
- **`fare`** — `total_amount` (the full amount the rider paid, incl. taxes,
  surcharges, tolls and tips), rounded to cents.
- **`distance`** — `trip_distance` (miles) × 1.60934 → km, rounded to
  2 decimals (same rounding as the old synthetic data).
- **`duration`** — dropoff − pickup in minutes, rounded to 1 decimal.
- **`lat`/`lon`** — the **pickup-zone centroid** from
  `data/zone-centroids.json` (below). Every pickup in a zone shares that
  zone’s single point; **no per-trip jitter is added** — the map’s density
  blobs are honest zone-shaped clusters, nothing invented.

### Derived vs real (AGENTS.md rule 6)

- **Real, as published by TLC:** pickup/dropoff timestamps, pickup zone
  (→ borough id), passenger counts, payment codes, trip distance, fares.
- **Derived by the builder:** km conversion, minute conversion, cents
  rounding, `day`/`hour`/`weekday`, borough/payment ids, the deterministic
  sample.
- **Derived proxy points:** `lat`/`lon` are polygon **centroids** of TLC’s
  official taxi-zone shapefile (see `zone-centroids.json`) — representative
  zone points, NOT official TLC coordinates and NOT trip locations. They
  carry no synthetic spread.

### Determinism

Same pinned inputs + same DuckDB version → **byte-identical** `trips.bin`.
Verified: two consecutive `node scripts/build-real-data.ts` runs produce the
same sha256 (`5754dbe79fb5591a4fdc212e5c2a84b22e63edc222cff913956766998b748965`
for this build). The sample order is a stable total order (md5 of a
unique-ish trip key, with every source column as tie-breaker — rows tied on
all columns are byte-identical, so their relative order cannot matter).

### What the sample looks like (Oct 2026 file, as it is)

200,000 trips · fare median $25.26 (p10 $14.40, p90 $58.96, mean $32.00 —
this file’s fares run heavier than real-world TLC reference months; that is
what the pinned source contains and nothing was rescaled) · mean distance
5.86 km · mean duration 18.8 min · borough mix: Manhattan 87.8 %, JFK 3.5 %,
Brooklyn 3.4 %, LGA 2.7 %, Queens 2.1 %, Bronx 0.5 % (airports together
6.2 % — clearly visible in the borough chart) · rush-hour share 35.3 % with
the morning/evening peaks intact · payments: Card 29.3 %, Cash 62.4 %,
Other 8.3 %.


## `zone-centroids.json`

**Build-time derived artifact, committed.** One WGS84 point per TLC taxi
zone — the **centroid of the zone’s official polygon** — so real trip
records (which carry only a `PULocationID`, never coordinates) can be placed
on the demo map. Generated by `../scripts/build-zone-centroids.mjs` from the
pinned TLC zone shapefile (`taxi_zones.zip`, URL + sha256 in the table
above; ESRI shapefile in EPSG:2263, centroids via DuckDB’s spatial
`ST_Centroid` + `ST_Transform` to EPSG:4326). 263 zones; the lookup’s two
polygon-less pseudo-zones (264 “N/A”, 265 “Outside of NYC”) carry no trips
that survive the borough filter.

**These are derived representative points** — polygon centroids, not
official TLC coordinates, and definitively not per-trip locations. All
pickups within a zone render at the same point by design; the demo does not
jitter them.

## `base-layer.js`

**Build-time real geometry, committed.** The map base layer is NOT hand-drawn:
it is generated by `../scripts/simplify-base.mjs` (`node scripts/simplify-base.mjs`
to regenerate) from real cartographic boundaries, fetched once with plain node
fetch:

> US Census Bureau TIGERweb cartographic county layer (verified serving
> GeoJSON on 2026-12-28; query URL embedded in the module as
> `BASE_LAYER_SOURCE`):
> `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query?where=GEOID IN ('36047','36081','36005','36061','36085')&outFields=GEOID,NAME&outSR=4326&f=geojson`

NYC's five boroughs are counties — New York (Manhattan), Kings (Brooklyn),
Queens, Bronx, Richmond (Staten Island) — so each polygon's edge IS real
shoreline where it meets water. Raw source: 3,887 vertices; Douglas–Peucker
(one global epsilon, binary-searched to budget) commits 2,400 — inside the
1500–3000 budget the demo commits as a readable ES module. Runtime stays
zero-dep and zero-fetch: the app only imports this committed file.

Borough ids match `../src/filters.js` `BOROUGHS`: Manhattan 0, Brooklyn 1,
Queens 2, Bronx 3; Staten Island is emitted as id `-1` (no filter slot — it
sits west of the map's longitude box) and renders as shoreline only.

Known source caveat, documented in `../src/map.js`: census county boundaries
follow the **mid-channel** of the East and Harlem rivers, so those two rivers
would otherwise tile into land. They are re-carved at render time as
water-coloured channel strokes along their real courses (standard cartographic
treatment for narrow rivers at small scale). Everything else — Hudson,
Upper/Lower Bay, Jamaica Bay, the Rockaway spit, the Atlantic shore — is the
committed real geometry.
## `streets.js`

**Build-time real street geometry, committed.** Same discipline as
`base-layer.js`: generated by `../scripts/build-streets.mjs` (`node
scripts/build-streets.mjs` to regenerate) from the US Census TIGERweb
Transportation road layers (verified serving GeoJSON on 2026-12-28; every
query URL is embedded in the module as `STREET_QUERY_URLS`):

- **Primary Roads** (layer 2) over the NYC box — highways and grand
  avenues (FDR Drive, Cross Bronx, the Belt/West Side highway…).
- **Secondary Roads** (layer 6) over the NYC box — city arterials.
- **Local Roads** (layer 7) queried for the Manhattan box only — the
  cross-street grid is what makes the island read as Manhattan at this
  scale.

Raw source: 91,389 segments; Douglas–Peucker with **per-class budgets**
(binary-searched per class, because DP keeps polyline endpoints — a class
can never commit fewer segments than it has polylines) commits 7,899
(Primary 700, Secondary 1,099, Local 6,100). Each committed line is a flat
`[lon, lat, …]` polyline in WGS84.

At render time (`../src/map.js`) streets draw as three faint tiers under
the pickup-density dots and are **clipped to the union of the borough
polygons** (`clipPath` over the `base-layer.js` geometry) — the query box
includes roads over water and across state lines that must not appear. The
rivers re-carve over the street layer for the same mid-channel reason
documented for `base-layer.js`. Runtime stays zero-dep and zero-fetch: the
app only imports this committed file.
