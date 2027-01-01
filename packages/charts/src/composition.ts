/**
 * Composition: lay several chart views out as panels. Metric panels go into
 * a responsive grid (4 across, then 2, then 1 — the grid takes the step
 * itself, so a lone orphan tile is never skipped); chart panels go into an
 * auto-fit grid. Every panel is a theme-styled surface; a panel marked
 * `wide` spans the full row.
 *
 * This is the layout surface a dashboard consumes: it takes already-built
 * chart TemplateResults (barChart, metricChart, lineChart, …), so it composes
 * with any chart this package ships — or one a caller built from the
 * primitives.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";

/** Which grid a panel belongs to. */
export type PanelKind = "metric" | "chart";

/** One panel of a composition. */
export interface ChartPanel {
	/** Panel title; rendered above the view when present. */
	title?: string;
	/** The chart view (a TemplateResult from barChart, metricChart, …). */
	view: TemplateResult;
	/** Which grid the panel joins; defaults to "chart". */
	kind?: PanelKind;
	/** Span the panel across the full grid row. */
	wide?: boolean;
}

export interface CompositionOptions {
	/** Heading above the panels. */
	title?: string;
	/** The panels, in display order. */
	panels: readonly ChartPanel[];
	/** Theme (default: theme-agnostic {@link autoTheme}). */
	theme?: ChartTheme;
	/** Escape hatch: class on the root element. */
	class?: string;
	/** Escape hatch: extra style on the root element (goes through CSSOM, CSP-safe). */
	style?: string;
}

const PANEL_TITLE_STYLE = "font-size:11.5px;font-weight:500;opacity:0.65;margin:0 0 6px";
const GRID_TITLE_STYLE =
	"font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;opacity:0.55;margin:0 0 6px";

/**
 * Render the panel grid. Returns an empty <div> when there are no panels.
 *
 * The metric grid answers to its own width (4/2/1 across) through a
 * ResizeObserver whose teardown rides the template's scope: the observer is
 * registered with `effect`, so disposing the composition disposes it too.
 */
export function compositionChart(options: CompositionOptions): TemplateResult {
	const { panels, theme = autoTheme() } = options;
	if (panels.length === 0) return html`<div></div>`;

	const panelStyle = (wide: boolean): string =>
		`border:1px solid ${theme.border()};border-radius:8px;padding:10px 12px;min-width:0;background:${theme.surface()}${wide ? ";grid-column:1/-1" : ""}`;

	const panelEl = (panel: ChartPanel): TemplateResult => {
		const title = panel.title === undefined ? "" : html`<div style=${PANEL_TITLE_STYLE}>${panel.title}</div>`;
		return html`<div style=${panelStyle(panel.wide === true)}>${title}${panel.view}</div>`;
	};

	const metrics = panels.filter((p) => (p.kind ?? "chart") === "metric");
	const charts = panels.filter((p) => (p.kind ?? "chart") === "chart");

	/** The responsive metric grid: 4 across, then 2, then 1. The observer's
	 *  teardown rides the template's scope through the ref cleanup, so disposing
	 *  the composition disconnects it — no ambient scope required. */
	const metricGrid =
		metrics.length === 0
			? null
			: html`<div
					style="display:grid;gap:8px"
					ref=${(el: Element | null) => {
						if (el === null || typeof ResizeObserver === "undefined") return;
						const apply = (): void => {
							const w = (el as HTMLElement).clientWidth;
							const cols = w >= 640 ? 4 : w >= 300 ? 2 : 1;
							// CSSOM write: it merges with the hoisted base declarations,
							// so the grid keeps its gap under strict-CSP hosts too.
							(el as HTMLElement).style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
						};
						const ro = new ResizeObserver(apply);
						ro.observe(el);
						apply();
						return () => ro.disconnect();
					}}
				>${metrics.map(panelEl)}</div
			>`;

	const chartsGrid =
		charts.length === 0
			? null
			: html`<div
					style=${`display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:8px;margin-top:${metrics.length > 0 ? "8px" : "0"}`}
				>${charts.map(panelEl)}</div>`;

	// The root style is one whole-attribute interpolation (core forbids partial
	// attribute interpolations), written through CSSOM so strict-CSP hosts accept it.
	const rootStyle = `font-family:${CHART_FONT_FAMILY};font-variant-numeric:tabular-nums;font-size:13px;line-height:1.4${options.style === undefined ? "" : `;${options.style}`}`;

	return html`<section
		style=${rootStyle}
		class=${options.class}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>
		${options.title === undefined ? "" : html`<h4 style=${GRID_TITLE_STYLE}>${options.title}</h4>`}
		${metricGrid ?? ""}
		${chartsGrid ?? ""}
	</section>`;
}