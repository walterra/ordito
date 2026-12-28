# ordito — NYC taxi crossfilter dashboard

The flagship demo for [ordito](../../README.md): an interactive
**crossfilter dashboard** over 200,000 synthetic NYC yellow-taxi trips, with
**zero third-party dependencies**. No bundler, no chart library, no vDOM —
just the workspace's own `@orditojs/core` and `@orditojs/charts`, plain ES
modules, and hand-rolled SVG rendering.

## What it proves

- **Zero-dep reactivity at scale** — an `@orditojs/charts` crossfilter holds
  the filter state in one `signal`; `computed`s derive the filtered row set
  (a single pass over the table each) and every chart's counts; `effect`s
  repaint the SVG overlays. A filter change touches exactly the effects that
  read the changed signal.
- **The data plane end-to-end** — the dataset ships as one ordito IPC buffer
  (`encodeTable`), is fetched with a live progress bar inside a keyed
  `resource()`, and decodes with `decodeTable()` into typed-array columns that
  are borrowed by the table — never copied.
- **Crossfilter semantics** — seven charts, each filtering on its own
  dimension; every other chart reflects the filtered counts, while a chart
  never filters itself (per-dimension `exclude` pass, classic crossfilter).
- **Virtualization** — 200k filtered rows scroll through `virtualKeyed` over a
  windowed source: only the visible window (±overscan) ever exists in the DOM,
  and rows that stay visible keep their exact nodes.
- **The DOM layer as the whole UI** — `html` / `component` / `mount` render
  everything; every number on screen is a binding.

## Run it

```sh
pnpm install                     # repo root — test-only devDeps live here
node scripts/generate-data.ts   # deterministic 200k trips → data/trips.bin (~7.6 MiB)
node server.mjs                 # → http://localhost:4173  (PORT=… to override)
```

Tests (from the repo root; `examples/dashboard` is a workspace package so
`@orditojs/core`, `@orditojs/charts` and `jsdom` resolve):

```sh
node --test examples/dashboard/test/*.test.mjs
```

## The dataset

`scripts/generate-data.ts` — mulberry32 PRNG, **seed 42**, fully deterministic
(two runs are byte-identical). ~200,000 trips over 30 days
(2026-11-01 → 11-30), encoded with core's own `encodeTable()`
(float32 metrics) into ordito's versioned IPC format.

Columns: `ts` (epoch seconds), `day`, `hour`, `weekday`, `borough`
(Manhattan/Brooklyn/Queens/Bronx/JFK/LGA), `passengers`, `payment`
(Card/Cash/Split/Other), `distance` km, `duration` min, `fare` USD,
`lat`/`lon` pickup coordinates (degrees, float32) drawn from
hand-picked per-borough zone centroids with seeded Gaussian jitter.

The correlations are the point — cross-filtering *reveals structure*:

- **Rush-hour demand** — weekday trips concentrate in 07–09 and 16–19
  (weekends shift to midday + late-night nightlife), so the hour histogram
  shows the twin peaks.
- **Congestion** — rush hour drops average speed to ~0.55×, so rush-hour rows
  have longer durations and (via the time-based meter component) higher fares
  for the same distance. Filter to a rush hour and watch mean duration climb.
- **Airports** — JFK/LGA boroughs (~12% of trips) have much longer distances,
  +$6/+$2.50 surcharges, highway speeds, more passengers, and card-heavy
  payment. Filter borough → JFK and mean fare jumps.
- **Fare model** — `$2.50 + $2.60/km + $0.35/min` + surcharges: fare, distance
  and duration correlate but stay independently filterable.
- **Pickup geography** — each borough's pickups cluster around 3–5 zone
  centroids (Midtown/UES/Downtown in Manhattan; Downtown Brooklyn +
  Williamsburg; JFK/LGA-adjacent + residential in Queens; Yanks + Grand
  Concourse + South Bronx), with rush-hour demand shifting Manhattan toward
  Midtown/Downtown and weekend nights toward Williamsburg/Astoria. Airport
  pickups hug the JFK/LGA field coordinates. Brush a rectangle on the map to
  cross-filter by lat/lon box.

## Charts & filters

Six SVG charts (hand-rolled rects, fixed scale from the full dataset; the
brush gesture, band hit-tests and the crossfilter itself come from
`@orditojs/charts`):
**fare histogram** (36 bins, p98 ceiling), **pickup hour of day**, **borough
bars**, **weekday × hour heatmap**, **passengers** (one bin per rider count)
and **distance** (30 bins over km, p98 ceiling) — plus a hand-drawn
**pickup map** (SVG borough outlines + 40×40 lon/lat grid density) that
cross-filters on a brushed lat/lon bounding box. Every dynamic readout (the
active range and hover info) lives in the chart's single caption row — there
is no per-chart footer.

- Muted bars = full dataset; accent bars = the current filtered set.
- **Drag to brush** — press and drag across any chart to select a range on
  its dimension: a bin range on the histograms, a contiguous span on the
  borough bars, the bounding box of cells on the heatmap. A translucent band
  tracks the pointer while you drag.
