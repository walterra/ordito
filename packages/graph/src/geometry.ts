import type {
  GraphEdge,
  GraphId,
  GraphNode,
  GraphPoint,
  GraphViewport,
} from "./types.ts";

/** The four numeric components of an SVG viewBox. */
export interface GraphViewBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** An axis-aligned rectangle in world coordinates. */
export interface GraphRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`ordito graph: ${name} must be finite`);
  }
  return value;
}

/** Parse and validate the numeric viewBox used for culling and pointer mapping. */
export function parseGraphViewBox(
  value: string | undefined,
  width: number,
  height: number,
): GraphViewBox {
  finite(width, "SVG width");
  finite(height, "SVG height");
  if (width < 0 || height < 0) {
    throw new RangeError("ordito graph: SVG width and height must not be negative");
  }
  if (value === undefined) return { x: 0, y: 0, width, height };
  const parts = value.trim().split(/[\s,]+/).filter((part) => part.length > 0);
  if (parts.length !== 4) {
    throw new RangeError("ordito graph: viewBox must contain four numbers");
  }
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((part) => !Number.isFinite(part))) {
    throw new RangeError("ordito graph: viewBox must contain four finite numbers");
  }
  const [x, y, viewBoxWidth, viewBoxHeight] = numbers as [number, number, number, number];
  if (viewBoxWidth < 0 || viewBoxHeight < 0) {
    throw new RangeError("ordito graph: viewBox width and height must not be negative");
  }
  return { x, y, width: viewBoxWidth, height: viewBoxHeight };
}

/**
 * Convert the SVG viewBox into a world-space rectangle. `overscan` is a
 * screen-pixel band on every side; zoom therefore changes its world size.
 */
export function visibleGraphRect(
  viewport: GraphViewport,
  viewBox: GraphViewBox,
  overscan = 0,
): GraphRect {
  finite(overscan, "windowing overscan");
  if (overscan < 0) {
    throw new RangeError("ordito graph: windowing overscan must not be negative");
  }
  if (!Number.isFinite(viewport.scale) || viewport.scale <= 0) {
    throw new RangeError("ordito graph: viewport scale must be finite and greater than zero");
  }
  finite(viewport.x, "viewport x");
  finite(viewport.y, "viewport y");
  const band = overscan / viewport.scale;
  return {
    left: (viewBox.x - viewport.x) / viewport.scale - band,
    top: (viewBox.y - viewport.y) / viewport.scale - band,
    right: (viewBox.x + viewBox.width - viewport.x) / viewport.scale + band,
    bottom: (viewBox.y + viewBox.height - viewport.y) / viewport.scale + band,
  };
}

export function graphNodeIntersectsRect(
  node: GraphNode<unknown>,
  rect: GraphRect,
): boolean {
  return (
    node.x <= rect.right &&
    node.x + node.width >= rect.left &&
    node.y <= rect.bottom &&
    node.y + node.height >= rect.top
  );
}

