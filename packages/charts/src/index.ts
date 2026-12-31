/**
 * @orditojs/charts — first-party, zero-dependency charting for ordito.
 *
 * Reactive SVG charts and manually positioned node/edge graphs. The SVG
 * strategy (and why it is needed at all) is documented in src/svg.ts;
 * theming layers in src/theme.ts.
 */

// SVG foundation
export { svgRoot, svgPart, isSvgElement } from "./svg.ts";

// Primitives
export { linearScale, timeScale, type Scale } from "./scales.ts";
export { niceMax, niceTicks, timeTicks, timeLabel, type Tick } from "./ticks.ts";
export { formatNumber, formatPercent, formatDate, formatValue } from "./format.ts";

// Theming
export {
	autoTheme,
	tokenTheme,
	applyChartVars,
	DEFAULT_ACCENTS,
	type ChartTheme,
	type TokenPalette,
} from "./theme.ts";

// Interactive layer
export {
	attachBrush,
	attachHover,
	createTooltip,
	placeTooltip,
	readSelection,
	clampSpan,
	selectRange,
	spanIds,
	hitBand,
	dragBand,
	hitBox,
	dragBox,
	boxFromPositions,
	DRAG_SLOP_PX,
	EDGE_GRAB_PX,
	type BrushGestureOptions,
	type HoverOptions,
	type Tooltip,
	type SelectionSource,
	type BandHit,
	type BoxHit,
	type Point2,
	type PointerLike,
} from "./interaction.ts";

// Crossfilter
export {
	createCrossfilter,
	describeSelection,
	rangeFilter,
	membersFilter,
	boxFilter,
	type Crossfilter,
	type DimensionSpec,
	type FilterValue,
	type FilterState,
} from "./crossfilter.ts";

// Charts
export { barChart, type BarChartOptions } from "./bar.ts";
export { metricChart, type MetricChartOptions } from "./metric.ts";
export {
	lineChart,
	areaChart,
	type XYChartOptions,
	type SeriesSpec,
} from "./xy.ts";
export {
	compositionChart,
	type CompositionOptions,
	type ChartPanel,
	type PanelKind,
} from "./composition.ts";
export {
	histogramChart,
	histogramModel,
	type HistogramChartOptions,
	type HistogramModelOptions,
	type HistogramBin,
} from "./histogram.ts";
export {
	heatmapChart,
	heatmapModel,
	type HeatmapChartOptions,
	type HeatmapModelOptions,
	type HeatmapCell,
} from "./heatmap.ts";
export {
	mapChart,
	mapProjection,
	mapFeatures,
	type MapChartOptions,
	type MapProjection,
	type MapPoint,
	type GeoFeature,
	type GeoData,
} from "./map.ts";

// Manual node/edge graph rendering
export {
	graphChart,
	type GraphNode,
	type GraphEdge,
	type GraphPulse,
	type GraphChartClasses,
	type GraphChartOptions,
} from "./graph.ts";

// Data model
export type { Cell, ChartData, Column, LooseFormat } from "./types.ts";
