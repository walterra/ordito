---
"@orditojs/charts": minor
---

feat(charts): first release of `@orditojs/charts` — reactive SVG charts from columnar data, zero third-party runtime dependencies, `@orditojs/core` as a peer dependency (one shared kernel instance; lands as 0.1.0 from a 0.0.0 starting version).

Solves reactive SVG inside the package (no core changes): an `<svg>`-rooted `html` template parses in the HTML parser's foreign-content mode, so its subtree renders in the SVG namespace with ordito's attribute/text bindings intact, and `svgPart()` composes repeated pieces by parsing them wrapped in an `<svg>` shell and extracting the element (bindings hold element references, so reactivity survives; disposal cascades). Both moves are proven by tests asserting `namespaceURI` and signal-driven attribute updates on live nodes.

Chart types (all render-only, all taking columnar `columns` + `rows` input): `barChart()` — horizontal bars with direct value labels; `metricChart()` — headline value with delta chip and trend sparkline; `lineChart()` / `areaChart()` — multi-series over a time or numeric axis, with nulls as gaps (never zeros) and per-unit lanes so mismatched formats never share a scale; `compositionChart()` — panel grids laying prepared chart views out (responsive metric grid + auto-fit chart grid, wide-row panels).

Primitives: linear and time scales (invertible), nice-number linear ticks and calendar-boundary time ticks, percent/number(compact)/date formatters matching producer format objects.

Theming in three layers so any host keeps its exact look: theme-agnostic defaults built from currentColor/opacity/rgba (adapts to any host light/dark theme), token themes as `--ordito-chart-*` CSS custom properties with currentColor fallbacks applied through CSSOM (CSP-safe, never a `<style>` tag), and per-chart escape hatches (`class`, `style`, `colorOf`, `labelText`, `valueLabel`). Every chart applies its theme's variables on mount; nothing bakes in a page ink or background.

Edge cases handled and tested across every type: empty data, missing dimension/metric/x columns, single points, all-null series, null gaps, and degenerate (zero-width) domains.

Deferred to a later release by design: the interactive layer (brush/crossfilter/hover) and histogram/heatmap/map charts — options keep per-element hooks and scales stay invertible so those land without rework.