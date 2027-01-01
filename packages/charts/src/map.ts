/**
 * Map chart — choropleth polygons and point scatter from GeoJSON-shaped
 * input, with a small built-in Web Mercator projection (zero dependencies,
 * no bundled base layer: the consumer owns the geography). Coordinates may
 * also arrive pre-projected (`projected: true`), in which case the consumer's
 * own projection is used verbatim and fit-to-bounds still applies.
 *
 * A consumer composes interaction the same way as with the other charts:
 * {@link mapProjection} returns `project`/`invert`, so a brush in viewBox
 * coordinates inverts to lng/lat bounds that a crossfilter dimension can key
 * on. Nothing here bundles geography or product-specific data.
 */
import { html, type TemplateResult } from "@orditojs/core";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";
import type { ChartData } from "./types.ts";

/** A geographic (or already-projected) point. */
export interface MapPoint {
	/** Longitude (or projected x). */
	x: number;
	/** Latitude (or projected y). */
	y: number;
}

export interface GeoFeature {
	type: "Feature";
	properties?: Record<string, unknown>;
	geometry:
		| { type: "Point"; coordinates: [number, number] }
		| { type: "Polygon"; coordinates: number[][][] }
		| { type: "MultiPolygon"; coordinates: number[][][][] };
}

export type GeoData = { type: "FeatureCollection"; features: GeoFeature[] } | readonly GeoFeature[];

/** Normalize a FeatureCollection or a bare feature list to a feature array. */
export function mapFeatures(geo: GeoData): readonly GeoFeature[] {
	return "features" in geo ? geo.features : geo;
}

export interface MapProjection {
	/** Geo (or raw) coordinates -> viewBox coordinates. */
	project(p: MapPoint): { x: number; y: number };
	/** viewBox coordinates -> geo coordinates (identity for projected input). */
	invert(p: { x: number; y: number }): MapPoint;
	/** The fitted bounds in input coordinates. */
	bounds: { minX: number; minY: number; maxX: number; maxY: number };
	width: number;
	height: number;
}

const MERCATOR_MAX_LAT = 85.0511287798;

const mercatorY = (lat: number): number => {
	const clamped = Math.min(MERCATOR_MAX_LAT, Math.max(-MERCATOR_MAX_LAT, lat));
	const rad = (clamped * Math.PI) / 180;
	return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + rad / 2));
};

const invMercatorY = (y: number): number => {
	const rad = 2 * Math.atan(Math.exp((y * Math.PI) / 180)) - Math.PI / 2;
	return (rad * 180) / Math.PI;
};

export interface FitOptions {
	width?: number;
	height?: number;
	/** Keep padding (viewBox units) around the data. Default 4. */
	padding?: number;
	/** Input coordinates are already projected (skip the Mercator step). Default false. */
	projected?: boolean;
}

/**
 * Fit-to-bounds projection over a feature list. For geographic input the
 * Mercator transform is applied before fitting (latitudes beyond the Web
 * Mercator clamp are clamped). For `projected` input the coordinates are
 * used as-is, and `invert` is the identity.
 */
export function mapProjection(features: readonly GeoFeature[], options: FitOptions = {}): MapProjection {
	const W = options.width ?? 600;
	const H = options.height ?? 400;
	const pad = options.padding ?? 4;
	const projected = options.projected ?? false;

	const toInput = (x: number, y: number): MapPoint =>
		projected ? { x, y } : { x, y: mercatorY(y) };

	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	const eat = (x: number, y: number): void => {
		const p = toInput(x, y);
		if (p.x < minX) minX = p.x;
		if (p.x > maxX) maxX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.y > maxY) maxY = p.y;
	};
	for (const f of features) {
		const g = f.geometry;
		if (g.type === "Point") {
			eat(g.coordinates[0]!, g.coordinates[1]!);
		} else if (g.type === "Polygon") {
			for (const ring of g.coordinates) for (const pt of ring) eat(pt[0]!, pt[1]!);
		} else {
			for (const poly of g.coordinates) for (const ring of poly) for (const pt of ring) eat(pt[0]!, pt[1]!);
		}
	}
	if (!Number.isFinite(minX)) {
		// Nothing to fit: degenerate 1x1 box, project the origin.
		minX = minY = maxX = maxY = 0;
	}

	const plotW = Math.max(1, W - 2 * pad);
	const plotH = Math.max(1, H - 2 * pad);
	const sx = plotW / (maxX - minX || 1);
	const sy = plotH / (maxY - minY || 1);
	const s = Math.min(sx, sy);
	// Center the fitted box in the viewBox.
	const ox = pad + (plotW - (maxX - minX) * s) / 2;
	const oy = pad + (plotH - (maxY - minY) * s) / 2;

	return {
		bounds: { minX, minY, maxX, maxY },
		width: W,
		height: H,
		project(p) {
			const q = toInput(p.x, p.y);
			return { x: ox + (q.x - minX) * s, y: oy + (maxY - q.y) * s };
		},
		invert(p) {
			const gx = minX + (p.x - ox) / s;
			const gy = maxY - (p.y - oy) / s;
			return projected ? { x: gx, y: gy } : { x: gx, y: invMercatorY(gy) };
		},
	};
}

/** Build an SVG path `d` from one polygon ring (points already projected). */
function ringPath(points: readonly { x: number; y: number }[]): string {
	if (points.length === 0) return "";
	const head = points[0]!;
	const rest = points.slice(1).map((p) => `L${round(p.x)} ${round(p.y)}`).join("");
	return `M${round(head.x)} ${round(head.y)}${rest}Z`;
}

