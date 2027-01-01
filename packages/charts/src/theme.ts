/**
 * Theming, in three layers so two very different consumers keep their exact
 * looks without the package hardcoding either:
 *
 * 1. Theme-agnostic defaults ({@link autoTheme}) — every ink is currentColor
 *    (mixed with `color-mix` for opacity) or theme-neutral rgba. Series
 *    accents are picked to read on any host theme. A chart drops into a light
 *    or dark host page with no configuration.
 * 2. Theme tokens ({@link tokenTheme}) — a locked palette expressed as
 *    `--ordito-chart-*` CSS custom properties with currentColor fallbacks.
 *    Colors reference the variables (`var(--ordito-chart-accent-0, …)`), so a
 *    host re-themes every chart by setting variables — via style/CSSOM, never
 *    a <style> tag (strict-CSP hosts refuse those).
 * 3. Escape hatches — per-chart `class`/`style` hooks and render slots
 *    (`colorOf`, `labelText`) for styles the tokens cannot express.
 *
 * Nothing here ever bakes in a page ink or background: the package does not
 * know the host's theme, only its own colors and the host's currentColor.
 */

/** CSS color strings this package emits: currentColor mixes, rgba, var() references. */

/** The accent palette series colors cycle through: readable on either ink. */
export const DEFAULT_ACCENTS = ["#00BDA0", "#61A2FF", "#EE72A6"] as const;

/** Host-inheritable chart font, backed by the existing font token. */
export const CHART_FONT_FAMILY = "var(--ordito-chart-font, inherit)";

/**
 * A resolved theme. Every method returns a CSS color string; `vars` are the
 * custom properties a token theme wants applied to its host element.
 */
export interface ChartTheme {
	/** Fill for the i-th series (bars, lines, areas). */
	series(i: number): string;
	/** Ink (text, strokes) at the given opacity (0..1); default full. */
	ink(opacity?: number): string;
	/** Grid line color. */
	grid(): string;
	/** Track color behind a mark (e.g. an empty bar trough). */
	track(): string;
	/** Label color drawn ON a series-colored mark (contrast is against the mark, not the page). */
	onMark(): string;
	/** Panel surface (a composition panel's background). */
	surface(): string;
	/** Panel border. */
	border(): string;
	/** Delta chip ink for a positive / negative change. */
	delta(kind: "up" | "down"): string;
	/** Delta chip background for a positive / negative change. */
	deltaTrack(kind: "up" | "down"): string;
	/** Sequential color for a normalized value t in [0,1] (heatmaps): faint at
	 *  0, full at 1. Stays inside the theme's color families — never a new hue. */
	ramp(t: number): string;
	/** CSS custom properties to apply to the chart's host element (layer 2); empty for layer 1. */
	vars(): Readonly<Record<string, string>>;
}

/** Mix currentColor with transparency without leaving the currentColor family. */
function mixInk(opacity: number): string {
	if (opacity >= 1) return "currentColor";
	return `color-mix(in srgb, currentColor ${Math.round(opacity * 100)}%, transparent)`;
}

/** Layer 1: theme-agnostic defaults — currentColor/opacity/rgba, adapts to any host. */
export function autoTheme(): ChartTheme {
	return {
		series: (i) => DEFAULT_ACCENTS[((i % DEFAULT_ACCENTS.length) + DEFAULT_ACCENTS.length) % DEFAULT_ACCENTS.length]!,
		ink: (opacity = 1) => mixInk(opacity),
		grid: () => "rgba(127,127,127,0.18)",
		track: () => "rgba(127,127,127,0.16)",
		onMark: () => "#ffffff",
		surface: () => "rgba(127,127,127,0.06)",
		border: () => "rgba(127,127,127,0.22)",
		delta: (kind) => (kind === "up" ? "#B47F1E" : "#2E8F7A"),
		deltaTrack: (kind) => (kind === "up" ? "rgba(231,182,76,0.18)" : "rgba(84,179,153,0.16)"),
		// The ramp is the ink family's opacity ramp: faint currentColor at low
		// values, full ink at the max. Reads on any host theme.
		ramp: (t) => mixInk(0.12 + 0.78 * Math.min(1, Math.max(0, t))),
		vars: () => ({}),
	};
}

