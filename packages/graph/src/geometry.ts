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
}

/** Explicit paths are preserved verbatim; inferred paths join rectangle boundaries. */
export function edgeGeometry(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
): EdgeGeometry {
  const from = nodesById.get(edge.from);
  const to = nodesById.get(edge.to);
  if (edge.path !== undefined) {
    const fromCenter = from === undefined ? null : center(from);
    const toCenter = to === undefined ? null : center(to);
    return {
      path: edge.path,
      labelX: fromCenter !== null && toCenter !== null
        ? (fromCenter.x + toCenter.x) / 2
        : 0,
      labelY: fromCenter !== null && toCenter !== null
        ? (fromCenter.y + toCenter.y) / 2
        : 0,
      start: fromCenter,
      end: toCenter,
    };
  }
  if (from === undefined || to === undefined) {
    return { path: "", labelX: 0, labelY: 0, start: null, end: null };
  }

  const fromCenter = center(from);
  const toCenter = center(to);
  const start = boundaryPoint(from, toCenter);
  const end = boundaryPoint(to, fromCenter);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const normalX = length === 0 ? 0 : dy / length;
  const normalY = length === 0 ? 0 : -dx / length;
  const offset = 10;
  return {
    path: `M${start.x} ${start.y} L${end.x} ${end.y}`,
    labelX: (start.x + end.x) / 2 + normalX * offset,
    labelY: (start.y + end.y) / 2 + normalY * offset,
    start,
    end,
  };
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

/** Include inferred crossing edges and conservatively bound explicit SVG paths. */
export function graphEdgeIntersectsRect(
  edge: GraphEdge<unknown>,
  nodesById: ReadonlyMap<GraphId, GraphNode<unknown>>,
  rect: GraphRect,
): boolean {
  if (edge.path !== undefined) return svgPathIntersectsRect(edge.path, rect);
  const geometry = edgeGeometry(edge, nodesById);
  if (geometry.start === null || geometry.end === null) return false;
  return segmentIntersectsRect(geometry.start, geometry.end, rect);
}
