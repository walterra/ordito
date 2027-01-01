# @orditojs/charts

## 0.3.0

### Minor Changes

- [#184](https://github.com/walterra/ordito/pull/184) [`26596ff`](https://github.com/walterra/ordito/commit/26596ffc6f68eb1b8143a5c0d4c069b4c67d91a0) - Add host-theme integration for portals, React views, and charts, with documentation for Pi Roam and EUI/Kibana consumers.

## 0.2.0

### Minor Changes

- [#170](https://github.com/walterra/ordito/pull/170) [`dc84cb3`](https://github.com/walterra/ordito/commit/dc84cb3789f5fbfbcb6a01007a3071f95b4e6b03) - feat(charts): add manually positioned node/edge graph rendering

  Add `graphChart` for reactive SVG graphs with caller-supplied node positions, explicit or boundary-routed inferred edges, offset labels, pulse geometry, accessibility text, theme-aware default styling, and class/theme hooks. Also fix `svgPart` wrapper interpolation arity so composed SVG fragments do not emit `undefined` text. Graph layout and clustering algorithms remain deferred.

## 0.1.0

### Minor Changes

- [#129](https://github.com/walterra/ordito/pull/129) [`bfbbded`](https://github.com/walterra/ordito/commit/bfbbded739034c86f7f3a5bde99666269d88e8de) - feat(charts): first release of `@orditojs/charts` — reactive SVG charts, interaction, and linked filtering from columnar data, zero third-party runtime dependencies, `@orditojs/core` as a peer dependency (one shared kernel instance; lands as 0.1.0 from a 0.0.0 starting version).

  Solves reactive SVG inside the package (no core changes): an `<svg>`-rooted `html` template parses in the HTML parser's foreign-content mode, so its subtree renders in the SVG namespace with ordito's attribute/text bindings intact, and `svgPart()` composes repeated pieces by parsing them wrapped in an `<svg>` shell and extracting the element (bindings hold element references, so reactivity survives; disposal cascades). Both moves are proven by tests asserting `namespaceURI` and signal-driven attribute updates on live nodes.

  Chart types (all taking columnar `columns` + `rows` input): `barChart()` — horizontal bars with direct value labels; `metricChart()` — headline value with delta chip and trend sparkline; `lineChart()` / `areaChart()` — multi-series over a time or numeric axis, with nulls as gaps (never zeros) and per-unit lanes so mismatched formats never share a scale; `compositionChart()` — panel grids laying prepared chart views out; `histogramChart()` — distributions with uniform or explicit bin edges (pure `histogramModel` exported for interactions); `heatmapChart()` — 2-D value grids on a theme-driven opacity ramp, missing cells neutral (pure `heatmapModel` exported); `mapChart()` — choropleth and point scatter from GeoJSON-shaped features with a built-in zero-dependency Web Mercator fit-to-bounds projection (`mapProjection`, with `invert()` for geographic brushing; no bundled geography or base layer).

  Interaction: a crossfilter (`createCrossfilter`) holds an immutable filter record in a signal — range, membership, and box filters combined with AND, exclude-self reads so a chart stays unfiltered by its own filter, membership toggling — and charts re-render reactively as filters land. Gesture semantics ship as pure math (`clampSpan`, `selectRange`, `hitBand`/`dragBand`, `hitBox`/`dragBox`, `placeTooltip`) plus DOM wiring (`attachBrush`: drag-to-select, grab-to-move/resize, click, double-click clear, frame-coalesced preview/commit; `attachHover` with a theme-aware tooltip). Geometry mapping stays the consumer's through injected seams, which keeps the package DOM-model-agnostic and the gesture math directly testable.

  Primitives: linear and time scales (invertible), nice-number linear ticks and calendar-boundary time ticks, percent/number(compact)/date formatters matching producer format objects, Mercator projection with invert.

  Theming in three layers so any host keeps its exact look: theme-agnostic defaults built from currentColor/opacity/rgba (adapts to any host light/dark theme), token themes as `--ordito-chart-*` CSS custom properties with currentColor fallbacks applied through CSSOM (CSP-safe, never a `<style>` tag), and per-chart escape hatches (`class`, `style`, `colorOf`, `labelText`, `valueLabel`, `toneOf`). Heatmap cells and choropleth fills ride the same layers through `theme.ramp(t)`. Every chart applies its theme's variables on mount; nothing bakes in a page ink or background.

  Edge cases handled and tested across every type: empty data, missing dimension/metric/column inputs, single points, all-null series, null gaps, degenerate (zero-width) domains, single-value distributions, unjoined map features, and pointer gestures driven through injected geometry (jsdom has no layout).