export function center(node: GraphNode<unknown>): GraphPoint {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

/** Intersect the ray from a node center toward another point with its rectangle boundary. */
export function boundaryPoint(node: GraphNode<unknown>, toward: GraphPoint): GraphPoint {
  const c = center(node);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const scaleX = dx === 0 ? Number.POSITIVE_INFINITY : node.width / 2 / Math.abs(dx);
  const scaleY = dy === 0 ? Number.POSITIVE_INFINITY : node.height / 2 / Math.abs(dy);
  const scale = Math.min(scaleX, scaleY);
  if (!Number.isFinite(scale)) return c;
  return { x: c.x + dx * scale, y: c.y + dy * scale };
}

export interface EdgeGeometry {
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
  /** Inferred endpoints, or centers for an explicit path when endpoints are known. */
  readonly start: GraphPoint | null;
  readonly end: GraphPoint | null;
  /** Unit tangent at the automatic label anchor, when it can be determined. */
  readonly tangent?: GraphPoint;
  /** Exact polyline segments for straight/waypoint routes; curves use bounds. */
  readonly polyline?: readonly GraphPoint[];
}

/** Deterministic routing controls used by the SVG view. */
export interface GraphEdgeGeometryOptions {
  /** World-unit spacing between lanes for edges sharing a node pair. Defaults to 18. */
  readonly separation?: number;
  /** Default world-unit distance from a route to its label anchor. Defaults to 10. */
  readonly labelOffset?: number;
}

function routeNumber(value: number): string {
  // Do not round away small lane offsets: distinct positive separations must
  // remain distinct in the serialized path, and culling must use the same
  // coordinates as the rendered polyline.
  return String(Object.is(value, -0) ? 0 : value);
}

function routePoint(point: GraphPoint): string {
  return `${routeNumber(point.x)} ${routeNumber(point.y)}`;
}

function routeAdd(a: GraphPoint, b: GraphPoint): GraphPoint {
  return { x: a.x + b.x, y: a.y + b.y };
}

function routeScale(point: GraphPoint, factor: number): GraphPoint {
  return { x: point.x * factor, y: point.y * factor };
}

function routeMidpoint(a: GraphPoint, b: GraphPoint): GraphPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function routeUnit(point: GraphPoint, fallback: GraphPoint = { x: 1, y: 0 }): GraphPoint {
  const length = Math.hypot(point.x, point.y);
  return length === 0 ? fallback : { x: point.x / length, y: point.y / length };
}

function routeNormal(tangent: GraphPoint): GraphPoint {
  return { x: tangent.y, y: -tangent.x };
}

function canonicalNormal(from: GraphPoint, to: GraphPoint): GraphPoint {
  const delta = { x: to.x - from.x, y: to.y - from.y };
  const length = Math.hypot(delta.x, delta.y);
  if (length === 0) return { x: 0, y: -1 };
  return { x: -delta.y / length, y: delta.x / length };
}

/**
 * Use one normal for the whole unordered node pair. Reversing an edge must
 * not reverse the lane normal as well: with symmetric lane assignments that
 * makes the forward and reverse cubic the same geometric curve, merely
 * traversed in opposite directions.
 */
function canonicalEdgeNormal(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
): GraphPoint {
  const [fromId, toId] = [edge.from, edge.to].sort() as [GraphId, GraphId];
  if (fromId === toId) return { x: 0, y: -1 };
  const from = nodesById.get(fromId);
  const to = nodesById.get(toId);
  return from === undefined || to === undefined
    ? { x: 0, y: -1 }
    : canonicalNormal(center(from), center(to));
}

function emptyEdgeGeometry(): EdgeGeometry {
  return { path: "", labelX: 0, labelY: 0, start: null, end: null };
}

export interface GraphPathAnchor {
  readonly point: GraphPoint;
  readonly tangent: GraphPoint;
}

function polylineAnchor(points: readonly GraphPoint[]): GraphPathAnchor | null {
  if (points.length < 2) return null;
  const lengths: number[] = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const length = Math.hypot(
      points[index]!.x - points[index - 1]!.x,
      points[index]!.y - points[index - 1]!.y,
    );
    lengths.push(length);
    total += length;
  }
  if (total === 0) return null;
  const target = total / 2;
  let traversed = 0;
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index]!;
    if (length === 0) continue;
    if (target <= traversed + length || index === lengths.length - 1) {
      const ratio = Math.max(0, Math.min(1, (target - traversed) / length));
      const start = points[index]!;
      const end = points[index + 1]!;
      return {
        point: {
          x: start.x + (end.x - start.x) * ratio,
          y: start.y + (end.y - start.y) * ratio,
        },
        tangent: routeUnit({ x: end.x - start.x, y: end.y - start.y }),
      };
    }
    traversed += length;
  }
  return null;
}

