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

Variables: `--ordito-chart-accent-{i}`, `--ordito-chart-ink`,
`--ordito-chart-grid`, `--ordito-chart-track`, `--ordito-chart-surface`,
`--ordito-chart-border`, `--ordito-chart-delta-up`,
`--ordito-chart-delta-down`, `--ordito-chart-font`.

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

## Roadmap (deliberately deferred)

This is a first release of the render-only surface. Intentionally not here
yet:

- **The interactive layer** — brush, crossfilter, hover/tooltip. The options
  keep per-element hooks and scales are invertible precisely so this lands
  without rework.
- **Histogram / heatmap / geographic maps** — binning and matrix marks will
  build on the same primitives.
- More mark types on the xy surface (mixed line+area in one chart).

## License

MIT