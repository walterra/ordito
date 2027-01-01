# @orditojs/charts

First-party charting for ordito: reactive SVG charts from columnar data.
Zero third-party runtime dependencies (`@orditojs/core` is a peer dependency,
so one kernel instance is shared with the host app). Pre-1.0: the public API
may still grow; nothing is removed without a major-range discussion.

The package renders immediately and disposes through the template disposer —
every chart is an ordinary ordito view, mounted and torn down the way any
ordito view is.

## Quick start

```ts
import { effectScope, mount } from "@orditojs/core";
import { barChart } from "@orditojs/charts";

const view = barChart({
  data: {
    columns: [
      { id: "host", label: "Host", role: "dimension" },
      { id: "requests", label: "Requests", role: "metric", format: { kind: "number", notation: "compact" } },
    ],
    rows: [["edge-1", 12400], ["edge-2", 8900], ["edge-3", 2300]],
  },
});

const scope = effectScope();
let dispose = () => {};
scope.run(() => {
  dispose = mount(view, hostElement);
});
// later:
dispose();
scope.dispose();
```

## Data model

Charts consume **columnar data**: `columns` describe the table, `rows` are
arrays of cells aligned to column order.

```ts
interface ChartData {
  columns: { id: string; label: string; type?: string; role?: string; format?: LooseFormat }[];
  rows: Cell[][]; // Cell = number | string | boolean | null | scalar[]
}
```

- `role` is a producer hint: charts pick their columns by `role` ("dimension",
  "metric", "x") when you don't name them.
- `format` carries display intent (`kind: "percent" | "number"`,
  `notation: "compact"`, `maximumFractionDigits`, …); charts format values
  with it unless you pass an explicit `format`.
- A `null` cell is a **gap, never a zero**: lines break, bars stay empty.

## Chart types

### `barChart` — horizontal bars

Dimension labels, scaled bars on a nice domain, direct value labels, grid
lines.

```ts
barChart({
  data,
  dimension: "host",            // or omitted: the column with role "dimension"
  metric: "requests",           // or omitted: the column with role "metric"
  theme,                        // optional, see Theming
  colorOf: (key) => key.startsWith("edge") ? "#00BDA0" : undefined, // per-category hook
  valueLabel: (v) => `${v} req`,                                                // label hook
});
```

### `metricChart` — headline value + delta chip + sparkline

```ts
metricChart({
  data,
  value: "cpu",        // the headline column (first row)
  trend: "cpuTrend",   // optional: array cell -> sparkline
  secondary: "cpuPrev" // optional: previous value -> up/down delta chip
});
```

### `lineChart` / `areaChart` — multi-series over time or a numeric axis

```ts
lineChart({
  data,               // an "x" column (date strings, epoch ms, or numbers) + series columns
  series: [{ column: "cpu" }, { column: "mem", color: "#61A2FF" }], // optional: explicit series
  legend: true,       // per-lane color legend
});
```

Behavior contract:

- **Nulls are gaps** — a row without a sample breaks the line.
- **Mismatched units get their own lanes**, stacked on one x axis: a percent
  series and a degree reading never share a scale.
- Axis ticks are nice numbers (linear) or calendar boundaries (time), and
  only the last lane prints x labels.

### `compositionChart` — panel grids

Lay prepared chart views out as panels. Metric panels join a responsive grid
(4 across → 2 → 1); chart panels join an auto-fit grid; `wide` panels span the
row.

```ts
compositionChart({
  title: "Fleet",
  panels: [
    { kind: "metric", title: "CPU", view: metricChart({ data, value: "cpu" }) },
    { title: "Requests", view: barChart({ data }) },
    { view: lineChart({ data: timeSeries }), wide: true },
  ],
});
```

Any chart function returns a `TemplateResult`, so a composition accepts
charts this package ships — or views you built from the primitives.

### `histogramChart` — the distribution of one numeric column

Uniform or explicit bin edges; null and non-numeric cells are skipped (never
zero-filled); a single distinct value gets one centered bin.

```ts
histogramChart({
  data,
  column: "fare",   // or omitted: the column with role "metric"
  bins: 10,         // or explicit sorted edges: [0, 5, 10, 20]
});
```

`histogramModel(options)` exports the pure binning (`edges`, `bins`,
`total`) so you can drive bin interactions without re-deriving the bins.

### `heatmapChart` — a 2-D grid colored by value

```ts
heatmapChart({
  data,
  xColumn: "hour",
  yColumn: "day",
  valueColumn: "trips",
  yOrder: ["Tue", "Mon"],   // optional axis order; default: sorted
});
```