function geometryFromPath(
  edge: GraphEdge<unknown>,
  path: string,
  start: GraphPoint | null,
  end: GraphPoint | null,
  fallbackStart: GraphPoint,
  fallbackEnd: GraphPoint,
  defaultLabelOffset: number,
  polyline?: readonly GraphPoint[],
): EdgeGeometry {
  // Sampling the actual path (rather than averaging node centers) keeps
  // labels on explicit curves and waypoint routes as well as inferred ones.
  const sampled = svgPathMidpoint(path) ?? polylineAnchor([fallbackStart, fallbackEnd]);
  const anchor = sampled?.point ?? routeMidpoint(fallbackStart, fallbackEnd);
  const tangent = sampled?.tangent ?? routeUnit({
    x: fallbackEnd.x - fallbackStart.x,
    y: fallbackEnd.y - fallbackStart.y,
  });
  const normal = routeNormal(tangent);
  const offset = edge.labelOffset ?? {
    x: normal.x * defaultLabelOffset,
    y: normal.y * defaultLabelOffset,
  };
  return {
    path,
    labelX: edge.labelPosition?.x ?? anchor.x + offset.x,
    labelY: edge.labelPosition?.y ?? anchor.y + offset.y,
    start,
    end,
    tangent,
    ...(polyline !== undefined ? { polyline } : {}),
  };
}

function selfLoopGeometry(
  edge: GraphEdge<unknown>,
  node: GraphNode<unknown>,
  laneOffset: number,
  defaultLabelOffset: number,
): EdgeGeometry {
  const c = center(node);
  const start = { x: c.x + node.width / 2, y: c.y };
  const end = { x: c.x, y: c.y - node.height / 2 };
  const reach = Math.max(12, Math.max(36, node.width * 0.45, node.height * 0.6) + laneOffset);
  const path = [
    `M${routePoint(start)}`,
    `C${routePoint({ x: start.x + reach, y: start.y })} ${routePoint({ x: end.x + reach, y: end.y - reach })} ${routePoint(end)}`,
  ].join(" ");
  return geometryFromPath(edge, path, start, end, c, c, defaultLabelOffset);
}

function geometryForEdge(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
  laneOffset: number,
  defaultLabelOffset: number,
): EdgeGeometry {
  const from = nodesById.get(edge.from);
  const to = nodesById.get(edge.to);
  if (edge.path !== undefined) {
    const fromCenter = from === undefined ? null : center(from);
    const toCenter = to === undefined ? null : center(to);
    return geometryFromPath(
      edge,
      edge.path,
      fromCenter,
      toCenter,
      fromCenter ?? { x: 0, y: 0 },
      toCenter ?? { x: 0, y: 0 },
      defaultLabelOffset,
    );
  }
  if (from === undefined || to === undefined) return emptyEdgeGeometry();
  if (from.id === to.id && (edge.waypoints === undefined || edge.waypoints.length === 0)) {
    return selfLoopGeometry(edge, from, laneOffset, defaultLabelOffset);
  }

  const fromCenter = center(from);
  const toCenter = center(to);
  const normal = canonicalEdgeNormal(edge, nodesById);
  const offset = routeScale(normal, laneOffset);
  if (edge.waypoints !== undefined && edge.waypoints.length > 0) {
    const first = edge.waypoints[0]!;
    const last = edge.waypoints[edge.waypoints.length - 1]!;
    const start = boundaryPoint(from, first);
    const end = boundaryPoint(to, last);
    const rawPoints: GraphPoint[] = [
      start,
      ...edge.waypoints.map((waypoint) => routeAdd(waypoint, offset)),
      end,
    ];
    const points = rawPoints.filter((point, index) =>
      index === 0 || Math.hypot(
        point.x - rawPoints[index - 1]!.x,
        point.y - rawPoints[index - 1]!.y,
      ) > 0.001
    );
    const routePoints = points.length > 1 ? points : [start, end];
    const path = routePoints
      .map((point, index) => `${index === 0 ? "M" : "L"}${routePoint(point)}`)
      .join(" ");
    return geometryFromPath(edge, path, start, end, fromCenter, toCenter, defaultLabelOffset, routePoints);
  }

  const start = boundaryPoint(from, toCenter);
  const end = boundaryPoint(to, fromCenter);
  if (laneOffset === 0) {
    const path = `M${routePoint(start)} L${routePoint(end)}`;
    return geometryFromPath(edge, path, start, end, fromCenter, toCenter, defaultLabelOffset, [start, end]);
  }

  // Cubic lanes leave the node boundaries unchanged while separating the
  // middle of parallel and opposite-direction routes. The canonical normal
  // is shared by both directions, so reversing an edge does not collapse it
  // onto the same curve.
  const delta = { x: end.x - start.x, y: end.y - start.y };
  const control1 = routeAdd(routeAdd(start, routeScale(delta, 1 / 3)), offset);
  const control2 = routeAdd(routeAdd(start, routeScale(delta, 2 / 3)), offset);
  const path = [
    `M${routePoint(start)}`,
    `C${routePoint(control1)} ${routePoint(control2)} ${routePoint(end)}`,
  ].join(" ");
  return geometryFromPath(edge, path, start, end, fromCenter, toCenter, defaultLabelOffset);
}

