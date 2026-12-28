/**
 * @orditojs/charts — first-party, zero-dependency charting for ordito.
 *
 * Reactive SVG charts from columnar data. The SVG strategy (and why it is
 * needed at all) is documented in src/svg.ts; theming layers in src/theme.ts.
 */
export { svgRoot, svgPart, isSvgElement } from "./svg.ts";
export { linearScale, timeScale, type Scale } from "./scales.ts";
export { niceMax, niceTicks, timeTicks, timeLabel, type Tick } from "./ticks.ts";
export { formatNumber, formatPercent, formatDate, formatValue } from "./format.ts";
export {
	autoTheme,
	tokenTheme,
	applyChartVars,
	DEFAULT_ACCENTS,
	type ChartTheme,
	type TokenPalette,
} from "./theme.ts";
export { barChart, type BarChartOptions } from "./bar.ts";
export type { Cell, ChartData, Column, LooseFormat } from "./types.ts";