Cells are colored by `theme.ramp(t)` — an opacity ramp of the theme's ink
family, so it reads on any host light/dark theme and rides every theming
layer. A missing cell renders neutral (`theme.surface()`, no label): a gap,
never a zero. `heatmapModel(options)` exports the resolved grid
(`xs`, `ys`, `cells`, `min`, `max`).

### `mapChart` — choropleth and scatter from GeoJSON-shaped features

```ts
mapChart({
  geo: featureCollection,     // Polygon / MultiPolygon / Point features
  data,                       // optional table joined by feature properties
  keyColumn: "id",
  column: "value",
  // projected: true,         // if coordinates are already x/y, not lng/lat
});
```

- A built-in, zero-dependency **Web Mercator fit-to-bounds projection**
  (`mapProjection`) maps lng/lat to viewBox coordinates. No base layer, no
  bundled geography — the consumer owns the map data.
- `mapProjection(features).invert(p)` maps viewBox coordinates back to
  lng/lat, so a brush's pixels become geographic bounds a crossfilter
  dimension can key on.
- Features with no joined value stay neutral; the ramp never invents a zero.

### `graphChart` — manually positioned nodes and edges

Render a reactive node/edge graph without adding a layout algorithm. Node
positions and dimensions are caller-supplied; an edge can use an explicit SVG
`path` or reference `from`/`to` node ids for a straight boundary-to-boundary line. Automatically positioned labels are offset perpendicular to inferred edges; use `labelOffset`, `labelX`/`labelY`, or an explicit `path` for custom routing and placement.
Node and edge collections are static, while individual labels, lines, active
states, and pulse fields may be signals or computeds. `valueOffsetY` and
`lineHeight` customize secondary-line placement.

```ts
graphChart({
  viewBox: "0 0 560 330",
  title: "How Ordito turns a signal into a DOM update",
  nodes: [
    { id: "signal", x: 22, y: 92, kicker: "01 · STATE", label: "signal", lines: [signalValue], active: signalActive },
    { id: "computed", x: 209, y: 42, label: "computed", active: computedActive },
  ],
  edges: [
    { from: "signal", to: "computed", path: "M164 112 C184 112 187 80 209 80", label: "set", labelX: 177, labelY: 91, active: edgeActive },
  ],
  pulse: { x: pulseX, y: pulseY, opacity: pulseOpacity },
});
```

`graphChart` includes theme-aware default styling for node surfaces, borders,
text, edges, labels, pulse, and active states. `autoTheme()` works out of the
box; `tokenTheme()` customizes the palette. Styling is emitted as SVG presentation
attributes so host CSS can override it. `title`/`description`, `ariaLabelledBy`,
`class`/`style`, per-item classes, and `classes` hooks are available for custom
host styling. Graph layout and clustering algorithms are intentionally deferred;
this increment covers manual rendering only.

## Interaction

Charts render as plain SVG; interaction is composed from two small pieces.

### The crossfilter

`createCrossfilter(data, dimensions)` holds an immutable filter record in an
ordito signal. Charts read it reactively; setting a filter re-renders them.

```ts
const cf = createCrossfilter(data, [
  { id: "fare" },                                  // range dimension: the raw column
  { id: "hour", key: (v) => Math.floor(v / 3) },   // keyed dimension: hour buckets
  { id: "pos", key: (v, i) => [data.rows[i]![1], data.rows[i]![2]] }, // [a, b] pair for box filters
]);

cf.set("fare", rangeFilter(10, 25));   // numeric range
cf.toggle("hour", 3);                  // membership, toggleable; last member off -> filter clears
cf.set("pos", boxFilter([40.6, 40.8, -74, -73.9])); // box over [a, b] keys

const indices = cf.filteredIndices();          // rows passing ALL filters
const forChart = cf.filteredIndices("hour");   // …except this chart's own dimension
```

The exclude-self rule is the classic crossfilter behavior: a chart is drawn
unfiltered by its own filter (so its selection stays visible) and filtered by
everyone else's. Filters combine with AND.

### Brush and hover gestures

The gesture *math* is pure and exported (`clampSpan`, `selectRange`,
`hitBand`/`dragBand` for move/resize, `hitBox`/`dragBox`, `placeTooltip`),
and the DOM wiring lives in `attachBrush` / `attachHover` / `createTooltip`:

```ts
dispose = attachBrush(svg, {
  posFromEvent: (e) => clientXToBin(svg, e.clientX), // your viewBox mapping
  select: selectRange,                                // 1-D span, or boxFromPositions
  preview: (range) => previewSignal.set(range),       // live, every move
  onBrush: (range) => cf.set("fare", rangeFilter(...range)), // commit
  onClick: (pos) => { /* toggle a member filter */ },
  onClear: () => cf.clear("fare"),                    // double-click clears
});
```