/**
 * Route all edges together so parallel, opposite-direction, and self-loop
 * edges receive stable, deterministic lanes. Explicit SVG path strings remain verbatim;
 * waypoints are application-owned world points and are routed between the
 * source and target rectangle boundaries.
 */
export function graphEdgeGeometries(
  edges: readonly GraphEdge<unknown>[],
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
  options: GraphEdgeGeometryOptions = {},
): ReadonlyMap<GraphId, EdgeGeometry> {
  const separation = options.separation ?? 18;
  const defaultLabelOffset = options.labelOffset ?? 10;
  if (!Number.isFinite(separation) || separation < 0) {
    throw new RangeError("ordito graph: edge separation must be non-negative and finite");
  }
  if (!Number.isFinite(defaultLabelOffset) || defaultLabelOffset < 0) {
    throw new RangeError("ordito graph: edge label offset must be non-negative and finite");
  }

  const groups = new Map<string, GraphEdge<unknown>[]>();
  for (const edge of edges) {
    const pair = [edge.from, edge.to].sort() as [GraphId, GraphId];
    const key = JSON.stringify(pair);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [edge]);
    else group.push(edge);
  }

  const result = new Map<GraphId, EdgeGeometry>();
  for (const group of groups.values()) {
    const ordered = group.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    // Explicit paths are verbatim overrides and do not consume a lane. This
    // preserves the legacy single-inferred-edge path when an explicit edge
    // happens to connect the same pair.
    const routed = ordered.filter((edge) => edge.path === undefined);
    const routedIndexes = new Map(routed.map((edge, index) => [edge.id, index] as const));
    ordered.forEach((edge) => {
      const routedIndex = routedIndexes.get(edge.id);
      const laneOffset = routed.length > 1 && routedIndex !== undefined
        ? edge.from === edge.to
          // Self-loop reach is clamped to a positive minimum. Keep its lanes
          // non-negative so a large negative lane cannot clamp several loops
          // onto the same curve.
          ? routedIndex * separation
          : (routedIndex - (routed.length - 1) / 2) * separation
        : 0;
      result.set(edge.id, geometryForEdge(edge, nodesById, laneOffset, defaultLabelOffset));
    });
  }
  return result;
}

/** Route one edge without pairwise context; the SVG view uses the plural form. */
export function edgeGeometry(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
): EdgeGeometry {
  return graphEdgeGeometries([edge], nodesById).get(edge.id) ?? emptyEdgeGeometry();
}

/** Liang-Barsky clipping, including segments that cross a rectangle with both endpoints outside. */
export function segmentIntersectsRect(start: GraphPoint, end: GraphPoint, rect: GraphRect): boolean {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let first = 0;
  let last = 1;
  const clips: readonly (readonly [number, number])[] = [
    [-dx, start.x - rect.left],
    [dx, rect.right - start.x],
    [-dy, start.y - rect.top],
    [dy, rect.bottom - start.y],
  ];
  for (const [p, q] of clips) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const ratio = q / p;
    if (p < 0) {
      if (ratio > last) return false;
      if (ratio > first) first = ratio;
    } else {
      if (ratio < first) return false;
      if (ratio < last) last = ratio;
    }
  }
  return true;
}

