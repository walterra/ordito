import {
  batch,
  computed,
  effectScope,
  getCurrentScope,
  signal,
  type Computed,
} from "@orditojs/core";
import {
  createViewport,
  panViewport,
  resetViewport as resetViewportSignal,
  zoomViewport,
} from "./viewport.ts";
import type {
  Graph,
  GraphCollection,
  GraphCoordinateSpace,
  GraphEdge,
  GraphEdgeInput,
  GraphHitTestOptions,
  GraphId,
  GraphInit,
  GraphNode,
  GraphNodeInput,
  GraphOptions,
  GraphPoint,
  GraphReactive,
  GraphSnapshot,
  GraphSnapshotInput,
  GraphSnapshotSource,
} from "./types.ts";

/** Default dimensions match the existing manual chart graph convention. */
export const DEFAULT_NODE_WIDTH = 142;
export const DEFAULT_NODE_HEIGHT = 76;

function isReactive<T>(value: unknown): value is GraphReactive<T> {
  return (
    typeof value === "function" &&
    typeof (value as { peek?: unknown }).peek === "function" &&
    typeof (value as { subscribe?: unknown }).subscribe === "function"
  );
}

function readCollection<T>(source: GraphCollection<T> | undefined): readonly T[] {
  if (source === undefined) return [];
  if (isReactive<readonly T[]>(source)) return source.peek();
  return source as readonly T[];
}

function currentCollection<T>(
  source: GraphCollection<T> | undefined,
  fallback: readonly T[],
): readonly T[] {
  return source !== undefined && isReactive<readonly T[]>(source)
    ? source.peek()
    : fallback;
}

function readSnapshot<N, E>(source: GraphSnapshotSource<N, E>): GraphSnapshotInput<N, E> {
  if (isReactive<GraphSnapshotInput<N, E>>(source)) return source.peek();
  return source as GraphSnapshotInput<N, E>;
}

function assertId(value: unknown, kind: string): asserts value is GraphId {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`ordito graph: ${kind} id must be a non-empty string`);
  }
}

function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`ordito graph: ${name} must be finite`);
  }
  return value;
}

function dimension(value: number | undefined, fallback: number, name: string): number {
  const result = finite(value ?? fallback, name);
  if (result < 0) {
    throw new RangeError(`ordito graph: ${name} must not be negative`);
  }
  return result;
}

function normalizePoint(value: GraphPoint | undefined, name: string): GraphPoint | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") {
    throw new TypeError(`ordito graph: ${name} must contain finite x and y values`);
  }
  return {
    x: finite(value.x, `${name} x`),
    y: finite(value.y, `${name} y`),
  };
}

function normalizeWaypoints(
  value: readonly GraphPoint[] | undefined,
  edgeId: string,
): readonly GraphPoint[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new TypeError(`ordito graph: edge ${edgeId} waypoints must be an array`);
  }
  return value.map((waypoint, index) => {
    const normalized = normalizePoint(waypoint, `edge ${edgeId} waypoint ${index}`);
    if (normalized === undefined) {
      throw new TypeError(`ordito graph: edge ${edgeId} waypoint ${index} must be a point`);
    }
    return normalized;
  });
}

function normalizeNode<M>(input: GraphNodeInput<M>): GraphNode<M> {
  assertId(input.id, "node");
  return {
    id: input.id,
    x: finite(input.x, `node ${input.id} x`),
    y: finite(input.y, `node ${input.id} y`),
    width: dimension(input.width, DEFAULT_NODE_WIDTH, `node ${input.id} width`),
    height: dimension(input.height, DEFAULT_NODE_HEIGHT, `node ${input.id} height`),
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };
}

