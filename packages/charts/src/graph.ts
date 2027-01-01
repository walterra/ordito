/**
 * Manual node/edge graph rendering.
 *
 * This is the rendering half of graph visualization: callers own graph data,
 * placement, and any layout algorithms. Node and edge collections are static;
 * individual fields may be signals or computeds so highlighting, labels, and
 * pulse geometry can update reactively through ordito's bindings.
 */
import { computed, type TemplateResult } from "@orditojs/core";
import { svgPart, svgRoot } from "./svg.ts";
import { applyChartVars, autoTheme, CHART_FONT_FAMILY, type ChartTheme } from "./theme.ts";

export interface GraphNode {
	/** Stable identifier used by edges. */
	id: string;
	/** Manual top-left position in viewBox units. */
	x: number;
	y: number;
	/** Card width; defaults to 142. */
	width?: number;
	/** Card height; defaults to 76. */
	height?: number;
	/** Card corner radius; defaults to 5. */
	radius?: number;
	/** Small label above the main label. */
	kicker?: unknown;
	/** Main node label; defaults to `id`. May be reactive. */
	label?: unknown;
	/** Secondary text lines, rendered below the main label. May contain reactive values. */
	lines?: readonly unknown[];
	/** Vertical offset of the first secondary line; defaults to 64. */
	valueOffsetY?: number;
	/** Vertical spacing between secondary lines; defaults to 13. */
	lineHeight?: number;
	/** Active state for `data-active`; may be a signal or computed. */
	active?: unknown;
	/** Additional class on the node group. */
	class?: string;
}

export interface GraphEdge {
	/** Source node id. Required when `path` is omitted; optional with an explicit path. */
	from?: string;
	/** Target node id. Required when `path` is omitted; optional with an explicit path. */
	to?: string;
	/** Explicit SVG path. When omitted, a straight line joins the node centers. */
	path?: string;
	/** Optional edge label. May be reactive. */
	label?: unknown;
	/** Label position; defaults to the midpoint of the connected node boundaries. */
	labelX?: number;
	labelY?: number;
	labelAnchor?: "start" | "middle" | "end";
	/** Perpendicular offset for automatically positioned labels. Defaults to 10 for inferred edges and 0 for explicit paths. */
	labelOffset?: number;
	/** Active state for the path's `data-active` attribute; may be reactive. */
	active?: unknown;
	/** Additional class on the path. */
	class?: string;
	/** Additional class on the label. */
	labelClass?: string;
}

export interface GraphPulse {
	/** Pulse center; each field may be reactive. */
	x: unknown;
	y: unknown;
	/** Pulse opacity; may be reactive. Defaults to 1. */
	opacity?: unknown;
	radius?: number;
	/** Additional class on the circle. */
	class?: string;
}

export interface GraphChartClasses {
	node?: string;
	edgeGroup?: string;
	edge?: string;
	edgeLabelGroup?: string;
	edgeLabel?: string;
	pulse?: string;
	kicker?: string;
	title?: string;
	value?: string;
}

export interface GraphChartOptions {
	/** Nodes with caller-supplied positions. The collection itself is static. */
	nodes: readonly GraphNode[];
	/** Edges with explicit paths or node references. The collection itself is static. */
	edges?: readonly GraphEdge[];
	/** Optional animated or static pulse circle. */
	pulse?: GraphPulse;
	/** viewBox width; defaults to 600. */
	width?: number;
	/** viewBox height; defaults to 400. */
	height?: number;
	/** Explicit viewBox, overriding width/height. */
	viewBox?: string;
	/** Accessible title and description, rendered as SVG title/desc elements. */
	title?: unknown;
	description?: unknown;
	titleId?: string;
	descriptionId?: string;
	/** Explicit aria-labelledby value; useful with titleId/descriptionId. */
	ariaLabelledBy?: string;
	/** Accessible label used when ariaLabelledBy is not supplied. Defaults to "Graph". */
	ariaLabel?: string;
	/** Theme (default: theme-agnostic {@link autoTheme}). */
	theme?: ChartTheme;
	/** Class and style hooks on the root SVG. */
	class?: string;
	style?: string;
	/** Class hooks for the graph's groups and text. */
	classes?: GraphChartClasses;
}

const DEFAULT_NODE_WIDTH = 142;
const DEFAULT_NODE_HEIGHT = 76;
const DEFAULT_PADDING = 14;
const DEFAULT_LINE_HEIGHT = 13;

interface ReactiveValue {
	(): unknown;
	peek(): unknown;
}

function isReactive(value: unknown): value is ReactiveValue {
	return typeof value === "function" && typeof (value as { peek?: unknown }).peek === "function";
}

function activeValue(value: unknown, inactive: unknown, active: unknown): unknown {
	if (isReactive(value)) {
		return computed(() => (value() ? active : inactive));
	}
	return value ? active : inactive;
}

