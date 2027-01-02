/**
 * Reactive, manually positioned SVG rendering for the graph model.
 *
 * Core's `html` parser handles a template whose root is `<svg>` in foreign-
 * content mode. Composed SVG pieces need the same treatment as the first-party
 * charts `svgRoot`/`svgPart` pattern: parse a piece inside an `<svg>` shell,
 * then move the intended SVG children out. Dynamic labels are text bindings,
 * never HTML markup. No charts dependency is needed here.
 */
import {
  computed,
  effect,
  effectScope,
  getCurrentScope,
  html,
  keyed,
  mount as mountTemplate,
  signal,
  type Computed,
  type TemplateResult,
} from "@orditojs/core";
import { createGraph } from "./model.ts";
import {
  graphEdgeGeometryIntersectsRect,
  graphEdgeGeometries,
  graphNodeIntersectsRect,
  parseGraphViewBox,
  visibleGraphRect,
  type EdgeGeometry,
} from "./geometry.ts";
import { placeGraphEdgeLabels } from "./labels.ts";
import { attachGraphSvgInteraction } from "./interaction.ts";
import type {
  Graph,
  GraphCoordinateSpace,
  GraphEdge,
  GraphHitTestOptions,
  GraphId,
  GraphInit,
  GraphNode,
  GraphPoint,
  GraphSnapshot,
} from "./types.ts";

/** The namespace used by every element in a graph SVG tree. */
export const GRAPH_SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** `read-only` is accepted as an alias for `static`. */
export type GraphSvgMode = "interactive" | "static" | "read-only";
export type ResolvedGraphSvgMode = "interactive" | "static";

/** Spatial windowing controls for an interactive graph SVG. */
export interface GraphSvgWindowingOptions {
  /** Enable or disable windowing when this object form is used. Defaults to true. */
  readonly enabled?: boolean;
  /** Extra screen-pixel band around the visible viewport on every side. Defaults to 0. */
  readonly overscan?: number;
}

/** Options for {@link graphSvg}, {@link createGraphSvg}, and {@link mountGraphSvg}. */
export interface GraphSvgOptions {
  /** Interactive node controls, or a static/read-only accessible rendering. Defaults to `interactive`. */
  readonly mode?: GraphSvgMode;
  /** Accessible SVG title. Defaults to `Graph`; reactive values are supported. */
  readonly title?: unknown;
  /** Accessible SVG description. Reactive values are supported. */
  readonly description?: unknown;
  /** Keyboard/read-only instructions. Reactive values are supported. */
  readonly instructions?: unknown;
  /** Fallback accessible name when no explicit `aria-labelledby` is supplied. */
  readonly ariaLabel?: string;
  /** Explicit accessible-name id reference; defaults to the title id unless `ariaLabel` is supplied. */
  readonly ariaLabelledBy?: string;
  /** Additional accessible-description id references. */
  readonly ariaDescribedBy?: string;
  /** Optional explicit ids for the generated accessibility elements. */
  readonly titleId?: string;
  readonly descriptionId?: string;
  readonly instructionsId?: string;
  readonly textEquivalentId?: string;
  /** Root class hook. Defaults to `ordito-graph-svg`. */
  readonly class?: string;
  /** Explicit SVG viewBox. Defaults to `0 0 width height`. */
  readonly viewBox?: string;
  /** Root SVG width in user units. Defaults to 600. */
  readonly width?: number;
  /** Root SVG height in user units. Defaults to 400. */
  readonly height?: number;
  /**
   * Scale the root to its host when true (the legacy default). Set false for
   * a fixed `width`x`height` SVG; the host should provide overflow scrolling
   * rather than silently clipping a wide graph.
   */
  readonly responsive?: boolean;
  /** World-unit lane spacing for parallel/opposite edges. Defaults to 18. */
  readonly edgeSeparation?: number;
  /** Default world-unit route-to-label offset. Defaults to 10. */
  readonly edgeLabelOffset?: number;
  /**
   * Visible-node windowing. Interactive views window by default; use
   * `windowing: false` to render the complete snapshot. Static/read-only
   * views always render the complete snapshot and retain their text equivalent.
   */
  readonly windowing?: boolean | GraphSvgWindowingOptions;
  /** Convenience screen-pixel overscan; implies windowing unless explicitly disabled. */
  readonly overscan?: number;
  /** Enable background pointer panning and anchored wheel zoom. Defaults to true in interactive mode. */
  readonly panZoom?: boolean;
  /** Enable Shift+arrows pan, +/- zoom, and 0 reset. Defaults to `panZoom`. */
  readonly keyboard?: boolean;
  /** Keyboard pan distance in SVG screen units. Defaults to 40. */
  readonly panStep?: number;
  /** Multiplicative keyboard/wheel zoom step. Defaults to 1.2. */
  readonly zoomStep?: number;
}