function normalizeEdge<M>(
  input: GraphEdgeInput<M>,
  nodeIds: ReadonlySet<GraphId>,
): GraphEdge<M> {
  assertId(input.from, "edge source");
  assertId(input.to, "edge target");
  const id = input.id ?? `${input.from}->${input.to}`;
  assertId(id, "edge");
  if (
    input.path !== undefined &&
    (typeof input.path !== "string" || input.path.trim().length === 0)
  ) {
    throw new TypeError(`ordito graph: edge ${id} path must be a non-empty string`);
  }
  if (!nodeIds.has(input.from)) {
    throw new Error(`ordito graph: edge ${id} references unknown source node: ${input.from}`);
  }
  if (!nodeIds.has(input.to)) {
    throw new Error(`ordito graph: edge ${id} references unknown target node: ${input.to}`);
  }
  const waypoints = normalizeWaypoints(input.waypoints, id);
  const labelPosition = normalizePoint(input.labelPosition, `edge ${id} labelPosition`);
  const labelOffset = normalizePoint(input.labelOffset, `edge ${id} labelOffset`);
  if (input.labelVisible !== undefined && typeof input.labelVisible !== "boolean") {
    throw new TypeError(`ordito graph: edge ${id} labelVisible must be a boolean`);
  }
  return {
    id,
    from: input.from,
    to: input.to,
    ...(input.path !== undefined ? { path: input.path } : {}),
    ...(waypoints !== undefined ? { waypoints } : {}),
    ...(labelPosition !== undefined ? { labelPosition } : {}),
    ...(labelOffset !== undefined ? { labelOffset } : {}),
    ...(input.labelVisible !== undefined ? { labelVisible: input.labelVisible } : {}),
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };
}

function normalizeSnapshot<N, E>(
  input: GraphSnapshotInput<N, E>,
): GraphSnapshot<N, E> {
  if (input === null || typeof input !== "object" || !Array.isArray(input.nodes)) {
    throw new TypeError("ordito graph: snapshot nodes must be an array");
  }
  const nodeIds = new Set<GraphId>();
  const nodes = input.nodes.map((node) => {
    const normalized = normalizeNode<N>(node);
    if (nodeIds.has(normalized.id)) {
      throw new Error(`ordito graph: duplicate node id: ${normalized.id}`);
    }
    nodeIds.add(normalized.id);
    return normalized;
  });
  const edgeInput = input.edges ?? [];
  if (!Array.isArray(edgeInput)) {
    throw new TypeError("ordito graph: snapshot edges must be an array");
  }
  const edgeIds = new Set<GraphId>();
  const edges = edgeInput.map((edge) => {
    const normalized = normalizeEdge<E>(edge, nodeIds);
    if (edgeIds.has(normalized.id)) {
      throw new Error(`ordito graph: duplicate edge id: ${normalized.id}`);
    }
    edgeIds.add(normalized.id);
    return normalized;
  });
  return { nodes, edges };
}

function sameNode<N>(a: GraphNode<N>, b: GraphNode<N>): boolean {
  return (
    a.id === b.id &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    Object.is(a.label, b.label) &&
    a.status === b.status &&
    Object.is(a.metadata, b.metadata)
  );
}

function samePoint(a: GraphPoint | undefined, b: GraphPoint | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y);
}

function sameWaypoints(
  a: readonly GraphPoint[] | undefined,
  b: readonly GraphPoint[] | undefined,
): boolean {
  return a === b || (
    a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((point, index) => samePoint(point, b[index]))
  );
}

function sameEdge<E>(a: GraphEdge<E>, b: GraphEdge<E>): boolean {
  return (
    a.id === b.id &&
    a.from === b.from &&
    a.to === b.to &&
    a.path === b.path &&
    sameWaypoints(a.waypoints, b.waypoints) &&
    samePoint(a.labelPosition, b.labelPosition) &&
    samePoint(a.labelOffset, b.labelOffset) &&
    a.labelVisible === b.labelVisible &&
    Object.is(a.label, b.label) &&
    a.status === b.status &&
    Object.is(a.metadata, b.metadata)
  );
}

function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Reconcile a normalized snapshot with the previous one. Unchanged records
 * retain their object identity; changed records are replaced immutably so
 * computed consumers are invalidated correctly.
 */
function reconcile<N, E>(
  previous: GraphSnapshot<N, E>,
  input: GraphSnapshotInput<N, E>,
): GraphSnapshot<N, E> {
  const normalized = normalizeSnapshot(input);
  const previousNodes = new Map(previous.nodes.map((node) => [node.id, node]));
  const previousEdges = new Map(previous.edges.map((edge) => [edge.id, edge]));
  const nodes = normalized.nodes.map((node) => {
    const old = previousNodes.get(node.id);
    return old !== undefined && sameNode(old, node) ? old : node;
  });
  const edges = normalized.edges.map((edge) => {
    const old = previousEdges.get(edge.id);
    return old !== undefined && sameEdge(old, edge) ? old : edge;
  });
  if (sameArray(previous.nodes, nodes) && sameArray(previous.edges, edges)) {
    return previous;
  }
  return { nodes, edges };
}