- **Live updates during the drag** — the dimension's filter signal is written
  at most once per animation frame while the pointer moves, so the other
  charts' overlays, the stats panel and the virtualized table re-crossfilter
  *while* you drag, not just on release (one write per frame → exactly one
  recompute per frame; no `batch()` needed — see the comment in `app.js`).
- **Click** a bar/cell to filter or toggle it (a gesture with < 4px of
  movement is a click); clicking the active single-bin selection clears it.
- **Double-click** a chart (or a chip's ✕, or **Clear all**) removes its
  filter. Dragging a new range on an already-filtered dimension replaces it.
- All interactions use **pointer events** with `setPointerCapture` — touch
  and pen work; drags clamp at the chart edges and a release outside the
  chart still finalizes. Filters AND together; each chip on the filter bar
  names its dimension and its active range (wide brushed sets are summarized
  like "Sun 08:00, Sun 09:00, Sun 10:00 +6 more").
- Numbers panel (total / filtered trips, mean fare, mean duration) and the
  virtualized trip table are pure bindings off the same computeds.
- **The map** — drag a rectangle to filter pickups by a lon/lat box (a `GEO`
  chip appears; the density drains inside the box while the rest stays lit);
  press inside the box to move it, or near an edge to resize; click a
  borough polygon (or the JFK/LGA markers) to toggle that borough; the map's
  own density reshapes live whenever *other* dimensions filter. Density is
  grid-binned (40×40 over the fixed geo box, never 200k individual dots):
  a muted underlay of the full density plus an accent overlay whose opacity
  scales with √(filtered/full) per cell.
- Optional perf readout: the **recompute ms** button in the footer toggles a
  corner HUD with the filter write → settle latency (measured from the
  signal write through the scheduler flush).
- **Drag a row onto a panel** (core `draggable`/`dropZone` primitives) — each
  visible table row is a drag source carrying its trip facts; dropping it on
  a chart panel creates that panel's filter: the borough card adds the row's
  borough (a no-op when it is already selected), the fare card creates a
  ±1-bin band around the row's fare, the hour card the row's hour bin, the
  map card a ±0.005° box around the row's pickup. Only trip payloads are
  accepted (`accept`); zones highlight (quiet accent outline) while a
  compatible drag hovers. Keyboard path for free: focus a row, **Space**
  grabs, arrows target zones, **Enter** commits, **Escape** cancels.
  (Depends on the `draggable`/`dropZone` API — see the demo commit that
  wired it; it needs a rebase if that API changes shape.)

## Architecture

```
resource("trips") ──fetch+stream──▶ decodeTable ──▶ borrowed typed-array columns
                                                        │
filters = signal({ fare, hour, borough, cell })  ◀── chart interactions
        │
        ├─ computed filteredAll  = filteredIndices(cols, filters)        (1 pass)
        ├─ computed per-dim counts = binCounts(cols, filteredIndices(…, dim)) (4 passes,
        │    each dimension excluded from its own chart → crossfilter semantics)
        └─ computed totals = stats(filteredAll)
                │
        effects: chart overlay rects, heat-cell opacity, selection outlines,
                 stat bindings, filter chips, virtualKeyed window
                │
        virtualKeyed(filteredWindowedSource) ── only visible rows in the DOM
```

Everything lives in four plain modules: `src/filters.js` (the dataset layer —
binning, density grids, chip labels — and the trip crossfilter built on
`@orditojs/charts`' `createCrossfilter`, importable from Node and the
browser), `src/charts.js` (SVG chart components on `html`/`effectScope`, with
`@orditojs/charts`' `attachBrush` + band math), `src/map.js` (the pickup map
+ its 2-D box-brush gesture), `src/app.js` (signals → computeds → effects).
`index.html` resolves `@orditojs/core` and `@orditojs/charts` through an
import map pointed straight at `packages/core/dist/` and
`packages/charts/dist/` — the demo imports the workspace, nothing else.

## Performance (from `test/filters.test.mjs`, Node 24+)

| operation | time |
|---|---|
| filter pass over 200,000 rows | **~10–25 ms** (budget: 50 ms) |
| full crossfilter recompute (7 single passes: numbers panel + 6 charts) | **~100 ms** |
| dataset on the wire | 7.6 MiB, decoded zero-copy into typed-array views |

The filter passes run through `@orditojs/charts`' general-purpose crossfilter
(one pass of cheap column reads per active dimension), not the demo's former
hand-tuned hot loop — a deliberate trade of a few milliseconds per pass for
not maintaining a second crossfilter implementation.

The jsdom tests (`test/app-smoke.test.mjs`, `test/brush.test.mjs`) boot the
real app against the real dataset: the smoke test asserts the rendered
dashboard cross-filters end to end (click a borough, brush a fare range,
clear); the brush test synthesizes pointer gestures and asserts the filter
commits **mid-drag** (before pointerup) with the other charts, stats and band
overlays updating live, plus the click/normalize/clamp edge cases — jsdom is
a test-only devDep; the demo itself ships zero dependencies.

## Known limits

- The borough chart and heatmap brush contiguous spans / bounding boxes, not
  arbitrary multi-select sets — click still toggles membership one at a time
  (classic crossfilter category behavior).
- Chart geometry is computed once from the full dataset; percent-of-total
  scaling would need a rescale effect (deliberately left out to keep the
  "muted = full, accent = filtered" comparison honest).