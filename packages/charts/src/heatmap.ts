/**
 * Heatmap — a 2-D grid of cells colored by a numeric value. The grid model
 * is pure and exported ({@link heatmapModel}) so hover/brush interactions
 * resolve cells without touching rendering. Missing cells render neutral
 * (surface, no label) — a gap, never a zero.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { formatValue } from "./format.ts";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { Cell, ChartData, LooseFormat } from "./types.ts";

/** One resolved cell of the grid. */
export interface HeatmapCell {
	x: string;
	y: string;
	/** The normalized value (null when the cell is missing). */
	value: number | null;
}

export interface HeatmapModelOptions {
	data: ChartData;
	xColumn: string;
	yColumn: string;
	valueColumn: string;
	/** Axis order for x; defaults to sorted-by-domain (numbers numeric, strings lexicographic). */
	xOrder?: readonly string[];
	/** Axis order for y; same default rule. */
	yOrder?: readonly string[];
}

const orderOf = (keys: string[], given: readonly string[] | undefined): string[] => {
	if (given !== undefined) return [...given];
	const numeric = keys.every((k) => /^-?\d+(\.\d+)?$/.test(k));
	return [...keys].sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b)));
};

/**
 * Resolve the grid: unique axes (in the given or sorted order), the value of
 * each (x, y) cell (last write wins on duplicates), and the value range for
 * the color ramp. Returns null when a column is missing or no cell has a
 * numeric value.
 */
export function heatmapModel(options: HeatmapModelOptions): {
	xs: readonly string[];
	ys: readonly string[];
	cells: readonly HeatmapCell[];
	min: number;
	max: number;
} | null {
	const { data } = options;
	const xi = data.columns.findIndex((c) => c.id === options.xColumn);
	const yi = data.columns.findIndex((c) => c.id === options.yColumn);
	const vi = data.columns.findIndex((c) => c.id === options.valueColumn);
	if (xi < 0 || yi < 0 || vi < 0 || data.rows.length === 0) return null;

	const xSet = new Set<string>();
	const ySet = new Set<string>();
	const grid = new Map<string, number>();
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const row of data.rows) {
		const xv = row[xi];
		const yv = row[yi];
		if (xv === null || xv === undefined || yv === null || yv === undefined) continue;
		const x = String(xv);
		const y = String(yv);
		xSet.add(x);
		ySet.add(y);
		const v = row[vi];
		if (typeof v === "number" && Number.isFinite(v)) {
			grid.set(`${x}\u0000${y}`, v);
			if (v < min) min = v;
			if (v > max) max = v;
		}
	}
	if (grid.size === 0) return null;

	const xs = orderOf([...xSet], options.xOrder);
	const ys = orderOf([...ySet], options.yOrder);
	const cells: HeatmapCell[] = [];
	for (const y of ys) {
		for (const x of xs) {
			cells.push({ x, y, value: grid.get(`${x}\u0000${y}`) ?? null });
		}
	}
	return { xs, ys, cells, min, max };
}

export interface HeatmapChartOptions extends HeatmapModelOptions {
	/** Value format for the in-cell labels; defaults to the value column's format. */
	format?: LooseFormat;
	/** Theme (default: {@link autoTheme}). */
	theme?: ChartTheme;
	/** viewBox width; height derives from the row count. Default 600. */
	width?: number;
	/** Cell height. Default 24. */
	cellHeight?: number;
	/** Width reserved for row (y) labels. Default 80. */
	labelWidth?: number;
	/** Max labels along the x axis (thin when the axis is dense). Default 12. */
	maxAxisLabels?: number;
	/** Layer-3 hook: ramp position override per cell (its own color logic). */
	toneOf?: (cell: HeatmapCell) => string | undefined;
	/** Layer-3 hook: class on the root <svg>. */
	class?: string;
	/** Layer-3 hook: extra style on the root <svg> (CSP-safe, via CSSOM). */
	style?: string;
}