interface MutablePoint {
  x: number;
  y: number;
}

export interface GraphPathBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const PATH_TOKEN = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;

function isPathCommand(token: string | undefined): token is string {
  return token !== undefined && /^[a-zA-Z]$/.test(token);
}

/**
 * Sample the supported SVG path commands and return the point and unit
 * tangent at half of their approximate length. Arcs and malformed paths
 * return null; callers can then use a conservative fallback. This is a
 * deterministic renderer utility, not a browser layout measurement.
 */
export function svgPathMidpoint(path: string): GraphPathAnchor | null {
  const tokens = path.match(PATH_TOKEN) ?? [];
  if (tokens.length === 0) return null;
  let index = 0;
  let command = "";
  let current: MutablePoint = { x: 0, y: 0 };
  let start: MutablePoint = { x: 0, y: 0 };
  let previousControl: MutablePoint | null = null;
  let previousCommand = "";
  const samples: MutablePoint[] = [];

  const number = (): number | null => {
    const token = tokens[index];
    if (token === undefined || isPathCommand(token)) return null;
    index += 1;
    const value = Number(token);
    return Number.isFinite(value) ? value : null;
  };
  const point = (x: number, y: number, relative: boolean): MutablePoint => ({
    x: relative ? current.x + x : x,
    y: relative ? current.y + y : y,
  });
  const reflected = (previous: MutablePoint | null): MutablePoint =>
    previous === null ? { ...current } : { x: current.x * 2 - previous.x, y: current.y * 2 - previous.y };
  const sampleCubic = (
    control1: MutablePoint,
    control2: MutablePoint,
    end: MutablePoint,
  ): void => {
    for (let step = 1; step <= 16; step += 1) {
      const t = step / 16;
      const u = 1 - t;
      samples.push({
        x: u * u * u * current.x + 3 * u * u * t * control1.x + 3 * u * t * t * control2.x + t * t * t * end.x,
        y: u * u * u * current.y + 3 * u * u * t * control1.y + 3 * u * t * t * control2.y + t * t * t * end.y,
      });
    }
    current = { ...end };
  };
  const sampleQuadratic = (control: MutablePoint, end: MutablePoint): void => {
    for (let step = 1; step <= 16; step += 1) {
      const t = step / 16;
      const u = 1 - t;
      samples.push({
        x: u * u * current.x + 2 * u * t * control.x + t * t * end.x,
        y: u * u * current.y + 2 * u * t * control.y + t * t * end.y,
      });
    }
    current = { ...end };
  };

  while (index < tokens.length) {
    if (isPathCommand(tokens[index])) {
      command = tokens[index]!;
      index += 1;
    }
    if (command.length === 0) return null;
    const upper = command.toUpperCase();
    const relative = command !== upper;
    let consumed = true;
    let nextControl: MutablePoint | null = null;

    switch (upper) {
      case "M": {
        // Multiple subpaths do not have a meaningful single midpoint.
        if (samples.length > 0) return null;
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        current = point(x, y, relative);
        start = { ...current };
        samples.push({ ...current });
        command = relative ? "l" : "L";
        previousControl = null;
        break;
      }
      case "L": {
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        current = point(x, y, relative);
        samples.push({ ...current });
        previousControl = null;
        break;
      }
      case "H": {
        const x = number();
        if (x === null) {
          consumed = false;
          break;
        }
        current = { x: relative ? current.x + x : x, y: current.y };
        samples.push({ ...current });
        previousControl = null;
        break;
      }
      case "V": {
        const y = number();
        if (y === null) {
          consumed = false;
          break;
        }
        current = { x: current.x, y: relative ? current.y + y : y };
        samples.push({ ...current });
        previousControl = null;
        break;
      }
      case "C": {
        const values = [number(), number(), number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x1, y1, x2, y2, x, y] = values as number[];
        const control1 = point(x1!, y1!, relative);
        const control2 = point(x2!, y2!, relative);
        const end = point(x!, y!, relative);
        sampleCubic(control1, control2, end);
        nextControl = control2;
        break;
      }
      case "S": {
        const values = [number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x2, y2, x, y] = values as number[];
        const control1 = reflected(previousCommand === "C" || previousCommand === "S" ? previousControl : null);
        const control2 = point(x2!, y2!, relative);
        const end = point(x!, y!, relative);
        sampleCubic(control1, control2, end);
        nextControl = control2;
        break;
      }
      case "Q": {
        const values = [number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x1, y1, x, y] = values as number[];
        const control = point(x1!, y1!, relative);
        const end = point(x!, y!, relative);
        sampleQuadratic(control, end);
        nextControl = control;
        break;
      }
      case "T": {
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        const control = reflected(previousCommand === "Q" || previousCommand === "T" ? previousControl : null);
        const end = point(x!, y!, relative);
        sampleQuadratic(control, end);
        nextControl = control;
        break;
      }
      case "A":
        // Arc sampling is deliberately conservative; path bounds already
        // retain arcs during windowing, and labels use a fallback anchor.
        return null;
      case "Z":
        current = { ...start };
        samples.push({ ...current });
        previousControl = null;
        command = "";
        break;
      default:
        consumed = false;
        break;
    }

    if (!consumed) return null;
    if (upper !== "Z") previousCommand = upper;
    if (nextControl !== null) previousControl = nextControl;
    else if (upper !== "C" && upper !== "S" && upper !== "Q" && upper !== "T") previousControl = null;
  }
  return polylineAnchor(samples);
}