/** A retained graph or any input accepted by {@link createGraph}. */
export type GraphSvgSource<N = unknown, E = N> = Graph<N, E> | GraphInit<N, E>;

/**
 * A graph SVG core `TemplateResult` with model and accessibility handles.
 * Disposing it stops effects/listeners but leaves mounted DOM in place, matching
 * core's `mount(result, parent)` disposer semantics.
 */
export interface GraphSvgTemplate<N = unknown, E = N> extends TemplateResult {
  /** The single root SVG element, retained for the template lifetime. */
  readonly element: SVGSVGElement;
  /** Alias of `element`. */
  readonly svg: SVGSVGElement;
  /** The retained model rendered by this template. */
  readonly graph: Graph<N, E>;
  /** The resolved rendering mode (`read-only` is normalized to `static`). */
  readonly mode: ResolvedGraphSvgMode;
  /** Whether spatial visible-node windowing is active for this view. */
  readonly windowing: boolean;
  /** Nodes currently rendered, including the configured overscan band. */
  readonly visibleNodes: Computed<readonly GraphNode<N>[]>;
  /** Edges currently rendered, including edges crossing the visible window. */
  readonly visibleEdges: Computed<readonly GraphEdge<E>[]>;
  /** Focus a rendered node control by stable id. Returns false in static mode or for an unknown/culled id. */
  focusNode(id: GraphId): boolean;
  /** Hit-test only the current rendered window, using the graph viewport transform. */
  hitTest(point: GraphPoint, space?: GraphCoordinateSpace): GraphNode<N> | null;
  hitTest(point: GraphPoint, options: GraphHitTestOptions<N>): GraphNode<N> | null;
  hitTest(x: number, y: number, space?: GraphCoordinateSpace): GraphNode<N> | null;
  /** Stop all template effects/listeners. Idempotent; mounted DOM is left in place. */
  dispose(): void;
  readonly disposed: boolean;
}

/**
 * A mountable graph SVG lifecycle handle. Disposing it also removes the mounted
 * SVG; an internally created graph is disposed, while a caller-supplied graph
 * remains caller-owned.
 */
export interface GraphSvgView<N = unknown, E = N> extends GraphSvgTemplate<N, E> {
  /** Mount the root SVG into `parent`; repeated calls do not duplicate it. */
  mount(parent: Element): GraphSvgView<N, E>;
  /** Stop all view effects/listeners and remove the root SVG. Idempotent. */
  dispose(): void;
}

interface ReactiveValue {
  (): unknown;
  peek(): unknown;
}

function isReactiveValue(value: unknown): value is ReactiveValue {
  return (
    typeof value === "function" &&
    typeof (value as { peek?: unknown }).peek === "function"
  );
}

function isGraph<N, E>(value: unknown): value is Graph<N, E> {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    snapshot?: unknown;
    nodes?: unknown;
    edges?: unknown;
    select?: unknown;
    dispose?: unknown;
  };
  return (
    typeof candidate.snapshot === "function" &&
    typeof candidate.nodes === "function" &&
    typeof candidate.edges === "function" &&
    typeof candidate.select === "function" &&
    typeof candidate.dispose === "function"
  );
}

function valueText(value: unknown, fallback = ""): string {
  const resolved = isReactiveValue(value) ? value() : value;
  return resolved === undefined || resolved === null ? fallback : String(resolved);
}

function displayLabel(node: GraphNode<unknown>): string {
  return valueText(node.label, node.id);
}