/**
 * Render a heatmap. Returns an empty <div> when there is nothing to grid.
 */
export function heatmapChart(options: HeatmapChartOptions): TemplateResult {
	const theme = options.theme ?? autoTheme();
	const model = heatmapModel(options);
	if (model === null) return html`<div></div>`;
	const { xs, ys, cells, min, max } = model;

	const W = options.width ?? 600;
	const cellH = options.cellHeight ?? 24;
	const labelW = options.labelWidth ?? 80;
	const padR = 6;
	const padT = 6;
	const padB = 20;
	const H = padT + ys.length * cellH + padB;
	const cellW = Math.max(1, (W - labelW - padR) / xs.length);
	const span = max - min || 1;
	const tone = (value: number): number => (value - min) / span;

	const data = options.data;
	const valueCol = data.columns.find((c) => c.id === options.valueColumn);
	const format = options.format ?? valueCol?.format;

	const rects: TemplateResult[] = [];
	const labels: TemplateResult[] = [];
	let ri = 0;
	for (const y of ys) {
		const yPx = padT + ri * cellH;
		// Row label.
		labels.push(
			svgPart`<text
				x=${labelW - 6}
				y=${yPx + cellH / 2 + 3.5}
				font-size="10.5"
				fill=${theme.ink(0.65)}
				text-anchor="end"
			>${y}</text>`,
		);
		for (let j = 0; j < xs.length; j += 1) {
			const cell = cells[ri * xs.length + j]!;
			const xPx = labelW + j * cellW;
			if (cell.value === null) {
				// Missing: neutral surface, no label — a gap, never a zero.
				rects.push(
					svgPart`<rect x=${xPx + 0.5} y=${yPx + 0.5} width=${Math.max(cellW - 1, 0.5)} height=${cellH - 1} rx="2" fill=${theme.surface()}></rect>`,
				);
			} else {
				const t = tone(cell.value);
				const fill = options.toneOf?.(cell) ?? theme.ramp(t);
				const text = formatValue(cell.value, format);
				const hot = t > 0.55;
				rects.push(
					svgPart`<rect x=${xPx + 0.5} y=${yPx + 0.5} width=${Math.max(cellW - 1, 0.5)} height=${cellH - 1} rx="2" fill=${fill}></rect>`,
				);
				if (cellW > 22) {
					labels.push(
						svgPart`<text
							x=${xPx + cellW / 2}
							y=${yPx + cellH / 2 + 3.5}
							font-size="10"
							font-weight="600"
							fill=${hot ? theme.onMark() : theme.ink(0.8)}
							text-anchor="middle"
						>${text}</text>`,
					);
				}
			}
		}
		ri += 1;
	}

	// Column labels: thinned when dense, always include both ends when they fit.
	const maxLabels = Math.max(2, options.maxAxisLabels ?? 12);
	const stride = Math.max(1, Math.ceil(xs.length / maxLabels));
	const yBase = padT + ys.length * cellH + 14;
	const colLabels: TemplateResult[] = [];
	for (let j = 0; j < xs.length; j += stride) {
		const isLast = j === xs.length - 1;
		if (!isLast && xs.length - j < stride) continue;
		colLabels.push(
			svgPart`<text
				x=${labelW + j * cellW + cellW / 2}
				y=${yBase}
				font-size="10"
				fill=${theme.ink(0.65)}
				text-anchor="middle"
			>${xs[j]}</text>`,
		);
	}

	return svgRoot`<svg
		viewBox=${`0 0 ${W} ${H}`}
		style=${`display:block;width:100%;height:auto;font-family:${CHART_FONT_FAMILY};${options.style ?? ""}`}
		class=${options.class}
		role="img"
		aria-label=${`${valueCol?.label ?? "value"} by ${options.yColumn} and ${options.xColumn}`}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${rects}${labels}${colLabels}</svg>`;
}