const round = (n: number): number => Math.round(n * 100) / 100;

export interface MapChartOptions {
	/** GeoJSON-shaped features (polygon choropleth and/or point scatter). */
	geo: GeoData;
	/** Optional columnar table joined to features by `keyOf`. */
	data?: ChartData;
	/** Feature-property key to join on; defaults to `properties.id`. */
	keyOf?: (properties: Record<string, unknown> | undefined) => string;
	/** Key column in `data` (defaults to the column with role "dimension", else the first non-value column). */
	keyColumn?: string;
	/** Value column id in `data` (defaults to the column with role "metric"). */
	column?: string;
	/** Input coordinates are already projected. Default false. */
	projected?: boolean;
	/** viewBox width. Default 600. */
	width?: number;
	/** viewBox height. Default 400. */
	height?: number;
	/** Keep padding around the data. Default 4. */
	padding?: number;
	/** Scatter point radius. Default 4. */
	pointRadius?: number;
	/** Theme (default: {@link autoTheme}). */
	theme?: ChartTheme;
	/** Layer-3 hook: fill per feature (overrides the ramp/surface logic). */
	colorOf?: (feature: GeoFeature, value: number | null) => string | undefined;
	/** Layer-3 hook: class on the root <svg>. */
	class?: string;
	/** Layer-3 hook: extra style on the root <svg> (CSP-safe, via CSSOM). */
	style?: string;
}

/**
 * Render a map: polygons filled by their joined value (ramp), features
 * without a value neutral, point features as circles. Returns an empty
 * <div> when there are no features.
 */
export function mapChart(options: MapChartOptions): TemplateResult {
	const theme = options.theme ?? autoTheme();
	const features = mapFeatures(options.geo);
	if (features.length === 0) return html`<div></div>`;

	const W = options.width ?? 600;
	const H = options.height ?? 400;
	const fit: FitOptions = { width: W, height: H };
	if (options.padding !== undefined) fit.padding = options.padding;
	if (options.projected !== undefined) fit.projected = options.projected;
	const proj = mapProjection(features, fit);

	// Optional value join: feature key -> number.
	let valueOf = (_feature: GeoFeature): number | null => null;
	if (options.data !== undefined) {
		const data = options.data;
		const vi =
			options.column === undefined
				? data.columns.findIndex((c) => c.role === "metric")
				: data.columns.findIndex((c) => c.id === options.column);
		if (vi >= 0) {
			const ki =
				options.keyColumn !== undefined
					? data.columns.findIndex((c) => c.id === options.keyColumn)
					: data.columns.findIndex((c) => c.role === "dimension") >= 0
					? data.columns.findIndex((c) => c.role === "dimension")
					: vi === 0 ? 1 : 0;
			const keyIdx = ki >= 0 ? ki : 0;
			const lookup = new Map<string, number>();
			for (const row of data.rows) {
				const v = row[vi];
				const k = row[keyIdx];
				if (typeof v === "number" && Number.isFinite(v) && k !== null && k !== undefined) {
					lookup.set(String(k), v);
				}
			}
			const keyOf = options.keyOf ?? ((props) => String(props?.["id"] ?? ""));
			valueOf = (feature) => lookup.get(keyOf(feature.properties)) ?? null;
		}
	}

	// Ramp normalization across the joined values.
	const values: number[] = [];
	for (const f of features) {
		const v = valueOf(f);
		if (v !== null) values.push(v);
	}
	const min = values.length > 0 ? Math.min(...values) : 0;
	const max = values.length > 0 ? Math.max(...values) : 1;
	const span = max - min || 1;

	const parts: TemplateResult[] = [];
	for (const f of features) {
		const v = valueOf(f);
		const fill =
			options.colorOf?.(f, v) ??
			(v !== null ? theme.ramp((v - min) / span) : theme.surface());
		const g = f.geometry;
		if (g.type === "Polygon") {
			for (const ring of g.coordinates) {
				const d = ringPath(ring.map((pt) => proj.project({ x: pt[0]!, y: pt[1]! })));
				if (d === "") continue;
				parts.push(
					svgPart`<path d=${d} fill=${fill} stroke=${theme.border()} stroke-width="0.75" stroke-linejoin="round"></path>`,
				);
			}
		} else if (g.type === "MultiPolygon") {
			for (const poly of g.coordinates) {
				for (const ring of poly) {
					const d = ringPath(ring.map((pt) => proj.project({ x: pt[0]!, y: pt[1]! })));
					if (d === "") continue;
					parts.push(
						svgPart`<path d=${d} fill=${fill} stroke=${theme.border()} stroke-width="0.75" stroke-linejoin="round"></path>`,
					);
				}
			}
		} else {
			const p = proj.project({ x: g.coordinates[0]!, y: g.coordinates[1]! });
			parts.push(
				svgPart`<circle
					cx=${round(p.x)}
					cy=${round(p.y)}
					r=${options.pointRadius ?? 4}
					fill=${fill === theme.surface() ? theme.series(0) : fill}
				></circle>`,
			);
		}
	}

	return svgRoot`<svg
		viewBox=${`0 0 ${W} ${H}`}
		style=${`display:block;width:100%;height:auto;font-family:${CHART_FONT_FAMILY};${options.style ?? ""}`}
		class=${options.class}
		role="img"
		aria-label="map"
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${parts}</svg>`;
}