interface GraphPalette {
	nodeFill: string;
	nodeStroke: string;
	nodeActiveFill: string;
	nodeActiveStroke: string;
	text: string;
	mutedText: string;
	activeText: string;
	edge: string;
	edgeActive: string;
	pulseFill: string;
	pulseStroke: string;
}

function makePalette(theme: ChartTheme): GraphPalette {
	const accent = theme.series(0);
	return {
		nodeFill: theme.surface(),
		nodeStroke: theme.border(),
		nodeActiveFill: `color-mix(in srgb, ${accent} 18%, transparent)`,
		nodeActiveStroke: accent,
		text: theme.ink(),
		mutedText: theme.ink(0.65),
		activeText: accent,
		edge: theme.grid(),
		edgeActive: accent,
		pulseFill: accent,
		pulseStroke: theme.surface(),
	};
}

const DEFAULT_CLASSES: Required<GraphChartClasses> = {
	node: "ordito-graph-node",
	edgeGroup: "ordito-graph-edges",
	edge: "ordito-graph-edge",
	edgeLabelGroup: "ordito-graph-edge-labels",
	edgeLabel: "ordito-graph-edge-label",
	pulse: "ordito-graph-pulse",
	kicker: "ordito-graph-node-kicker",
	title: "ordito-graph-node-title",
	value: "ordito-graph-node-value",
};

function classNames(...values: Array<string | undefined>): string | undefined {
	const result = values.filter((value): value is string => Boolean(value)).join(" ");
	return result || undefined;
}

function nodeSize(node: GraphNode): { width: number; height: number } {
	return {
		width: Math.max(0, node.width ?? DEFAULT_NODE_WIDTH),
		height: Math.max(0, node.height ?? DEFAULT_NODE_HEIGHT),
	};
}

function center(node: GraphNode): { x: number; y: number } {
	const { width, height } = nodeSize(node);
	return { x: node.x + width / 2, y: node.y + height / 2 };
}

/** Intersect the ray from a node center toward another point with its rectangle boundary. */
function boundaryPoint(node: GraphNode, toward: { x: number; y: number }): { x: number; y: number } {
	const c = center(node);
	const dx = toward.x - c.x;
	const dy = toward.y - c.y;
	if (dx === 0 && dy === 0) return c;
	const { width, height } = nodeSize(node);
	const scaleX = dx === 0 ? Infinity : width / 2 / Math.abs(dx);
	const scaleY = dy === 0 ? Infinity : height / 2 / Math.abs(dy);
	const scale = Math.min(scaleX, scaleY);
	if (!Number.isFinite(scale)) return c;
	return { x: c.x + dx * scale, y: c.y + dy * scale };
}

function edgeGeometry(
	edge: GraphEdge,
	nodesById: ReadonlyMap<string, GraphNode>,
): { path: string; labelX: number; labelY: number } {
	if ((edge.from === undefined) !== (edge.to === undefined)) {
		throw new Error("A graph edge needs both `from` and `to` when either is supplied");
	}
	const from = edge.from === undefined ? undefined : nodesById.get(edge.from);
	const to = edge.to === undefined ? undefined : nodesById.get(edge.to);
	if (edge.from !== undefined && from === undefined) {
		throw new Error(`Graph edge references unknown source node: ${edge.from}`);
	}
	if (edge.to !== undefined && to === undefined) {
		throw new Error(`Graph edge references unknown target node: ${edge.to}`);
	}
	if (edge.path === undefined && (from === undefined || to === undefined)) {
		throw new Error("A graph edge needs `from` and `to` nodes when `path` is omitted");
	}

	const fromCenter = from === undefined ? undefined : center(from);
	const toCenter = to === undefined ? undefined : center(to);
	const start = fromCenter !== undefined && toCenter !== undefined
		? boundaryPoint(from!, toCenter)
		: fromCenter;
	const end = fromCenter !== undefined && toCenter !== undefined
		? boundaryPoint(to!, fromCenter)
		: toCenter;
	const path = edge.path ?? `M${start!.x} ${start!.y} L${end!.x} ${end!.y}`;
	const midpoint = start !== undefined && end !== undefined
		? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
		: { x: 0, y: 0 };
	const dx = start !== undefined && end !== undefined ? end.x - start.x : 0;
	const dy = start !== undefined && end !== undefined ? end.y - start.y : 0;
	const length = Math.hypot(dx, dy);
	const offset = edge.labelOffset ?? (edge.path === undefined ? 10 : 0);
	const normalX = length === 0 ? 0 : dy / length;
	const normalY = length === 0 ? 0 : -dx / length;
	return {
		path,
		labelX: edge.labelX ?? midpoint.x + normalX * offset,
		labelY: edge.labelY ?? midpoint.y + normalY * offset,
	};
}

