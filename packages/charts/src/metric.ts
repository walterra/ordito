/**
 * Metric chart: a headline value with an optional up/down delta chip and a
 * trend sparkline. The HTML skeleton is an ordinary ordito template; the
 * sparkline is a small `<svg>`-rooted template (svgRoot) so it renders in the
 * SVG namespace with theme-aware stroke/fill.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { formatValue } from "./format.ts";
import { svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { Cell, ChartData, LooseFormat } from "./types.ts";

export interface MetricChartOptions {
	/** Columnar input; the headline value and the trend live in the first row. */
	data: ChartData;
	/** Column id of the headline value. */
	value: string;
	/** Column id whose first row is an array of numbers (the trend for the sparkline). */
	trend?: string;
	/** Column id of the previous value; its difference from the headline drives the delta chip. */
	secondary?: string;
	/** Display title; defaults to the value column's label. */
	title?: string;
	/** Value format; defaults to the value column's own format. */
	format?: LooseFormat;
	/** Theme (default: theme-agnostic {@link autoTheme}). */
	theme?: ChartTheme;
	/** Escape hatch: class on the root element. */
	class?: string;
	/** Escape hatch: extra style on the root element (goes through CSSOM, CSP-safe). */
	style?: string;
}

const numeric = (v: Cell | undefined): number | null => (typeof v === "number" ? v : null);

/** The trend column's first cell, reduced to its numeric members. */
function trendValues(cell: Cell | undefined): number[] {
	if (!Array.isArray(cell)) {
		const one = numeric(cell);
		return one === null ? [] : [one];
	}
	return cell.filter((x): x is number => typeof x === "number");
}

/**
 * Render a metric card. Returns an empty <div> when there is no headline
 * value, so callers can mount unconditionally.
 */
export function metricChart(options: MetricChartOptions): TemplateResult {
	const { data, theme = autoTheme() } = options;
	const valueCol = data.columns.find((c) => c.id === options.value);
	if (valueCol === undefined || data.rows.length === 0) return html`<div></div>`;
	const vi = data.columns.indexOf(valueCol);
	const first = data.rows[0] ?? [];
	const v = first[vi];

	const si = options.secondary === undefined ? -1 : data.columns.findIndex((c) => c.id === options.secondary);
	const prev = si >= 0 ? numeric(first[si]) : null;
	const cur = numeric(v);
	const delta = cur !== null && prev !== null ? cur - prev : null;

	const ti = options.trend === undefined ? -1 : data.columns.findIndex((c) => c.id === options.trend);
	const vs = ti >= 0 ? trendValues(first[ti]) : [];
	let spark: TemplateResult | null = null;
	if (vs.length > 1) {
		const min = Math.min(...vs);
		const max = Math.max(...vs);
		const span = max - min || 1;
		const pts = vs.map((x, i) => `${(i / (vs.length - 1)) * 100},${24 - ((x - min) / span) * 20}`).join(" ");
		const accent = theme.series(0);
		spark = svgRoot`<svg
			style=${`display:block;width:100%;height:26px;margin-top:8px;font-family:${CHART_FONT_FAMILY}`}
			viewBox="0 0 100 26"
			preserveAspectRatio="none"
			aria-hidden="true"
			ref=${(el: Element | null) => {
				if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
			}}
		>
			<polygon points=${`0,26 ${pts} 100,26`} fill=${accent} opacity="0.14"></polygon>
			<polyline points=${pts} fill="none" stroke=${accent} stroke-width="1.5" vector-effect="non-scaling-stroke"></polyline>
		</svg>`;
	}

	const format = options.format ?? valueCol.format;
	const chip =
		delta !== null
			? html`<span
					style=${`font-size:10.5px;padding:1px 6px;border-radius:999px;white-space:nowrap;flex:none;color:${theme.delta(delta >= 0 ? "up" : "down")};background:${theme.deltaTrack(delta >= 0 ? "up" : "down")}`}
				>
					${delta >= 0 ? "▲" : "▼"} ${formatValue(Math.abs(delta), format)}
				</span>`
			: null;

	const LABEL_STYLE =
		"font-size:11.5px;opacity:0.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:16px";
	const VALUE_ROW_STYLE = "display:flex;align-items:baseline;gap:8px;margin-top:3px;min-width:0";
	const VALUE_STYLE =
		"font-size:22px;font-weight:600;letter-spacing:-0.01em;white-space:nowrap;font-variant-numeric:tabular-nums";

	// The root style is one whole-attribute interpolation (core forbids partial
	// attribute interpolations): base declarations plus the caller's escape-hatch
	// style, written through CSSOM so strict-CSP hosts accept it.
	const rootStyle = `font-family:${CHART_FONT_FAMILY};min-width:0${options.style === undefined ? "" : `;${options.style}`}`;

	return html`<div
		style=${rootStyle}
		class=${options.class}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>
		<div style=${LABEL_STYLE}>${options.title ?? valueCol.label}</div>
		<div style=${VALUE_ROW_STYLE}>
			<span style=${VALUE_STYLE}>${formatValue(v ?? null, format)}</span>
			${chip ?? ""}
		</div>
		${spark ?? ""}
	</div>`;
}