/**
 * Compute a conservative bounding box for an SVG path. Control points are
 * included, which can retain a few extra edges near a viewport but never
 * drops a crossing edge because of an imprecise curve bound. Unsupported or
 * malformed paths return null and are retained conservatively by the caller.
 */
export function svgPathBounds(path: string): GraphPathBounds | null {
  const tokens = path.match(PATH_TOKEN) ?? [];
  if (tokens.length === 0) return null;
  let index = 0;
  let command = "";
  let current: MutablePoint = { x: 0, y: 0 };
  let start: MutablePoint = { x: 0, y: 0 };
  let previousControl: MutablePoint | null = null;
  let previousCommand = "";
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  const add = (point: MutablePoint): void => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  };
  const number = (): number | null => {
    const token = tokens[index];
    if (token === undefined || isPathCommand(token)) return null;
    index += 1;
    const value = Number(token);
    return Number.isFinite(value) ? value : null;
  };
  const point = (x: number, y: number, relative: boolean): MutablePoint => ({
    x: relative ? current.x + x : x,
    y: relative ? current.y + y : y,
  });
  const reflected = (previous: MutablePoint | null): MutablePoint =>
    previous === null ? { ...current } : { x: current.x * 2 - previous.x, y: current.y * 2 - previous.y };

  while (index < tokens.length) {
    if (isPathCommand(tokens[index])) {
      command = tokens[index]!;
      index += 1;
    }
    if (command.length === 0) {
      index += 1;
      continue;
    }
    const upper = command.toUpperCase();
    const relative = command !== upper;
    let nextControl: MutablePoint | null = null;
    let consumed = true;

    switch (upper) {
      case "M": {
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        current = point(x, y, relative);
        start = { ...current };
        add(current);
        // Subsequent coordinate pairs after moveto are lineto commands.
        command = relative ? "l" : "L";
        previousControl = null;
        break;
      }
      case "L": {
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        current = point(x, y, relative);
        add(current);
        previousControl = null;
        break;
      }
      case "H": {
        const x = number();
        if (x === null) {
          consumed = false;
          break;
        }
        current = { x: relative ? current.x + x : x, y: current.y };
        add(current);
        previousControl = null;
        break;
      }
      case "V": {
        const y = number();
        if (y === null) {
          consumed = false;
          break;
        }
        current = { x: current.x, y: relative ? current.y + y : y };
        add(current);
        previousControl = null;
        break;
      }
      case "C": {
        const values = [number(), number(), number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x1, y1, x2, y2, x, y] = values as number[];
        const control1 = point(x1!, y1!, relative);
        const control2 = point(x2!, y2!, relative);
        current = point(x!, y!, relative);
        add(control1);
        add(control2);
        add(current);
        nextControl = control2;
        break;
      }
      case "S": {
        const values = [number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x2, y2, x, y] = values as number[];
        const control1 = reflected(previousCommand === "C" || previousCommand === "S" ? previousControl : null);
        const control2 = point(x2!, y2!, relative);
        current = point(x!, y!, relative);
        add(control1);
        add(control2);
        add(current);
        nextControl = control2;
        break;
      }
      case "Q": {
        const values = [number(), number(), number(), number()];
        if (values.some((value) => value === null)) {
          consumed = false;
          break;
        }
        const [x1, y1, x, y] = values as number[];
        const control = point(x1!, y1!, relative);
        current = point(x!, y!, relative);
        add(control);
        add(current);
        nextControl = control;
        break;
      }
      case "T": {
        const x = number();
        const y = number();
        if (x === null || y === null) {
          consumed = false;
          break;
        }
        const control = reflected(previousCommand === "Q" || previousCommand === "T" ? previousControl : null);
        current = point(x, y, relative);
        add(control);
        add(current);
        nextControl = control;
        break;
      }
      case "A": {
        // An arc's center can be far from both endpoints when the radius is
        // large. Bounds around the endpoints alone can therefore miss the
        // actual curve. Retain arc paths conservatively instead of risking a
        // false negative during windowing.
        return null;
      }
      case "Z": {
        current = { ...start };
        add(current);
        previousControl = null;
        command = "";
        break;
      }
      default:
        consumed = false;
        break;
    }

    if (!consumed) {
      // Do not loop forever on malformed input. The caller retains such paths.
      return null;
    }
    if (upper === "Z") previousCommand = "Z";
    else previousCommand = upper;
    if (nextControl !== null) previousControl = nextControl;
    else if (upper !== "C" && upper !== "S" && upper !== "Q" && upper !== "T") previousControl = null;
    if (left === Number.POSITIVE_INFINITY) return null;
  }
  return { left, top, right, bottom };
}