function renderNode(
	node: GraphNode,
	classes: Required<GraphChartClasses>,
	palette: GraphPalette,
): TemplateResult {
	const { width, height } = nodeSize(node);
	const lines = node.lines ?? [];
	const valueOffsetY = node.valueOffsetY ?? 64;
	const lineHeight = node.lineHeight ?? DEFAULT_LINE_HEIGHT;
	const fill = activeValue(node.active, palette.nodeFill, palette.nodeActiveFill);
	const stroke = activeValue(node.active, palette.nodeStroke, palette.nodeActiveStroke);
	const titleFill = activeValue(node.active, palette.text, palette.activeText);
	const mutedFill = activeValue(node.active, palette.mutedText, palette.activeText);
	const lineParts = lines.map((line, index) =>
		svgPart`<text class=${classes.value} x=${node.x + DEFAULT_PADDING} y=${node.y + valueOffsetY + index * lineHeight} fill=${mutedFill} font-size="9">${line}</text>`,
	);
	return svgPart`<g class=${classNames(classes.node, node.class)} data-active=${node.active}>
		<rect x=${node.x} y=${node.y} width=${width} height=${height} rx=${node.radius ?? 5} fill=${fill} stroke=${stroke} stroke-width="1"></rect>
		<text class=${classes.kicker} x=${node.x + DEFAULT_PADDING} y=${node.y + 21} fill=${mutedFill} font-size="8" font-weight="500" letter-spacing="0.08em">${node.kicker ?? ""}</text>
		<text class=${classes.title} x=${node.x + DEFAULT_PADDING} y=${node.y + 45} fill=${titleFill} font-size="18" font-weight="500">${node.label ?? node.id}</text>
		${lineParts}
	</g>`;
}

/**
 * Render a manually positioned node/edge graph as a reactive SVG chart.
 * Returns a TemplateResult rooted at `<svg>`, so it can be mounted directly or
 * nested in another ordito template.
 */
export function graphChart(options: GraphChartOptions): TemplateResult {
	const nodesById = new Map<string, GraphNode>();
	for (const node of options.nodes) {
		if (nodesById.has(node.id)) {
			throw new Error(`Duplicate graph node id: ${node.id}`);
		}
		nodesById.set(node.id, node);
	}
	const classes: Required<GraphChartClasses> = {
		...DEFAULT_CLASSES,
		...options.classes,
	};
	const theme = options.theme ?? autoTheme();
	const palette = makePalette(theme);
	const edges = options.edges ?? [];
	const geometries = edges.map((edge) => edgeGeometry(edge, nodesById));
	const edgeParts = edges.map((edge, index) => {
		const stroke = activeValue(edge.active, palette.edge, palette.edgeActive);
		const strokeWidth = activeValue(edge.active, "1.2", "1.7");
		return svgPart`<path class=${classNames(classes.edge, edge.class)} data-active=${edge.active} d=${geometries[index]!.path} fill="none" stroke=${stroke} stroke-width=${strokeWidth}></path>`;
	});
	const labelParts = edges.map((edge, index) => {
		if (edge.label === undefined || edge.label === null) return "";
		const geometry = geometries[index]!;
		const fill = activeValue(edge.active, palette.mutedText, palette.activeText);
		return svgPart`<text class=${classNames(classes.edgeLabel, edge.labelClass)} x=${geometry.labelX} y=${geometry.labelY} text-anchor=${edge.labelAnchor ?? (edge.path === undefined ? "middle" : "start")} fill=${fill} font-size="8" paint-order="stroke" stroke=${palette.pulseStroke} stroke-width="4" stroke-linejoin="round">${edge.label}</text>`;
	});
	const nodeParts = options.nodes.map((node) => renderNode(node, classes, palette));
	const pulse = options.pulse === undefined ? "" : svgPart`<circle
		class=${classNames(classes.pulse, options.pulse.class)}
		cx=${options.pulse.x}
		cy=${options.pulse.y}
		r=${options.pulse.radius ?? 4}
		opacity=${options.pulse.opacity ?? 1}
		fill=${palette.pulseFill}
		stroke=${palette.pulseStroke}
		stroke-width="2"
		aria-hidden="true"
	></circle>`;
	const title = options.title === undefined ? "" : svgPart`<title id=${options.titleId}>${options.title}</title>`;
	const description = options.description === undefined
		? ""
		: svgPart`<desc id=${options.descriptionId}>${options.description}</desc>`;
	const width = options.width ?? 600;
	const height = options.height ?? 400;

	return svgRoot`<svg
		viewBox=${options.viewBox ?? `0 0 ${width} ${height}`}
		style=${`display:block;width:100%;height:auto;font-family:${CHART_FONT_FAMILY};${options.style ?? ""}`}
		class=${options.class}
		role="img"
		aria-labelledby=${options.ariaLabelledBy}
		aria-label=${options.ariaLabelledBy === undefined ? options.ariaLabel ?? "Graph" : undefined}
		ref=${(el: Element | null) => {
			if (el !== null) applyChartVars(el as unknown as SVGElement, theme);
		}}
	>${title}${description}<g class=${classes.edgeGroup} aria-hidden="true">${edgeParts}</g><g class=${classes.edgeLabelGroup} aria-hidden="true">${labelParts}</g>${pulse}${nodeParts}</svg>`;
}