function displayEdgeLabel(edge: GraphEdge<unknown>, fallback = ""): string {
  return valueText(edge.label, fallback);
}

function displayStatus(value: { readonly status?: unknown }): string {
  return valueText(value.status);
}

/** A visible, non-color status cue in addition to the status text itself. */
function statusGlyph(status: string): string {
  switch (status.trim().toLowerCase()) {
    case "ready":
      return "◆";
    case "running":
      return "▶";
    case "succeeded":
    case "success":
      return "✓";
    case "failed":
    case "error":
      return "✕";
    case "blocked":
      return "■";
    case "cancelled":
    case "canceled":
      return "×";
    case "pending":
      return "○";
    default:
      return "•";
  }
}

function statusCue(status: string): string {
  return status.length === 0 ? "" : `${statusGlyph(status)} ${status}`;
}

function nodeAccessibleName(node: GraphNode<unknown>): string {
  const status = displayStatus(node);
  return `Node ${displayLabel(node)}${status.length === 0 ? "" : `, status ${status}`}`;
}

/** A textual equivalent used by the static/read-only fallback. */
function snapshotText(snapshot: GraphSnapshot<unknown, unknown>): string {
  const parts: string[] = snapshot.nodes.map((node) => {
    const status = displayStatus(node);
    return `Node ${displayLabel(node)}${status.length === 0 ? "" : ` (status: ${status})`}`;
  });
  for (const edge of snapshot.edges) {
    const status = displayStatus(edge);
    const suppliedLabel = displayEdgeLabel(edge);
    const label = suppliedLabel.length === 0 ? `${edge.from} to ${edge.to}` : suppliedLabel;
    parts.push(`Edge ${label}${status.length === 0 ? "" : ` (status: ${status})`}`);
  }
  return parts.length === 0 ? "No graph nodes or edges." : parts.join("; ");
}

// Cache the wrapped literal identity just as core's parse cache does. The
// wrapper preserves the original interpolation arity.
const wrappedCache = new WeakMap<TemplateStringsArray, TemplateStringsArray>();

function wrapSvg(strings: TemplateStringsArray): TemplateStringsArray {
  let wrapped = wrappedCache.get(strings);
  if (wrapped === undefined) {
    const parts: string[] = [`<svg>${strings[0] ?? ""}`, ...strings.slice(1)];
    parts[parts.length - 1] = `${parts[parts.length - 1] ?? ""}</svg>`;
    const frozen = parts as unknown as TemplateStringsArray;
    Object.defineProperty(frozen, "raw", { value: frozen });
    Object.freeze(frozen);
    wrappedCache.set(strings, frozen);
    wrapped = frozen;
  }
  return wrapped;
}

function svgRoot(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
  // The root must be <svg>; bare HTML fragments are deliberately not parsed as SVG.
  return html(strings, ...values);
}

function svgPart(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
  const wrapped = html(wrapSvg(strings), ...values);
  const shell = wrapped.fragment.firstElementChild;
  const fragment = document.createDocumentFragment();
  if (shell !== null) {
    for (const child of [...shell.childNodes]) fragment.appendChild(child);
  }
  return { fragment, dispose: () => wrapped.dispose() };
}

function resolveMode(mode: GraphSvgMode | undefined): ResolvedGraphSvgMode {
  if (mode === undefined || mode === "interactive") return "interactive";
  if (mode === "static" || mode === "read-only") return "static";
  throw new TypeError("ordito graph: SVG mode must be `interactive`, `static`, or `read-only`");
}

function finiteOption(value: number, name: string, allowZero = true): number {
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new RangeError(`ordito graph: ${name} must be ${allowZero ? "non-negative" : "greater than zero"}`);
  }
  return value;
}

