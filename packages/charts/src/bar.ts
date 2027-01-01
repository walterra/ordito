/**
 * Horizontal bar chart — the first end-to-end chart type. It exercises the
 * whole pipeline: columnar input -> nice domain -> scales -> theme-aware SVG
 * marks -> ordito mount. Render-only in this increment; the options keep
 * per-element hooks (class/style/colorOf/labelText) so an interactive layer
 * (brush, hover, crossfilter) can be added later without rework.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { formatValue } from "./format.ts";
import { niceMax, niceTicks } from "./ticks.ts";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { Cell, ChartData, LooseFormat } from "./types.ts";

export interface BarChartOptions {
	/** Columnar input: a dimension column (categories) and a metric column (values). */
	data: ChartData;
	/** Dimension column id; defaults to the column with role "dimension". */
	dimension?: string;
	/** Metric column id; defaults to the column with role "metric". */
	metric?: string;
	/** Value format; defaults to the metric column's own format. */
	format?: LooseFormat;
	/** Theme (default: theme-agnostic {@link autoTheme}). */
	theme?: ChartTheme;
	/** viewBox width; the chart scales to its container via width:100%. Default 600. */
	width?: number;
	/** Height per row. Default 26. */
	rowHeight?: number;
	/** Bar thickness. Default 14. */
	barHeight?: number;
	/** Width reserved for dimension labels. Default 120. */
	labelWidth?: number;
	/** Layer-3 hook: fill per category (overrides the theme's series color). */
	colorOf?: (key: string, index: number) => string | undefined;
	/** Layer-3 hook: label text per category. */
	labelText?: (value: Cell, key: string) => string;
	/** Layer-3 hook: value label text per row (default: the formatted metric). */
	valueLabel?: (value: number, key: string) => string;
	/** Layer-3 hook: class on the root <svg>. */
	class?: string;
	/** Layer-3 hook: extra style on the root <svg> (goes through CSSOM, CSP-safe). */
	style?: string;
}

/** Find a column by id, else by role. */
function pickColumn(data: ChartData, id: string | undefined, role: string) {
	if (id !== undefined) return data.columns.find((c) => c.id === id);
	return data.columns.find((c) => c.role === role);
}

const numeric = (v: Cell | undefined): number => (typeof v === "number" ? v : 0);

/**
 * Render a horizontal bar chart. Returns an empty <div> when there is no
 * usable data, so callers can mount unconditionally.
 */
export function barChart(options: BarChartOptions): TemplateResult {
	const { data } = options;
	const theme = options.theme ?? autoTheme();
	const dim = pickColumn(data, options.dimension, "dimension");
	const met = pickColumn(data, options.metric, "metric");
	if (dim === undefined || met === undefined || data.rows.length === 0) return html`<div></div>`;

	const dimIndex = data.columns.indexOf(dim);
	const metIndex = data.columns.indexOf(met);
	const W = options.width ?? 600;
	const rowH = options.rowHeight ?? 26;
	const barH = options.barHeight ?? 14;
	const labelW = options.labelWidth ?? 120;
	const H = Math.max(1, data.rows.length) * rowH;

	const values = data.rows.map((r) => numeric(r[metIndex]));
	const yMax = Math.max(niceMax(Math.max(...values, 0) * 1.02), 1);

	const padL = labelW + 8;
	const padR = 8;
	// Never negative: a degenerate width still renders (empty lanes, no crash).
	const laneW = Math.max(0, W - padL - padR);
	const px = (v: number): number => (v / yMax) * laneW;
	const barY = (row: number): number => row * rowH + (rowH - barH) / 2;

	const format = options.format ?? met.format;
	const gridTicks = niceTicks(0, yMax, 4);

	const rows: TemplateResult[] = data.rows.map((r, i) => {
		const v = values[i]!;
		const key = String(r[dimIndex] ?? "");
		const w = Math.max(px(v), v > 0 ? 2 : 0);
		const fill = options.colorOf?.(key, i) ?? theme.series(i);
		const frac = laneW > 0 ? w / laneW : 0;
		const inside = frac > 0.82;
		const label = options.labelText?.(r[dimIndex] ?? null, key) ?? key;
		const valueText = options.valueLabel?.(v, key) ?? formatValue(r[metIndex] ?? v, format);
		return svgPart`<g>
			<text
				x=${labelW - 6}
				y=${i * rowH + rowH / 2 + 3.5}
				font-size="11"
				fill=${theme.ink(0.65)}
				text-anchor="end"
			>${label}</text>
			<rect x=${padL} y=${barY(i)} width=${laneW} height=${barH} rx="3" fill=${theme.track()}></rect>
			<rect x=${padL} y=${barY(i)} width=${w} height=${barH} rx="3" fill=${fill}></rect>
			<text
				x=${inside ? padL + w - 6 : padL + w + 6}
				y=${barY(i) + barH / 2 + 3.5}
				font-size="10.5"
				font-weight="600"
				fill=${inside ? theme.onMark() : theme.ink(0.8)}
				text-anchor=${inside ? "end" : "start"}
			>${valueText}</text>
		</g>`;
	});

	const gridLines: TemplateResult[] = gridTicks.map((t) => {
		const x = padL + px(t);
		return svgPart`<line x1=${x} x2=${x} y1="0" y2=${H} stroke=${theme.grid()} stroke-width="1"></line>`;
	});

	return svgRoot`<svg
		viewBox=${`0 0 ${W} ${H}`}
		style=${`display:block;width:100%;height:auto;font-family:${CHART_FONT_FAMILY};${options.style ?? ""}`}
		class=${options.class}
		role="img"
		aria-label=${`${met.label} by ${dim.label}`}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${gridLines}${rows}</svg>`;
}