export function svgPathIntersectsRect(path: string, rect: GraphRect): boolean {
  const bounds = svgPathBounds(path);
  if (bounds === null) return true;
  return (
    bounds.left <= rect.right &&
    bounds.right >= rect.left &&
    bounds.top <= rect.bottom &&
    bounds.bottom >= rect.top
  );
}

/** Test an already routed edge, including curves and waypoint polylines. */
export function graphEdgeGeometryIntersectsRect(
  geometry: EdgeGeometry,
  rect: GraphRect,
): boolean {
  if (geometry.path.length === 0) return false;
  if (geometry.polyline !== undefined) {
    for (let index = 1; index < geometry.polyline.length; index += 1) {
      if (segmentIntersectsRect(geometry.polyline[index - 1]!, geometry.polyline[index]!, rect)) {
        return true;
      }
    }
    return false;
  }
  // Bounds include control points, so a curve crossing the viewport is
  // retained even when both endpoint nodes are outside the window.
  return svgPathIntersectsRect(geometry.path, rect);
}

/** Include inferred crossing edges and conservatively bound explicit SVG paths. */
export function graphEdgeIntersectsRect(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
  rect: GraphRect,
): boolean {
  if (edge.path !== undefined) return svgPathIntersectsRect(edge.path, rect);
  return graphEdgeGeometryIntersectsRect(edgeGeometry(edge, nodesById), rect);
}