function resolveWindowing(
  mode: ResolvedGraphSvgMode,
  options: GraphSvgOptions,
): { enabled: boolean; overscan: number } {
  const raw = options.windowing;
  if (raw !== undefined && raw !== null && typeof raw !== "boolean" && typeof raw !== "object") {
    throw new TypeError("ordito graph: windowing must be a boolean or an options object");
  }
  const object = raw !== null && typeof raw === "object" ? raw : undefined;
  const requested = object !== undefined ? object.enabled ?? true : raw ?? true;
  if (typeof requested !== "boolean") {
    throw new TypeError("ordito graph: windowing.enabled must be a boolean");
  }
  const overscan = finiteOption(object?.overscan ?? options.overscan ?? 0, "windowing overscan");
  return { enabled: mode === "interactive" && requested, overscan };
}

let nextGraphSvgId = 0;

function findNode(root: SVGSVGElement | null, id: GraphId): SVGGElement | null {
  if (root === null) return null;
  for (const candidate of Array.from(root.querySelectorAll<SVGGElement>("[data-node-id]"))) {
    if (candidate.getAttribute("data-node-id") === id) return candidate;
  }
  return null;
}

/**
 * Create a reactive SVG graph template. The returned value can be mounted with
 * core's `mount`; use {@link createGraphSvg} for a mountable lifecycle handle.
 */
