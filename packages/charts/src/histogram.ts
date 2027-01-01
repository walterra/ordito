/**
 * Histogram — the distribution of one numeric column, binned. The binning
 * math lives in {@link histogramModel} (pure, exported, tested) so consumers
 * can drive their own bin interactions (brush over bins -> crossfilter range)
 * without re-deriving the bins. Render-only here; the interactive layer wires
 * to the model, the same way bar/xy charts do.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { formatValue } from "./format.ts";
import { niceMax, niceTicks } from "./ticks.ts";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { Cell, ChartData, LooseFormat } from "./types.ts";

/** A histogram bin: [from, to) — the last bin closes inclusively. */
export interface HistogramBin {
	from: number;
	to: number;
	count: number;
}

export interface HistogramModelOptions {
	data: ChartData;
	/** Column id to bin; defaults to the column with role "metric". */
	column?: string;
	/** Bin count (default 10) or explicit sorted edges (length >= 2). */
	bins?: number | readonly number[];
}

/**
 * Bin the column's numeric values. Non-numeric and null cells are skipped
 * (a gap, never a zero). Degenerate inputs yield `null` so callers can
 * render an empty state instead of a fake chart.
 */
export function histogramModel(options: HistogramModelOptions): {
	edges: readonly number[];
	bins: readonly HistogramBin[];
	total: number;
} | null {
	const { data } = options;
	const col =
		options.column === undefined
			? data.columns.find((c) => c.role === "metric")
			: data.columns.find((c) => c.id === options.column);
	if (col === undefined) return null;
	const ci = data.columns.indexOf(col);
	const values: number[] = [];
	for (const row of data.rows) {
		const v = row[ci];
		if (typeof v === "number" && Number.isFinite(v)) values.push(v);
	}
	if (values.length === 0) return null;

	let min = Math.min(...values);
	let max = Math.max(...values);
	let edges: number[];
	const explicit = options.bins !== undefined && Array.isArray(options.bins) ? (options.bins as readonly number[]) : null;
	if (explicit !== null) {
		edges = [...explicit].sort((a, b) => a - b);
		if (edges.length < 2) return null;
	} else {
		const n = Math.max(1, Math.floor(typeof options.bins === "number" ? options.bins : 10));
		if (min === max) {
			// A single distinct value: one bin centered on it.
			edges = [min - 0.5, max + 0.5];
		} else {
			const w = (max - min) / n;
			edges = Array.from({ length: n + 1 }, (_, i) => min + i * w);
			edges[n] = max; // no float drift on the closing edge
		}
	}

	const bins: HistogramBin[] = [];
	for (let i = 0; i < edges.length - 1; i += 1) {
		bins.push({ from: edges[i]!, to: edges[i + 1]!, count: 0 });
	}
	for (const v of values) {
		if (v < edges[0]! || v > edges[edges.length - 1]!) continue;
		// Bin of v, clamped so the closing edge lands in the last bin.
		let bi = bins.findIndex((b) => v >= b.from && (v < b.to || (v === b.to && b.to === edges[edges.length - 1])));
		if (bi < 0) bi = bins.length - 1;
		bins[bi]!.count += 1;
	}
	return { edges, bins, total: values.length };
}

export interface HistogramChartOptions extends HistogramModelOptions {
	/** Value format for the axis and bin labels; defaults to the column's format. */
	format?: LooseFormat;
	/** Theme (default: {@link autoTheme}). */
	theme?: ChartTheme;
	/** viewBox width. Default 600. */
	width?: number;
	/** Chart height (bars + labels). Default 180. */
	height?: number;
	/** Max labels along the value axis (thin when bins are dense). Default 6. */
	maxAxisLabels?: number;
	/** Layer-3 hook: bar fill per bin. */
	colorOf?: (bin: HistogramBin, index: number) => string | undefined;
	/** Layer-3 hook: class on the root <svg>. */
	class?: string;
	/** Layer-3 hook: extra style on the root <svg> (CSP-safe, via CSSOM). */
	style?: string;
}

/**
 * Render a histogram. Returns an empty <div> when there is nothing to bin,
 * so callers can mount unconditionally.
 */
export function histogramChart(options: HistogramChartOptions): TemplateResult {
	const theme = options.theme ?? autoTheme();
	const model = histogramModel(options);
	if (model === null) return html`<div></div>`;
	const { edges, bins } = model;

	const W = options.width ?? 600;
	const H = options.height ?? 180;
	const padL = 34; // count labels
	const padR = 6;
	const padT = 8;
	const padB = 20; // value labels
	const plotW = Math.max(1, W - padL - padR);
	const plotH = Math.max(1, H - padT - padB);

	const maxCount = Math.max(niceMax(Math.max(...bins.map((b) => b.count)) * 1.02), 1);
	const py = (count: number): number => padT + plotH - (count / maxCount) * plotH;
	const px = (v: number): number =>
		padL + ((v - edges[0]!) / (edges[edges.length - 1]! - edges[0]! || 1)) * plotW;

	const data = options.data;
	const col =
		options.column === undefined
			? data.columns.find((c) => c.role === "metric")
			: data.columns.find((c) => c.id === options.column);
	const format = options.format ?? col?.format;

	const countTicks = niceTicks(0, maxCount, 4).filter((t) => t <= maxCount);
	const gridLines = countTicks.map((t) => {
		const y = py(t);
		return svgPart`<line x1=${padL} x2=${W - padR} y1=${y} y2=${y} stroke=${theme.grid()} stroke-width="1"></line>`;
	});
	const countLabels = countTicks.map((t) =>
		svgPart`<text x=${padL - 6} y=${py(t) + 3.5} font-size="10" fill=${theme.ink(0.65)} text-anchor="end">${formatValue(t, { kind: "number", maximumFractionDigits: 0 })}</text>`,
	);

	const binW = plotW / bins.length;
	const bars = bins.map((bin, i) => {
		const h = (bin.count / maxCount) * plotH;
		const fill = options.colorOf?.(bin, i) ?? theme.series(0);
		return svgPart`<rect
			x=${padL + i * binW + 0.5}
			y=${padT + plotH - h}
			width=${Math.max(binW - 1, 0.5)}
			height=${Math.max(h, bin.count > 0 ? 1.5 : 0)}
			rx="1.5"
			fill=${fill}
		></rect>`;
	});

	// Value-axis labels: thin to at most maxAxisLabels, always include the ends.
	const maxLabels = Math.max(2, options.maxAxisLabels ?? 6);
	const stride = Math.max(1, Math.ceil((bins.length + 1) / maxLabels));
	const valueLabels: TemplateResult[] = [];
	for (let i = 0; i <= bins.length; i += stride) {
		const isLast = i === bins.length;
		if (!isLast && bins.length - i < stride) continue; // keep the true last edge
		valueLabels.push(
			svgPart`<text
				x=${px(edges[i]!)}
				y=${H - 6}
				font-size="10"
				fill=${theme.ink(0.65)}
				text-anchor=${i === 0 ? "start" : isLast ? "end" : "middle"}
			>${formatValue(edges[i]!, format)}</text>`,
		);
	}

	return svgRoot`<svg
		viewBox=${`0 0 ${W} ${H}`}
		style=${`display:block;width:100%;height:auto;font-family:${CHART_FONT_FAMILY};${options.style ?? ""}`}
		class=${options.class}
		role="img"
		aria-label=${`${col?.label ?? "value"} distribution`}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${gridLines}${bars}${countLabels}${valueLabels}</svg>`;
}