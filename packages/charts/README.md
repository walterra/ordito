# @orditojs/charts

First-party charting for ordito: reactive SVG charts from columnar data.
Zero third-party runtime dependencies (`@orditojs/core` is a peer dependency,
so one kernel instance is shared with the host app).

This is the foundational increment: the reactive-SVG strategy, the core
primitives (scales, ticks, formatters), theming, and one chart type rendered
end-to-end. An interactive layer (brush/crossfilter/hover) and more chart
types are deliberately deferred.

## The SVG strategy

ordito core has no SVG namespace handling: a nested `html` template fragment is
parsed in HTML mode, so a template rooted at a bare `<rect>` lands in the xhtml
namespace and renders nothing. This package solves SVG inside itself, in two
moves:

1. **One template rooted at `<svg>`.** The HTML parser's foreign-content mode
   namespaces the `<svg>` element and everything inside it as SVG, and ordito's
   attribute/text bindings work unchanged on those nodes. A chart is a single
   `<svg>`-rooted template with its static structure inline (`svgRoot()`).
2. **Composed pieces are parsed in SVG context and extracted** (`svgPart()`):
   the piece is parsed wrapped in an `<svg>` shell, then the intended element
   is moved back out. ordito's bindings hold element references, so
   reactivity survives the move and disposal still cascades with the owning
   template.

Both moves are proven by `test/svg-strategy.test.ts` (namespace assertions plus
signal-driven attribute updates on live SVG nodes).

> Follow-up for ordito core (not part of this package): the `html` runtime
> could adopt a foreign-content root natively (e.g. a `svg` tagged template or
> a parser-context hint), removing the wrap-and-extract step from consumers.

## Usage

```ts
import { effectScope, mount } from "@orditojs/core";
import { barChart } from "@orditojs/charts";

const view = barChart({
  data: {
    columns: [
      { id: "host", label: "Host", role: "dimension" },
      { id: "requests", label: "Requests", role: "metric", format: { kind: "number", notation: "compact" } },
    ],
    rows: [["edge-1", 12400], ["edge-2", 8900]],
  },
});

const scope = effectScope();
let dispose = () => {};
scope.run(() => {
  dispose = mount(view, hostElement);
});
```

Charts render immediately and are disposed through the template disposer, the
way any ordito view is.

## Data model

Columnar: `columns: { id, label, type?, role?, format? }[]` + `rows: Cell[][]`.
Dimension and metric columns are picked by id (`dimension`/`metric` options) or
by the producer's `role` hints. A `null` cell is a gap, never a zero.

## Theming

Three layers, so any host keeps its exact look:

1. **Theme-agnostic defaults** (`autoTheme()`, the default): every ink is
   `currentColor` (mixed via `color-mix` for opacity) or theme-neutral rgba;
   series accents are picked to read on either light or dark hosts. Drop a
   chart into any page with no configuration.
2. **Theme tokens** (`tokenTheme(palette)`): a locked palette expressed as
   `--ordito-chart-*` CSS custom properties with working `currentColor`
   fallbacks. Chart colors are `var(--ordito-chart-*, …)` references; a host
   re-themes every chart by setting the variables — via style/CSSOM
   (`applyChartVars`), never a `<style>` tag, so strict-CSP hosts accept it.
3. **Escape hatches**: per-chart `class`/`style` hooks and render slots
   (`colorOf`, `labelText`, `valueLabel`) for what tokens cannot express.

Nothing in the package bakes in a page ink or background.

## API

- `svgRoot()`, `svgPart()`, `isSvgElement()` — the reactive-SVG foundation.
- `linearScale()`, `timeScale()` — domain→range scales with `invert()`.
- `niceMax()`, `niceTicks()`, `timeTicks()`, `timeLabel()` — axis ticks.
- `formatNumber()`, `formatPercent()`, `formatDate()`, `formatValue()` —
  formatters matching producer `format` objects.
- `autoTheme()`, `tokenTheme()`, `applyChartVars()` — theming.
- `barChart()` — the horizontal bar chart.

## License

MIT