function point(value: GraphPoint | number, y?: number): GraphPoint {
  const result = typeof value === "number" ? { x: value, y: y as number } : value;
  if (result === null || typeof result !== "object") {
    throw new TypeError("ordito graph: point must contain finite x and y values");
  }
  finite(result.x, "point x");
  finite(result.y, "point y");
  return result;
}

function coordinateSpace(
  value: GraphCoordinateSpace | GraphHitTestOptions<unknown> | number | undefined,
  fallback?: GraphCoordinateSpace,
): GraphCoordinateSpace {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object") return value.space ?? "screen";
  return fallback ?? "screen";
}

/**
 * Create a renderer-neutral, layout-agnostic retained graph.
 *
 * `createGraph({ nodes, edges })` accepts plain arrays, signals, or computeds.
 * `createGraph(snapshot)` and `createGraph({ snapshot })` accept a complete
 * snapshot source. A reactive source is subscribed for the graph lifetime;
 * disposal removes that subscription and is also wired to the current core
 * effect scope when one exists.
 */
export function createGraph<N = unknown, E = N>(
  init: GraphInit<N, E> = {},
): Graph<N, E> {
  const options: GraphOptions<N, E> = isReactive<GraphSnapshotInput<N, E>>(init)
    ? { snapshot: init }
    : (init as GraphOptions<N, E>);
  if (options === null || typeof options !== "object") {
    throw new TypeError("ordito graph: createGraph expects an options or snapshot object");
  }
  if (options.snapshot !== undefined && (options.nodes !== undefined || options.edges !== undefined)) {
    throw new Error("ordito graph: snapshot cannot be combined with nodes/edges inputs");
  }

  const scope = effectScope();
  const selected = signal<GraphId | null>(null);
  const hovered = signal<GraphId | null>(null);
  const viewport = createViewport(options.viewport);
  let disposed = false;
  let rawNodes: readonly GraphNodeInput<N>[] = [];
  let rawEdges: readonly GraphEdgeInput<E>[] = [];
  let current: GraphSnapshot<N, E> = { nodes: [], edges: [] };

  const snapshotSource = options.snapshot;
  const nodesSource = snapshotSource === undefined ? options.nodes : undefined;
  const edgesSource = snapshotSource === undefined ? options.edges : undefined;

  if (snapshotSource !== undefined) {
    current = reconcile(current, readSnapshot(snapshotSource));
  } else {
    rawNodes = readCollection<GraphNodeInput<N>>(nodesSource);
    rawEdges = readCollection<GraphEdgeInput<E>>(edgesSource);
    current = reconcile(current, { nodes: rawNodes, edges: rawEdges });
  }

  const state = signal<GraphSnapshot<N, E>>(current);
  const snapshot: Computed<GraphSnapshot<N, E>> = computed(() => state());
  const nodes: Computed<readonly GraphNode<N>[]> = computed(() => snapshot().nodes);
  const edges: Computed<readonly GraphEdge<E>[]> = computed(() => snapshot().edges);

  function commit(next: GraphSnapshot<N, E>): void {
    if (next === current) return;
    const selectedId = selected.peek();
    const hoveredId = hovered.peek();
    const nextSelected =
      selectedId !== null && !next.nodes.some((node) => node.id === selectedId) ? null : selectedId;
    const nextHovered =
      hoveredId !== null && !next.nodes.some((node) => node.id === hoveredId) ? null : hoveredId;
    batch(() => {
      current = next;
      state.set(next);
      if (nextSelected !== selectedId) selected.set(null);
      if (nextHovered !== hoveredId) hovered.set(null);
    });
  }

  function applySnapshot(input: GraphSnapshotInput<N, E>, updateRaw = true): void {
    if (disposed) return;
    const next = reconcile(current, input);
    if (updateRaw) {
      rawNodes = input.nodes;
      rawEdges = input.edges ?? [];
    }
    commit(next);
  }

  function setSnapshot(input: GraphSnapshotInput<N, E>): void {
    applySnapshot(input);
  }

  function setPosition(id: GraphId, positionOrX: GraphPoint | number, y?: number): void {
    if (disposed) return;
    const nextPoint = point(positionOrX, y);
    const index = current.nodes.findIndex((node) => node.id === id);
    if (index < 0) {
      throw new Error(`ordito graph: cannot position unknown node id: ${id}`);
    }
    const nextNodes = current.nodes.map((node, nodeIndex) =>
      nodeIndex === index ? { ...node, x: nextPoint.x, y: nextPoint.y } : node,
    );
    applySnapshot({ nodes: nextNodes, edges: current.edges });
  }

  function select(id: GraphId | null): void {
    if (disposed) return;
    selected.set(id !== null && current.nodes.some((node) => node.id === id) ? id : null);
  }

  function hover(id: GraphId | null): void {
    if (disposed) return;
    hovered.set(id !== null && current.nodes.some((node) => node.id === id) ? id : null);
  }

  function node(id: GraphId): GraphNode<N> | undefined {
    return snapshot().nodes.find((candidate) => candidate.id === id);
  }

  function edge(id: GraphId): GraphEdge<E> | undefined {
    return snapshot().edges.find((candidate) => candidate.id === id);
  }

  function hitTest(
    pointOrX: GraphPoint | number,
    spaceOrY?: GraphCoordinateSpace | GraphHitTestOptions<N> | number,
    numericSpace?: GraphCoordinateSpace,
  ): GraphNode<N> | null {
    const inputPoint = point(
      pointOrX,
      typeof pointOrX === "number" ? (spaceOrY as number) : undefined,
    );
    const options = typeof pointOrX !== "number" && spaceOrY !== null && typeof spaceOrY === "object"
      ? spaceOrY
      : undefined;
    const space = coordinateSpace(
      typeof pointOrX === "number" ? numericSpace : spaceOrY,
    );
    const currentViewport = viewport.peek();
    if (!Number.isFinite(currentViewport.scale) || currentViewport.scale <= 0) {
      throw new RangeError("ordito graph: viewport scale must be finite and greater than zero");
    }
    const world =
      space === "world"
        ? inputPoint
        : {
            x: (inputPoint.x - currentViewport.x) / currentViewport.scale,
            y: (inputPoint.y - currentViewport.y) / currentViewport.scale,
          };
    const candidates = options?.nodes ?? current.nodes;
    const visibleIds = options?.visibleIds;
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const candidate = candidates[index]!;
      if (visibleIds !== undefined && !visibleIds.has(candidate.id)) continue;
      if (
        world.x >= candidate.x &&
        world.x <= candidate.x + candidate.width &&
        world.y >= candidate.y &&
        world.y <= candidate.y + candidate.height
      ) {
        return candidate;
      }
    }
    return null;
  }

  function pan(dx: number, dy: number): void {
    if (disposed) return;
    panViewport(viewport, dx, dy);
  }

  function zoom(factor: number, anchorOrX?: GraphPoint | number, y?: number): void {
    if (disposed) return;
    const anchor =
      typeof anchorOrX === "number"
        ? point(anchorOrX, y)
        : anchorOrX === undefined
          ? { x: 0, y: 0 }
          : point(anchorOrX);
    zoomViewport(viewport, factor, anchor);
  }

  function resetViewport(): void {
    if (disposed) return;
    resetViewportSignal(viewport);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    scope.dispose();
  }

  function watch<T>(source: GraphCollection<T> | GraphSnapshotSource<N, E> | undefined, listener: () => void): void {
    if (source === undefined || !isReactive<unknown>(source)) return;
    const off = source.subscribe(listener);
    scope.onDispose(off);
  }

  if (snapshotSource !== undefined) {
    watch(snapshotSource, () => {
      if (disposed) return;
      applySnapshot(readSnapshot(snapshotSource), false);
    });
  } else {
    watch(nodesSource, () => {
      if (disposed) return;
      const nextNodes = currentCollection(nodesSource, rawNodes);
      const nextEdges = currentCollection(edgesSource, rawEdges);
      applySnapshot({ nodes: nextNodes, edges: nextEdges });
    });
    watch(edgesSource, () => {
      if (disposed) return;
      const nextNodes = currentCollection(nodesSource, rawNodes);
      const nextEdges = currentCollection(edgesSource, rawEdges);
      applySnapshot({ nodes: nextNodes, edges: nextEdges });
    });
  }

  getCurrentScope()?.onDispose(dispose);

  return {
    snapshot,
    nodes,
    edges,
    selected,
    hovered,
    selectedId: selected,
    hoveredId: hovered,
    viewport,
    node,
    edge,
    setSnapshot,
    setPosition,
    select,
    hover,
    hitTest,
    pan,
    zoom,
    resetViewport,
    dispose,
    get disposed() {
      return disposed;
    },
  };
}