export function graphSvg<N = unknown, E = N>(
  source: GraphSvgSource<N, E>,
  options: GraphSvgOptions = {},
): GraphSvgTemplate<N, E> {
  const mode = resolveMode(options.mode);
  const windowing = resolveWindowing(mode, options);
  const pointerEnabled = mode === "interactive" && options.panZoom !== false;
  const keyboardEnabled = mode === "interactive" && (options.keyboard ?? options.panZoom ?? true);
  const panStep = finiteOption(options.panStep ?? 40, "keyboard pan step");
  const zoomStep = finiteOption(options.zoomStep ?? 1.2, "zoom step", false);
  const width = options.width ?? 600;
  const height = options.height ?? 400;
  const responsive = options.responsive ?? true;
  if (typeof responsive !== "boolean") {
    throw new TypeError("ordito graph: SVG responsive must be a boolean");
  }
  const edgeSeparation = finiteOption(options.edgeSeparation ?? 18, "edge separation");
  const edgeLabelOffset = finiteOption(options.edgeLabelOffset ?? 10, "edge label offset");
  const viewBoxValue = options.viewBox ?? `0 0 ${width} ${height}`;
  const viewBox = parseGraphViewBox(options.viewBox, width, height);
  const scope = effectScope();
  let graph: Graph<N, E>;
  try {
    graph = scope.run(() => isGraph<N, E>(source) ? source : createGraph<N, E>(source));
  } catch (error) {
    scope.dispose();
    throw error;
  }

  const focused = signal<GraphId | null>(null);
  const idBase = `ordito-graph-${++nextGraphSvgId}`;
  const titleId = options.titleId || `${idBase}-title`;
  const descriptionId = options.descriptionId || `${idBase}-description`;
  const instructionsId = options.instructionsId || `${idBase}-instructions`;
  const textEquivalentId = options.textEquivalentId || `${idBase}-text`;
  const arrowMarkerId = `${idBase}-arrow`;
  const labelledBy = options.ariaLabelledBy || (options.ariaLabel ? undefined : titleId);
  const describedBy = [
    options.ariaDescribedBy,
    descriptionId,
    instructionsId,
    mode === "static" ? textEquivalentId : undefined,
  ].filter((id): id is string => Boolean(id)).join(" ");
  const defaultInstructions = mode === "interactive"
    ? keyboardEnabled
      ? "Use Tab to enter the graph, arrow keys to move between nodes, Enter or Space to select, and Escape to clear selection. Shift+arrow keys pan, + or - zooms, and 0 resets the viewport."
      : "Use Tab to enter the graph, arrow keys to move between nodes, Enter or Space to select, and Escape to clear selection."
    : "Read-only graph. The textual description lists nodes, edges, labels, and statuses.";
  const title = computed(() => valueText(options.title, "Graph"));
  const description = computed(() => valueText(options.description));
  const instructions = computed(() => valueText(options.instructions, defaultInstructions));
  const textEquivalent = computed(() => snapshotText(graph.snapshot()));
  const nodesById = computed(() => new Map(graph.nodes().map((node) => [node.id, node] as const)));
  const edgesById = computed(() => new Map(graph.edges().map((edge) => [edge.id, edge] as const)));
  const nodeItems = computed(() => {
    const nodes = graph.nodes();
    if (!windowing.enabled) return nodes.slice();
    const rect = visibleGraphRect(graph.viewport(), viewBox, windowing.overscan);
    return nodes.filter((node) => graphNodeIntersectsRect(node, rect));
  });
  const edgeGeometries = computed(() => graphEdgeGeometries(graph.edges(), nodesById(), {
    separation: edgeSeparation,
    labelOffset: edgeLabelOffset,
  }));
  const edgeItems = computed(() => {
    const snapshot = graph.snapshot();
    if (!windowing.enabled) return snapshot.edges.slice();
    const rect = visibleGraphRect(graph.viewport(), viewBox, windowing.overscan);
    const geometries = edgeGeometries();
    return snapshot.edges.filter((edge) => {
      const geometry = geometries.get(edge.id);
      return geometry !== undefined && graphEdgeGeometryIntersectsRect(geometry, rect);
    });
  });
  const edgeLabelLayouts = computed(() => placeGraphEdgeLabels(
    edgeItems(),
    edgeGeometries(),
    windowing.enabled ? nodeItems() : graph.nodes(),
    (edge) => ({
      label: displayEdgeLabel(edge),
      status: statusCue(displayStatus(edge)),
    }),
  ));
  const viewportTransform = computed(() => {
    const current = graph.viewport();
    return `translate(${current.x} ${current.y}) scale(${current.scale})`;
  });
  const rootStyle = responsive
    ? "display:block;width:100%;height:auto"
    : `display:block;width:${width}px;height:${height}px;max-width:none`;
  // Preserve WP2's single roving node tab stop. The root becomes a tab stop
  // only for an empty window, where it provides keyboard pan/zoom access.
  const rootTabIndex = computed(() => keyboardEnabled && nodeItems().length === 0 ? "0" : undefined);
  let rootElement: SVGSVGElement | null = null;
  let disposed = false;

  function focusNode(id: GraphId): boolean {
    if (mode !== "interactive" || disposed) return false;
    const target = findNode(rootElement, id);
    if (target === null) return false;
    focused.set(id);
    const focusTarget = target as SVGGElement & { focus?: () => void };
    if (typeof focusTarget.focus === "function") focusTarget.focus();
    return true;
  }

  function moveFocus(id: GraphId, delta: number): void {
    const nodes = nodeItems();
    const index = nodes.findIndex((node) => node.id === id);
    if (index < 0 || nodes.length === 0) return;
    const next = nodes[(index + delta + nodes.length) % nodes.length];
    if (next !== undefined) focusNode(next.id);
  }

  function hitTest(
    pointOrX: GraphPoint | number,
    spaceOrY?: GraphCoordinateSpace | GraphHitTestOptions<N> | number,
    numericSpace?: GraphCoordinateSpace,
  ): GraphNode<N> | null {
    if (disposed) return null;
    const supplied = typeof pointOrX !== "number" && spaceOrY !== null && typeof spaceOrY === "object"
      ? spaceOrY
      : undefined;
    const inputPoint = typeof pointOrX === "number"
      ? { x: pointOrX, y: spaceOrY as number }
      : pointOrX;
    const space = (supplied?.space ??
      (typeof pointOrX === "number" ? numericSpace : typeof spaceOrY === "string" ? spaceOrY : "screen")) ?? "screen";
    const candidates = windowing.enabled ? nodeItems.peek() : supplied?.nodes;
    const visibleIds = supplied?.visibleIds;
    return graph.hitTest(inputPoint, {
      space,
      ...(candidates !== undefined ? { nodes: candidates } : {}),
      ...(visibleIds !== undefined ? { visibleIds } : {}),
    });
  }

  function renderNode(id: GraphId): TemplateResult {
    const record = computed(() => nodesById().get(id));
    const x = computed(() => String(record()?.x ?? 0));
    const y = computed(() => String(record()?.y ?? 0));
    const nodeWidth = computed(() => String(record()?.width ?? 142));
    const nodeHeight = computed(() => String(record()?.height ?? 76));
    const labelX = computed(() => String((record()?.x ?? 0) + 12));
    const labelY = computed(() => String((record()?.y ?? 0) + 24));
    const statusY = computed(() => String((record()?.y ?? 0) + (record()?.height ?? 76) - 12));
    const label = computed(() => {
      const node = record();
      return node === undefined ? id : displayLabel(node);
    });
    const status = computed(() => {
      const node = record();
      return node === undefined ? "" : displayStatus(node);
    });
    const statusText = computed(() => statusCue(status()));
    const accessibleName = computed(() => {
      const node = record();
      return node === undefined ? `Node ${id}` : nodeAccessibleName(node);
    });
    const selected = computed(() => String(graph.selected() === id));
    const tabIndex = computed(() => {
      const nodes = nodeItems();
      if (nodes.length === 0) return "-1";
      const focusId = focused();
      const selectedId = graph.selected();
      const activeId = focusId !== null && nodes.some((node) => node.id === focusId)
        ? focusId
        : selectedId !== null && nodes.some((node) => node.id === selectedId)
          ? selectedId
          : nodes[0]!.id;
      return activeId === id ? "0" : "-1";
    });

    return svgPart`<g
      class="ordito-graph-node"
      data-node-id=${id}
      data-status=${status}
      data-selected=${mode === "interactive" ? selected : undefined}
      role=${mode === "interactive" ? "button" : undefined}
      aria-label=${mode === "interactive" ? accessibleName : undefined}
      aria-pressed=${mode === "interactive" ? selected : undefined}
      aria-hidden=${mode === "static" ? "true" : undefined}
      tabindex=${mode === "interactive" ? tabIndex : undefined}
      onfocus=${mode === "interactive" ? () => { focused.set(id); } : undefined}
      onkeydown=${mode === "interactive" ? (event: KeyboardEvent) => {
        if (
          event.key === "Enter" ||
          event.key === " " ||
          event.key === "Space" ||
          event.key === "Spacebar" ||
          event.code === "Space"
        ) {
          event.preventDefault();
          focusNode(id);
          graph.select(id);
        } else if (event.key === "Escape" || event.key === "Esc") {
          event.preventDefault();
          event.stopPropagation();
          graph.select(null);
        } else if (!event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowDown")) {
          event.preventDefault();
          moveFocus(id, 1);
        } else if (!event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowUp")) {
          event.preventDefault();
          moveFocus(id, -1);
        } else if (event.key === "Home") {
          event.preventDefault();
          const first = nodeItems()[0];
          if (first !== undefined) focusNode(first.id);
        } else if (event.key === "End") {
          event.preventDefault();
          const nodes = nodeItems();
          const last = nodes[nodes.length - 1];
          if (last !== undefined) focusNode(last.id);
        }
      } : undefined}
      onclick=${mode === "interactive" ? () => {
        focusNode(id);
        graph.select(id);
      } : undefined}
    >
      <rect class="ordito-graph-node-rect" x=${x} y=${y} width=${nodeWidth} height=${nodeHeight} rx="5" fill="white" stroke="currentColor" stroke-width="1"></rect>
      <text class="ordito-graph-node-label" x=${labelX} y=${labelY} fill="currentColor">${label}</text>
      <text class="ordito-graph-node-status" x=${labelX} y=${statusY} fill="currentColor">${statusText}</text>
    </g>`;
  }

  function renderEdge(id: GraphId): TemplateResult {
    const record = computed(() => edgesById().get(id));
    const geometry = computed<EdgeGeometry>(() => {
      const edge = record();
      return edge === undefined
        ? { path: "", labelX: 0, labelY: 0, start: null, end: null }
        : edgeGeometries().get(id) ?? { path: "", labelX: 0, labelY: 0, start: null, end: null };
    });
    const layout = computed(() => edgeLabelLayouts().get(id));
    const path = computed(() => geometry().path);
    const labelX = computed(() => String(layout()?.labelX ?? geometry().labelX));
    const labelY = computed(() => String(layout()?.labelY ?? geometry().labelY));
    const statusX = computed(() => String(layout()?.statusX ?? layout()?.labelX ?? geometry().labelX));
    const statusY = computed(() => String(layout()?.statusY ?? geometry().labelY + 14));
    const labelVisible = computed(() => layout()?.visible ?? true);
    const labelVisibilityAttribute = computed(() => labelVisible() ? "true" : "false");
    const labelDisplay = computed(() => labelVisible() ? undefined : "none");
    const label = computed(() => {
      const edge = record();
      return edge === undefined ? "" : displayEdgeLabel(edge);
    });
    const status = computed(() => {
      const edge = record();
      return edge === undefined ? "" : displayStatus(edge);
    });
    const statusText = computed(() => statusCue(status()));

    return svgPart`<g class="ordito-graph-edge" data-edge-id=${id} data-status=${status} data-label-visible=${labelVisibilityAttribute} aria-hidden="true">
      <path class="ordito-graph-edge-path" d=${path} fill="none" stroke="currentColor" stroke-width="1.5" marker-end=${`url(#${arrowMarkerId})`}></path>
      <text class="ordito-graph-edge-label" x=${labelX} y=${labelY} text-anchor="middle" fill="currentColor" font-size="12" font-family="system-ui, sans-serif" font-weight="500" paint-order="stroke" stroke="white" stroke-width="3" stroke-linejoin="round" display=${labelDisplay}>${label}</text>
      <text class="ordito-graph-edge-status" x=${statusX} y=${statusY} text-anchor="middle" fill="currentColor" font-size="12" font-family="system-ui, sans-serif" font-weight="500" paint-order="stroke" stroke="white" stroke-width="3" stroke-linejoin="round" display=${labelDisplay}>${statusText}</text>
    </g>`;
  }

  let template: TemplateResult;
  try {
    const edgeList = keyed(edgeItems, { key: (edge) => edge.id }, (edge) => renderEdge(edge.id));
    scope.onDispose(() => edgeList.dispose());
    const nodeList = keyed(nodeItems, { key: (node) => node.id }, (node) => renderNode(node.id));
    scope.onDispose(() => nodeList.dispose());
    const textEquivalentPart = mode === "static"
      ? svgPart`<desc id=${textEquivalentId} data-graph-text-equivalent="true">${textEquivalent}</desc>`
      : "";
    if (textEquivalentPart !== "") scope.onDispose(() => textEquivalentPart.dispose());

    template = svgRoot`<svg
      xmlns=${GRAPH_SVG_NAMESPACE}
      class=${options.class ?? "ordito-graph-svg"}
      viewBox=${viewBoxValue}
      width=${width}
      height=${height}
      style=${rootStyle}
      role=${mode === "interactive" ? "group" : "img"}
      aria-labelledby=${labelledBy}
      aria-label=${options.ariaLabel || "Graph"}
      aria-describedby=${describedBy}
      tabindex=${rootTabIndex}
      data-graph-mode=${mode}
      data-graph-windowing=${windowing.enabled ? "true" : "false"}
      data-graph-overscan=${windowing.enabled ? String(windowing.overscan) : undefined}
      data-graph-pan-zoom=${pointerEnabled ? "true" : "false"}
      data-graph-responsive=${responsive ? "true" : "false"}
    >
      <title id=${titleId}>${title}</title>
      <desc id=${descriptionId}>${description}</desc>
      <desc id=${instructionsId}>${instructions}</desc>
      <defs>
        <marker id=${arrowMarkerId} data-graph-arrowhead="true" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M0 0 L10 5 L0 10 Z" fill="context-stroke" stroke="none"></path>
        </marker>
      </defs>
      <g class="ordito-graph-viewport" data-graph-viewport="true" transform=${viewportTransform}>
        <g class="ordito-graph-edges" aria-hidden="true">${edgeList}</g>
        <g class="ordito-graph-nodes">${nodeList}</g>
      </g>
      ${textEquivalentPart}
    </svg>`;
  } catch (error) {
    scope.dispose();
    throw error;
  }

  const element = template.fragment.firstElementChild as SVGSVGElement | null;
  if (
    element === null ||
    element.namespaceURI !== GRAPH_SVG_NAMESPACE ||
    element.localName !== "svg"
  ) {
    scope.dispose();
    throw new Error("ordito graph: SVG view did not produce an SVG root element");
  }
  rootElement = element;

  try {
    if (mode === "interactive" && (pointerEnabled || keyboardEnabled)) {
      const removeInteraction = attachGraphSvgInteraction(element, graph, {
        panZoom: pointerEnabled,
        keyboard: keyboardEnabled,
        panStep,
        zoomStep,
        viewBox,
        hitTest,
      });
      scope.onDispose(removeInteraction);
    }

    if (mode === "interactive") {
      const focusFallback = effect(() => {
        const nodes = nodeItems();
        const hoveredId = graph.hovered();
        if (hoveredId !== null && !nodes.some((node) => node.id === hoveredId)) {
          graph.hover(null);
        }
        const focusId = focused();
        if (focusId === null || nodes.some((node) => node.id === focusId)) return;
        const next = nodes[0];
        focused.set(next?.id ?? null);
        if (next === undefined) {
          if (rootElement?.isConnected) {
            (rootElement as SVGSVGElement & { focus?: () => void }).focus?.();
          }
          return;
        }
        const focusRendered = (): boolean => {
          if (disposed || focused.peek() !== next.id) return true;
          const target = findNode(rootElement, next.id);
          if (target === null) return false;
          (target as SVGGElement & { focus?: () => void }).focus?.();
          return true;
        };
        // keyed() normally reconciles before this effect. The microtask is a
        // deterministic fallback for hosts that flush in the opposite order.
        if (!focusRendered()) queueMicrotask(focusRendered);
      });
      scope.onDispose(() => focusFallback.dispose());
    }
  } catch (error) {
    scope.dispose();
    throw error;
  }
  scope.onDispose(() => template.dispose());

  const templateView: GraphSvgTemplate<N, E> = {
    fragment: template.fragment,
    element,
    svg: element,
    graph,
    mode,
    windowing: windowing.enabled,
    visibleNodes: nodeItems,
    visibleEdges: edgeItems,
    focusNode,
    hitTest,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      scope.dispose();
    },
    get disposed(): boolean {
      return disposed;
    },
  };

  getCurrentScope()?.onDispose(() => templateView.dispose());
  return templateView;
}

/** Create a mountable graph SVG lifecycle handle. */
export function createGraphSvg<N = unknown, E = N>(
  source: GraphSvgSource<N, E>,
  options: GraphSvgOptions = {},
): GraphSvgView<N, E> {
  const template = graphSvg(source, options);
  const initialNodes = [...template.fragment.childNodes];
  let mounted = false;
  let disposed = false;
  const view: GraphSvgView<N, E> = {
    fragment: template.fragment,
    element: template.element,
    svg: template.svg,
    graph: template.graph,
    mode: template.mode,
    windowing: template.windowing,
    visibleNodes: template.visibleNodes,
    visibleEdges: template.visibleEdges,
    focusNode: template.focusNode,
    hitTest: template.hitTest,
    mount(parent: Element): GraphSvgView<N, E> {
      if (disposed || template.disposed) {
        throw new Error("ordito graph: cannot mount a disposed SVG view");
      }
      if (mounted) return view;
      if (parent === null || typeof parent.appendChild !== "function") {
        throw new TypeError("ordito graph: SVG mount parent must be an Element");
      }
      mountTemplate(template, parent);
      mounted = true;
      return view;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      template.dispose();
      for (const node of initialNodes) {
        if (node.parentNode !== null) node.parentNode.removeChild(node);
      }
      if (template.element.parentNode !== null) {
        template.element.parentNode.removeChild(template.element);
      }
    },
    get disposed(): boolean {
      return disposed || template.disposed;
    },
  };

  getCurrentScope()?.onDispose(() => view.dispose());
  return view;
}

/** Create and mount a graph SVG view, returning its lifecycle handle. */
export function mountGraphSvg<N = unknown, E = N>(
  source: GraphSvgSource<N, E>,
  parent: Element,
  options: GraphSvgOptions = {},
): GraphSvgView<N, E> {
  const view = createGraphSvg(source, options);
  try {
    return view.mount(parent);
  } catch (error) {
    view.dispose();
    throw error;
  }
}
