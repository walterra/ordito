/**
 * Line / area charts over a time or numeric axis — the xy surface. One
 * chart, two marks: {@link lineChart} and {@link areaChart} share the engine
 * here; `mark` is a function-level choice today, but options already carry
 * per-series hooks so mixed-mark charts can land later without rework.
 *
 * Behavior contract (matching the render-only consumer):
 * - nulls are GAPS, not zeros: a row without a sample breaks the line rather
 *   than claiming the value was 0.
 * - series whose units don't match (format kinds, e.g. percent vs number)
 *   get lanes of their own, stacked on one x axis: a percent and a degree
 *   reading never share a scale.
 * - axis ticks come from ticks.ts; only the last lane prints x labels.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { formatValue } from "./format.ts";
import { niceMax, niceTicks, timeTicks } from "./ticks.ts";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { Cell, ChartData, Column, LooseFormat } from "./types.ts";

/** One series on the chart. */
export interface SeriesSpec {
	/** Column id of the series values. */
	column: string;
	/** Layer-3 hook: fill/stroke for this series (overrides theme and colorOf). */
	color?: string;
}

export interface XYChartOptions {
	/** Columnar input: an x column plus one or more series columns. */
	data: ChartData;
	/** X column id; defaults to the column with role "x", else the first column. */
	x?: string;
	/** Series columns; defaults to every column other than x whose values are numeric. */
	series?: readonly SeriesSpec[];
	/** Format overriding every series column's own format. */
	format?: LooseFormat;
	/** Theme (default: theme-agnostic {@link autoTheme}). */
	theme?: ChartTheme;
	/** viewBox width; the chart scales to its container via width:100%. Default 600. */
	width?: number;
	/** Height of the last lane (the one carrying x labels). Default 150. */
	height?: number;
	/** Height of every earlier lane. Default 110. */
	laneHeight?: number;
	/** Target tick counts for the axes. */
	yTicks?: number;
	xTicks?: number;
	/** Draw the per-lane legend (color swatch + column label). Default true. */
	legend?: boolean;
	/** Layer-3 hook: stroke/fill per column (overrides the theme's series color). */
	colorOf?: (columnId: string, index: number) => string | undefined;
	/** Layer-3 hook: legend label per column. */
	labelOf?: (columnId: string) => string;
	/** Escape hatch: class on the root element. */
	class?: string;
	/** Escape hatch: extra style on the root element (goes through CSSOM, CSP-safe). */
	style?: string;
}

type Mark = "line" | "area";

const PAD = { l: 34, r: 6, t: 8, b: 18 } as const;

const numeric = (v: Cell | undefined): number | null => (typeof v === "number" ? v : null);

/** X values as epoch-ms-or-number: date strings parse, numbers pass through. */
function xValues(rows: Cell[][], xi: number): number[] {
	return rows.map((r) => {
		const c = r[xi];
		if (typeof c === "number") return c;
		if (typeof c === "string") {
			const t = Date.parse(c);
			if (!Number.isNaN(t)) return t;
		}
		return Number.NaN;
	});
}

const isTimeAxis = (xs: readonly number[]): boolean => xs.length > 0 && Number.isInteger(xs[0]) && Math.abs(xs[0]!) > 1e11;

type Segment = { x: number; y: number }[];

/** Split a series into contiguous non-null segments: nulls are gaps, never zeros. */
function segmentsOf(values: readonly (number | null)[], xs: readonly number[], px: (v: number) => number, py: (v: number) => number): Segment[] {
	const segments: Segment[] = [];
	let seg: Segment = [];
	values.forEach((v, i) => {
		if (v === null || Number.isNaN(xs[i]!)) {
			if (seg.length > 0) segments.push(seg);
			seg = [];
			return;
		}
		seg.push({ x: px(xs[i]!), y: py(v) });
	});
	if (seg.length > 0) segments.push(seg);
	return segments;
}

const fmtPt = (p: { x: number; y: number }): string => `${p.x},${p.y}`;