/** A token theme's palette: any subset may be given; the rest fall back. */
export interface TokenPalette {
	/** Series accents, cycled. */
	accents?: readonly string[];
	/** Ink (text, strokes). */
	ink?: string;
	/** Grid lines. */
	grid?: string;
	/** Mark tracks. */
	track?: string;
	/** Panel surface. */
	surface?: string;
	/** Panel border. */
	border?: string;
	/** Delta chip inks. */
	deltaUp?: string;
	deltaDown?: string;
	/** Delta chip backgrounds. */
	deltaTrackUp?: string;
	deltaTrackDown?: string;
	/** Sequential ramp for heatmaps; defaults to an opacity ramp of the ink. */
	ramp?: (t: number) => string;
	/** Font family for text. */
	font?: string;
}

/**
 * Layer 2: a locked palette. Colors are `var(--ordito-chart-*, <fallback>)`
 * references, so calling code is theme-blind; {@link vars} lists the custom
 * properties to set on the host element (or any ancestor) to re-theme.
 * Every variable carries a working fallback (currentColor family or the
 * default accent), so a chart renders correctly even before variables land.
 */
export function tokenTheme(palette: TokenPalette = {}): ChartTheme {
	const accents = palette.accents ?? DEFAULT_ACCENTS;
	return {
		series: (i) => {
			const k = ((i % accents.length) + accents.length) % accents.length;
			const fallback = accents[k]!;
			return `var(--ordito-chart-accent-${k}, ${fallback})`;
		},
		ink: (opacity = 1) => {
			const base = "var(--ordito-chart-ink, currentColor)";
			return opacity >= 1 ? base : `color-mix(in srgb, ${base} ${Math.round(opacity * 100)}%, transparent)`;
		},
		grid: () => `var(--ordito-chart-grid, ${palette.grid ?? "rgba(127,127,127,0.18)"})`,
		track: () => `var(--ordito-chart-track, ${palette.track ?? "rgba(127,127,127,0.16)"})`,
		onMark: () => "#ffffff",
		surface: () => `var(--ordito-chart-surface, ${palette.surface ?? "rgba(127,127,127,0.06)"})`,
		border: () => `var(--ordito-chart-border, ${palette.border ?? "rgba(127,127,127,0.22)"})`,
		delta: (kind) => {
			const fallback = kind === "up" ? (palette.deltaUp ?? "#B47F1E") : (palette.deltaDown ?? "#2E8F7A");
			return `var(--ordito-chart-delta-${kind}, ${fallback})`;
		},
		deltaTrack: (kind) => {
			const fallback =
				kind === "up"
					? (palette.deltaTrackUp ?? "rgba(231,182,76,0.18)")
					: (palette.deltaTrackDown ?? "rgba(84,179,153,0.16)");
			return `var(--ordito-chart-delta-track-${kind}, ${fallback})`;
		},
		ramp: (t) => {
			const clamp = Math.min(1, Math.max(0, t));
			if (palette.ramp !== undefined) return palette.ramp(clamp);
			const base = "var(--ordito-chart-ink, currentColor)";
			return `color-mix(in srgb, ${base} ${Math.round((0.12 + 0.78 * clamp) * 100)}%, transparent)`;
		},
		vars: () => {
			const out: Record<string, string> = {};
			accents.forEach((a, i) => {
				out[`--ordito-chart-accent-${i}`] = a;
			});
			if (palette.ink !== undefined) out["--ordito-chart-ink"] = palette.ink;
			if (palette.grid !== undefined) out["--ordito-chart-grid"] = palette.grid;
			if (palette.track !== undefined) out["--ordito-chart-track"] = palette.track;
			if (palette.surface !== undefined) out["--ordito-chart-surface"] = palette.surface;
			if (palette.border !== undefined) out["--ordito-chart-border"] = palette.border;
			if (palette.deltaUp !== undefined) out["--ordito-chart-delta-up"] = palette.deltaUp;
			if (palette.deltaDown !== undefined) out["--ordito-chart-delta-down"] = palette.deltaDown;
			if (palette.deltaTrackUp !== undefined) out["--ordito-chart-delta-track-up"] = palette.deltaTrackUp;
			if (palette.deltaTrackDown !== undefined) out["--ordito-chart-delta-track-down"] = palette.deltaTrackDown;
			if (palette.font !== undefined) out["--ordito-chart-font"] = palette.font;
			return out;
		},
	};
}

/**
 * Apply a theme's custom properties to an element through CSSOM
 * (`style.setProperty`) — never a stylesheet, never a <style> tag, so it
 * survives strict-CSP hosts. Safe to call with an empty-vars theme.
 */
export function applyChartVars(el: HTMLElement | SVGElement, theme: ChartTheme): void {
	const vars = theme.vars();
	for (const [name, value] of Object.entries(vars)) {
		(el as HTMLElement).style.setProperty(name, value);
	}
}