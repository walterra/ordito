import type { Computed, Signal } from "@orditojs/core";

/** Stable identifier for a node or edge. */
export type GraphId = string;

/** A point in either world (layout) or screen (viewport) coordinates. */
export interface GraphPoint {
  readonly x: number;
  readonly y: number;
}

/** The renderer-neutral viewport transform: screen = world * scale + x/y. */
export interface GraphViewport extends GraphPoint {
  readonly scale: number;
}

/** Coordinate space accepted by {@link Graph.hitTest}. */
export type GraphCoordinateSpace = "screen" | "world";

/** A retained node. Positions and dimensions are supplied by the application. */
export interface GraphNode<M = unknown> extends GraphPoint {
  readonly id: GraphId;
  readonly width: number;
  readonly height: number;
  readonly label?: unknown;
  readonly status?: string;
  readonly metadata?: M;
}

/** Node data accepted by the graph model; dimensions have defaults. */
export interface GraphNodeInput<M = unknown> extends GraphPoint {
  readonly id: GraphId;
  readonly width?: number;
  readonly height?: number;
  readonly label?: unknown;
  readonly status?: string;
  readonly metadata?: M;
}

/** A retained directed edge. */
export interface GraphEdge<M = unknown> {
  readonly id: GraphId;
  readonly from: GraphId;
  readonly to: GraphId;
  /**
   * Optional explicit SVG path. When supplied, the path is preserved verbatim.
   * When omitted, the SVG view infers a boundary-to-boundary route; parallel
   * and opposite-direction edges, and self-loops, are separated deterministically.
   */
  readonly path?: string;
  /** Optional application-supplied intermediate world points for a routed edge. */
  readonly waypoints?: readonly GraphPoint[];
  /** Optional world-space center for the edge label/status group. */
  readonly labelPosition?: GraphPoint;
  /** Optional world-space offset from the automatic edge-label anchor. */
  readonly labelOffset?: GraphPoint;
  /** Hide the edge label and status text when false. Defaults to true. */
  readonly labelVisible?: boolean;
  readonly label?: unknown;
  readonly status?: string;
  readonly metadata?: M;
}

/**
 * Edge data accepted by the graph model. If `id` is omitted, a stable id is
 * inferred from the source and target ids (`from->to`).
 */
export interface GraphEdgeInput<M = unknown> {
  readonly id?: GraphId;
  readonly from: GraphId;
  readonly to: GraphId;
  /** Optional explicit SVG path; endpoints are still validated by the model. */
  readonly path?: string;
  /** Optional application-supplied intermediate world points for a routed edge. */
  readonly waypoints?: readonly GraphPoint[];
  /** Optional world-space center for the edge label/status group. */
  readonly labelPosition?: GraphPoint;
  /** Optional world-space offset from the automatic edge-label anchor. */
  readonly labelOffset?: GraphPoint;
  /** Hide the edge label and status text when false. Defaults to true. */
  readonly labelVisible?: boolean;
  readonly label?: unknown;
  readonly status?: string;
  readonly metadata?: M;
}

/** An immutable-by-convention snapshot of the retained graph. */
export interface GraphSnapshot<N = unknown, E = N> {
  readonly nodes: readonly GraphNode<N>[];
  readonly edges: readonly GraphEdge<E>[];
}

/** Snapshot input; edges may be omitted for an empty edge collection. */
export interface GraphSnapshotInput<N = unknown, E = N> {
  readonly nodes: readonly GraphNodeInput<N>[];
  readonly edges?: readonly GraphEdgeInput<E>[];
}

/** A signal or computed value accepted as a reactive input. */
export type GraphReactive<T> = Signal<T> | Computed<T>;

/** A plain collection or a reactive collection. */
export type GraphCollection<T> = readonly T[] | GraphReactive<readonly T[]>;

/** A plain snapshot or a reactive snapshot. */
export type GraphSnapshotSource<N = unknown, E = N> =
  | GraphSnapshotInput<N, E>
  | GraphReactive<GraphSnapshotInput<N, E>>;

/** Inputs for {@link createGraph}. Collections and snapshot are alternatives. */
export interface GraphOptions<N = unknown, E = N> {
  /** A complete snapshot source. Cannot be combined with nodes/edges. */
  readonly snapshot?: GraphSnapshotSource<N, E>;
  /** Node collection, optionally reactive. */
  readonly nodes?: GraphCollection<GraphNodeInput<N>>;
  /** Edge collection, optionally reactive. */
  readonly edges?: GraphCollection<GraphEdgeInput<E>>;
  /** Initial viewport; omitted fields default to x=0, y=0, scale=1. */
  readonly viewport?: Partial<GraphViewport>;
}