/** One lane: its own y scale, its series, optional x labels. */
function lane(opts: {
	mark: Mark;
	columns: { col: Column; color: string }[];
	rows: Cell[][];
	xs: number[];
	time: boolean;
	height: number;
	width: number;
	showX: boolean;
	yTickTarget: number;
	xTickTarget: number;
	format: (col: Column) => LooseFormat | undefined;
	theme: ChartTheme;
	columnIndex: (id: string) => number;
}): TemplateResult {
	const { mark, columns, rows, xs, time, height: H, width: W, showX, theme } = opts;
	const vals = rows
		.flatMap((r) => columns.map(({ col }) => numeric(r[opts.columnIndex(col.id)])))
		.filter((v): v is number => v !== null);
	const yMax = Math.max(niceMax(Math.max(...vals, 0) * 1.02), 1);
	const xMin = Math.min(...xs.filter((x) => !Number.isNaN(x)));
	const xMax = Math.max(...xs.filter((x) => !Number.isNaN(x)));
	const xSpan = xMax - xMin || 1;
	const plotW = Math.max(0, W - PAD.l - PAD.r);
	const plotH = Math.max(0, H - PAD.t - PAD.b);
	const px = (t: number): number => PAD.l + ((t - xMin) / xSpan) * plotW;
	const py = (v: number): number => H - PAD.b - (v / yMax) * plotH;

	const yTickFmt = (v: number): string => formatValue(v, opts.format(columns[0]!.col));
	const yTicks = niceTicks(0, yMax, opts.yTickTarget + 1).filter((t) => t <= yMax);
	const gridEls: TemplateResult[] = yTicks.map((t) =>
		svgPart`<g>
			<line x1=${PAD.l} x2=${W - PAD.r} y1=${py(t)} y2=${py(t)} stroke=${theme.grid()} stroke-width="1"></line>
			<text x=${PAD.l - 4} y=${py(t) + 3} font-size="9" fill=${theme.ink(0.55)} text-anchor="end">${yTickFmt(t)}</text>
		</g>`,
	);

	const xEls: TemplateResult[] = [];
	if (showX) {
		const xTicks = time
			? timeTicks(xMin, xMax, opts.xTickTarget + 2)
			: niceTicks(xMin, xMax, opts.xTickTarget + 1).map((t) => ({ value: t, label: yTickFmt(t) }));
		const last = Math.max(0, xTicks.length - 1);
		xEls.push(
			...xTicks.map((t, i) =>
				svgPart`<text x=${px(t.value)} y=${H - 5} font-size="9" fill=${theme.ink(0.55)} text-anchor=${i === 0 ? "start" : i === last ? "end" : "middle"}>${t.label}</text>`,
			),
		);
	}

	const markEls: TemplateResult[] = columns.flatMap(({ col, color }) => {
		const values = rows.map((r) => numeric(r[opts.columnIndex(col.id)]));
		return segmentsOf(values, xs, px, py).map((seg) => {
			const pts = seg.map(fmtPt).join(" ");
			return mark === "area"
				? svgPart`<g>
						<polygon points=${`${fmtPt(seg[0]!)},${py(0)} ${pts} ${fmtPt(seg[seg.length - 1]!)},${py(0)}`} fill=${color} opacity="0.15"></polygon>
						<polyline points=${pts} fill="none" stroke=${color} stroke-width="1.5"></polyline>
					</g>`
				: svgPart`<polyline points=${pts} fill="none" stroke=${color} stroke-width="1.5"></polyline>`;
		});
	});

	return svgRoot`<svg
		viewBox=${`0 0 ${W} ${H}`}
		style=${`width:100%;height:auto;display:block;font-family:${CHART_FONT_FAMILY}`}
		role="img"
		aria-label=${columns.map(({ col }) => col.label).join(", ")}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${gridEls}${xEls}${markEls}</svg>`;
}