Behavior: press-drag creates a selection (normalized in both directions),
pressing inside an existing band moves it, pressing near an edge resizes it
(clamped, never inverted), a press without movement is a click, and
double-click clears. Commits are frame-coalesced; the release commit is
synchronous. `attachHover` drives a `createTooltip()` (theme-aware, flipped
at viewport edges) plus highlight hooks — the same hooks `heatmapModel` /
`histogramModel` exist to feed.

The package never touches pixels: charts stay render-only, and geometry
mapping (`posFromEvent`, hit testing) is yours — which is exactly what makes
the gesture math testable and the package DOM-model-agnostic.

## Theming

Three layers, so any host keeps its exact look. No chart ever bakes in a page
ink or background: the package knows its own colors and the host's
`currentColor`, nothing else.

### 1. Theme-agnostic defaults (`autoTheme()` — the default)

Every ink is `currentColor` (mixed via `color-mix` for opacity) or
theme-neutral rgba; series accents are picked to read on either light or dark
hosts. Drop a chart into any page with no configuration — it adapts to the
host's theme.

### 2. Theme tokens (`tokenTheme(palette)`)

A locked palette expressed as `--ordito-chart-*` CSS custom properties with
working `currentColor` fallbacks. Chart colors are `var(--ordito-chart-*, …)`
references, so a host re-themes every chart by setting the variables on the
chart's root or any ancestor — through style/CSSOM, never a `<style>` tag, so
strict-CSP hosts accept it. `applyChartVars(el, theme)` applies the palette
for you (every chart also applies its own theme vars on mount).

```ts
const theme = tokenTheme({
  accents: ["#00BDA0", "#61A2FF"],
  ink: "#e6e6e6",
  surface: "#161616",
  border: "#2a2a2a",
  font: "Inter, system-ui, sans-serif",
});
lineChart({ data, theme });
```

Font inherits through `--ordito-chart-font` with an `inherit` fallback. Layout
dimensions and chart-specific radii remain explicit; use `class`/`style` for
those escape hatches.

Variables: `--ordito-chart-accent-{i}`, `--ordito-chart-ink`,
`--ordito-chart-grid`, `--ordito-chart-track`, `--ordito-chart-surface`,
`--ordito-chart-border`, `--ordito-chart-delta-up`,
`--ordito-chart-delta-down`, `--ordito-chart-delta-track-up`,
`--ordito-chart-delta-track-down`, `--ordito-chart-font`.

### 3. Escape hatches

Per-chart hooks for what tokens cannot express: `class`, `style` (both go
through CSSOM), and render slots — `colorOf`, `labelText`/`labelOf`,
`valueLabel`, `SeriesSpec.color`. Compose anything else from the primitives
(`svgRoot`, `svgPart`, scales, ticks, formatters) and drop it into a
composition panel.

## The SVG strategy (why reactive SVG works here)

ordito core has no SVG namespace handling: a nested `html` template parsed in
isolation lands in the xhtml namespace and draws nothing. This package solves
SVG inside itself, in two moves, both proven by tests:

1. **One template rooted at `<svg>`** — the HTML parser's foreign-content
   mode namespaces the subtree as SVG, and ordito's bindings work unchanged
   on those nodes (`svgRoot()`).
2. **Composed pieces are parsed in SVG context and extracted** — `svgPart()`
   parses a piece wrapped in an `<svg>` shell, then moves the element back
   out; bindings hold element references, so reactivity survives and disposal
   cascades.

> Follow-up noted for ordito core: the `html` runtime could adopt a
> foreign-content root natively (a `svg` tagged template or a parser-context
> hint), removing the wrap-and-extract step from consumers.

## Primitives

- `linearScale()`, `timeScale()` — domain→range scales with `invert()`.
- `niceMax()`, `niceTicks()`, `timeTicks()`, `timeLabel()` — axis ticks.
- `formatNumber()`, `formatPercent()`, `formatDate()`, `formatValue()` —
  formatters matching producer `format` objects.
- `mapProjection()`, `mapFeatures()` — zero-dependency Web Mercator
  fit-to-bounds projection with `invert()`, or pre-projected passthrough.
- `graphChart()` — reactive SVG rendering for manually positioned nodes and
  edges, with optional labels and pulse geometry.

## Roadmap (deliberately deferred)

Still intentionally not here (each builds on what shipped, none needs a
rework):

- More mark types on the xy surface (mixed line+area in one chart).
- Map base layers — deliberately absent: geography belongs to the consumer.
- Server-side rendering of chart views (`renderToString`); the reactive
  mounts need a DOM host.
- Graph layout and clustering algorithms — deferred to a separate graph
  algorithms package; `graphChart` currently accepts manual placement only.

## License

MIT