/** The accepted factory input: options, a snapshot, or a reactive snapshot. */
export type GraphInit<N = unknown, E = N> =
  | GraphOptions<N, E>
  | GraphSnapshotSource<N, E>;

/** Optional coordinate-space and candidate selectors for {@link Graph.hitTest}. */
export interface GraphHitTestOptions<N = unknown> {
  /** Defaults to `screen`; `world` bypasses the viewport transform. */
  readonly space?: GraphCoordinateSpace;
  /** Restrict testing to these stable node ids. */
  readonly visibleIds?: ReadonlySet<GraphId>;
  /**
   * Optional candidate nodes, in hit-test priority order. Supplying this
   * avoids scanning off-window nodes in a large graph; later candidates win
   * overlaps just as they do for the complete snapshot.
   */
  readonly nodes?: readonly GraphNode<N>[];
}

/**
 * Renderer-neutral retained graph model. All collections are computed views
 * over one snapshot signal; writes reconcile by stable ids rather than
 * remounting or replacing retained ids.
 */
export interface Graph<N = unknown, E = N> {
  /** Current normalized snapshot. */
  readonly snapshot: Computed<GraphSnapshot<N, E>>;
  /** Current nodes, in snapshot order. */
  readonly nodes: Computed<readonly GraphNode<N>[]>;
  /** Current edges, in snapshot order. */
  readonly edges: Computed<readonly GraphEdge<E>[]>;
  /** Selected node id, or null. `selectedId` is an alias of this signal. */
  readonly selected: Signal<GraphId | null>;
  /** Hovered node id, or null. `hoveredId` is an alias of this signal. */
  readonly hovered: Signal<GraphId | null>;
  /** Explicit-id alias of {@link Graph.selected}. */
  readonly selectedId: Signal<GraphId | null>;
  /** Explicit-id alias of {@link Graph.hovered}. */
  readonly hoveredId: Signal<GraphId | null>;
  /** Viewport signal shaped exactly as `{ x, y, scale }`. */
  readonly viewport: Signal<GraphViewport>;

  /** Look up a retained node or edge by stable id. */
  node(id: GraphId): GraphNode<N> | undefined;
  edge(id: GraphId): GraphEdge<E> | undefined;
  /** Replace/reconcile the complete snapshot. Invalid input is atomic. */
  setSnapshot(snapshot: GraphSnapshotInput<N, E>): void;
  /** Move one node in world coordinates, preserving its stable id. */
  setPosition(id: GraphId, position: GraphPoint): void;
  /** Numeric-argument form of {@link Graph.setPosition}. */
  setPosition(id: GraphId, x: number, y: number): void;
  /** Select a node id, or clear selection with null. Unknown ids clear it. */
  select(id: GraphId | null): void;
  /** Hover a node id, or clear hover with null. Unknown ids clear it. */
  hover(id: GraphId | null): void;
  /**
   * Hit-test node rectangles. Screen coordinates are converted through the
   * current viewport; world coordinates are used directly. Later nodes win
   * when rectangles overlap. Options can restrict stable ids or provide a
   * candidate array so a windowed view does not scan off-window nodes.
   */
  hitTest(point: GraphPoint, space?: GraphCoordinateSpace): GraphNode<N> | null;
  /** Options-object form of {@link Graph.hitTest}. */
  hitTest(point: GraphPoint, options: GraphHitTestOptions<N>): GraphNode<N> | null;
  /** Numeric-argument form of {@link Graph.hitTest}. */
  hitTest(x: number, y: number, space?: GraphCoordinateSpace): GraphNode<N> | null;
  /** Pan in screen pixels. */
  pan(dx: number, dy: number): void;
  /** Multiply scale, optionally preserving the world point under an anchor. */
  zoom(factor: number, anchor?: GraphPoint): void;
  /** Numeric-anchor form of {@link Graph.zoom}. */
  zoom(factor: number, x: number, y: number): void;
  /** Reset the viewport to `{ x: 0, y: 0, scale: 1 }`. */
  resetViewport(): void;
  /** Stop source subscriptions and scope-owned work. Idempotent. */
  dispose(): void;
  readonly disposed: boolean;
}