function xyChart(options: XYChartOptions, mark: Mark): TemplateResult {
	const { data } = options;
	const theme = options.theme ?? autoTheme();
	const xCol =
		options.x === undefined
			? (data.columns.find((c) => c.role === "x") ?? data.columns[0])
			: data.columns.find((c) => c.id === options.x);
	if (xCol === undefined || data.rows.length === 0) return html`<div></div>`;
	const xi = data.columns.indexOf(xCol);

	const specs: readonly SeriesSpec[] =
		options.series ??
		data.columns
			.filter((c, i) => i !== xi && data.rows.some((r) => typeof r[i] === "number"))
			.map((c) => ({ column: c.id }));
	const series = specs
		.map((s) => ({ spec: s, col: data.columns.find((c) => c.id === s.column) }))
		.filter((s): s is { spec: SeriesSpec; col: Column } => s.col !== undefined);
	if (series.length === 0) return html`<div></div>`;

	const xs = xValues(data.rows, xi);
	if (xs.every((x) => Number.isNaN(x))) return html`<div></div>`;
	const time = isTimeAxis(xs.filter((x) => !Number.isNaN(x)));

	// Units that don't match get lanes of their own, stacked on one x.
	const kindOf = (col: Column): string => options.format?.kind ?? col.format?.kind ?? "number";
	const kinds: string[] = [];
	for (const { col } of series) {
		const k = kindOf(col);
		if (!kinds.includes(k)) kinds.push(k);
	}

	/** The resolved color of one series, in lane order. */
	const colorAt = (si: number): string => {
		const { spec, col } = series[si]!;
		return spec.color ?? options.colorOf?.(col.id, si) ?? theme.series(si);
	};
	const labelOf = (col: Column): string => options.labelOf?.(col.id) ?? col.label;
	const formatOf = (col: Column): LooseFormat | undefined => options.format ?? col.format;
	const columnIndex = new Map(data.columns.map((c, i) => [c.id, i] as const));
	const laneOpts = {
		mark,
		rows: data.rows,
		xs,
		time,
		width: options.width ?? 600,
		yTickTarget: options.yTicks ?? 3,
		xTickTarget: options.xTicks ?? 3,
		format: formatOf,
		theme,
		columnIndex: (id: string): number => columnIndex.get(id) ?? -1,
	};

	const lanes = kinds.map((kind, li) => {
		// Keep each series' original index so colors match the caller's order.
		const laneSeries = series
			.map((s, si) => ({ ...s, si }))
			.filter(({ col }) => kindOf(col) === kind);
		const height = li === kinds.length - 1 ? (options.height ?? 150) : (options.laneHeight ?? 110);
		const swatches =
			options.legend === false
				? []
				: laneSeries.map(({ col, si }) =>
					html`<span style="display:inline-flex;align-items:center;gap:4px">
							<i style=${`display:inline-block;width:7px;height:7px;border-radius:2px;background:${colorAt(si)}`}></i>
							${labelOf(col)}
						</span>`,
			);
		const legend =
			swatches.length === 0
				? ""
				: html`<div style="display:flex;align-items:center;gap:5px;font-size:10.5px;opacity:0.65;margin-bottom:2px">${swatches}</div>`;
		return html`<div style=${li > 0 ? "margin-top:6px" : "margin-top:0"}>
			${legend}
			${lane({
				...laneOpts,
				columns: laneSeries.map(({ col, si }) => ({ col, color: colorAt(si) })),
				height,
				showX: li === kinds.length - 1,
			})}
		</div>`;
	});

	// The root style is one whole-attribute interpolation (core forbids partial
	// attribute interpolations), written through CSSOM so strict-CSP hosts accept it.
	const rootStyle = `font-family:${CHART_FONT_FAMILY};font-variant-numeric:tabular-nums;min-width:0${options.style === undefined ? "" : `;${options.style}`}`;
	return html`<div
		style=${rootStyle}
		class=${options.class}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${lanes}</div>`;
}

/** A multi-series line chart over a time or numeric x axis. */
export function lineChart(options: XYChartOptions): TemplateResult {
	return xyChart(options, "line");
}

/** A multi-series area chart over a time or numeric x axis. */
export function areaChart(options: XYChartOptions): TemplateResult {
	return xyChart(options, "area");
}