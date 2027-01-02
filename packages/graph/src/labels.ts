import type { GraphEdge, GraphId, GraphNode, GraphPoint } from "./types.ts";
import type { EdgeGeometry } from "./geometry.ts";

/** Text supplied by the SVG view for deterministic label measurement. */
export interface GraphEdgeLabelContent {
  readonly label: string;
  readonly status: string;
}

/** Final world-space placement for one edge's label/status group. */
export interface GraphEdgeLabelLayout {
  readonly edgeId: GraphId;
  readonly x: number;
  readonly y: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly statusX: number;
  readonly statusY: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
  /** True when the application supplied an exact labelPosition override. */
  readonly overridden: boolean;
}

export interface GraphEdgeLabelLayoutOptions {
  /** Approximate SVG font size in world units. Defaults to 12. */
  readonly fontSize?: number;
  /** Distance between the label and status baselines. Defaults to 14. */
  readonly lineHeight?: number;
  /** Text/halo padding around the collision box. Defaults to 4. */
  readonly padding?: number;
  /** Extra clearance around node rectangles. Defaults to 5. */
  readonly nodePadding?: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface IndexedBox {
  readonly box: Box;
}

function boxAt(x: number, y: number, width: number, height: number): Box {
  return {
    left: x - width / 2,
    top: y - height / 2,
    right: x + width / 2,
    bottom: y + height / 2,
  };
}

function expand(box: Box, amount: number): Box {
  return {
    left: box.left - amount,
    top: box.top - amount,
    right: box.right + amount,
    bottom: box.bottom + amount,
  };
}

function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * A small spatial hash keeps collision checks bounded for large graphs. A
 * rectangle is inserted into every cell it touches; queries only inspect the
 * cells touched by the candidate rectangle.
 */
class SpatialBoxIndex {
  readonly #cellSize: number;
  readonly #cells = new Map<string, number[]>();
  readonly #boxes: IndexedBox[] = [];

  constructor(cellSize = 64) {
    this.#cellSize = cellSize;
  }

  add(box: Box): void {
    const index = this.#boxes.length;
    this.#boxes.push({ box });
    const left = Math.floor(box.left / this.#cellSize);
    const right = Math.floor(box.right / this.#cellSize);
    const top = Math.floor(box.top / this.#cellSize);
    const bottom = Math.floor(box.bottom / this.#cellSize);
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) {
        const key = `${x},${y}`;
        const cell = this.#cells.get(key);
        if (cell === undefined) this.#cells.set(key, [index]);
        else cell.push(index);
      }
    }
  }

  nearby(box: Box): readonly IndexedBox[] {
    const found = new Set<number>();
    const left = Math.floor(box.left / this.#cellSize);
    const right = Math.floor(box.right / this.#cellSize);
    const top = Math.floor(box.top / this.#cellSize);
    const bottom = Math.floor(box.bottom / this.#cellSize);
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) {
        const cell = this.#cells.get(`${x},${y}`);
        if (cell === undefined) continue;
        for (const index of cell) found.add(index);
      }
    }
    return [...found].map((index) => this.#boxes[index]!);
  }
}

function finiteOption(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isFinite(result) || result < 0) {
    throw new RangeError(`ordito graph: ${name} must be non-negative and finite`);
  }
  return result;
}

function textWidth(text: string, fontSize: number): number {
  // SVG text measurement is not available in jsdom. This deliberately
  // conservative deterministic estimate is used only for collision boxes;
  // the actual text remains a normal SVG text binding in the browser.
  return text.length * fontSize * 0.58;
}

function candidatePoints(
  anchor: GraphPoint,
  tangent: GraphPoint,
  width: number,
): GraphPoint[] {
  const normal = { x: tangent.y, y: -tangent.x };
  const along = [0, 10, -10, 20, -20, 32, -32, 48, -48, 72, -72, width, -width, width * 2, -width * 2];
  const across = [0, 10, -10, 20, -20, 36, -36, 54, -54, 72, -72, 96, -96, 120, -120];
  const points: GraphPoint[] = [];
  for (const acrossDistance of across) {
    for (const alongDistance of along) {
      points.push({
        x: anchor.x + normal.x * acrossDistance + tangent.x * alongDistance,
        y: anchor.y + normal.y * acrossDistance + tangent.y * alongDistance,
      });
    }
  }
  return points;
}

/**
 * Place edge label/status groups without overlapping earlier labels or node
 * rectangles whenever a nearby candidate is available. Application-supplied
 * `labelPosition` values are exact overrides and are not moved by this pass.
 */
export function placeGraphEdgeLabels(
  edges: readonly GraphEdge<unknown>[],
  geometries: ReadonlyMap<GraphId, EdgeGeometry>,
  nodes: readonly GraphNode<unknown>[],
  content: (edge: GraphEdge<unknown>) => GraphEdgeLabelContent,
  options: GraphEdgeLabelLayoutOptions = {},
): ReadonlyMap<GraphId, GraphEdgeLabelLayout> {
  const fontSize = finiteOption(options.fontSize, 12, "edge label font size");
  const lineHeight = finiteOption(options.lineHeight, 14, "edge label line height");
  const padding = finiteOption(options.padding, 4, "edge label padding");
  const nodePadding = finiteOption(options.nodePadding, 5, "edge label node padding");
  if (fontSize === 0) throw new RangeError("ordito graph: edge label font size must be greater than zero");

  const nodeIndex = new SpatialBoxIndex();
  for (const node of nodes) {
    nodeIndex.add({
      left: node.x,
      top: node.y,
      right: node.x + node.width,
      bottom: node.y + node.height,
    });
  }
  const labelIndex = new SpatialBoxIndex();
  const result = new Map<GraphId, GraphEdgeLabelLayout>();
  const contents = new Map<GraphEdge<unknown>, GraphEdgeLabelContent>();
  const contentFor = (edge: GraphEdge<unknown>): GraphEdgeLabelContent => {
    const cached = contents.get(edge);
    if (cached !== undefined) return cached;
    const text = content(edge);
    contents.set(edge, text);
    return text;
  };
  const dimensions = (text: GraphEdgeLabelContent): { width: number; height: number } => {
    const width = Math.max(textWidth(text.label, fontSize), textWidth(text.status, fontSize)) + padding * 2;
    const lines = (text.label.length > 0 ? 1 : 0) + (text.status.length > 0 ? 1 : 0);
    return { width, height: lines * lineHeight + padding * 2 };
  };

  // Reserve exact overrides before placing automatic labels. Otherwise an
  // automatic label earlier in the input can occupy an override's position,
  // leaving the override (which must not move) overlapping it.
  for (const edge of edges) {
    if (edge.labelPosition === undefined || edge.labelVisible === false) continue;
    const geometry = geometries.get(edge.id);
    const text = contentFor(edge);
    const hasText = text.label.length > 0 || text.status.length > 0;
    if (!hasText || geometry === undefined || geometry.path.length === 0) continue;
    const { width, height } = dimensions(text);
    labelIndex.add(boxAt(edge.labelPosition.x, edge.labelPosition.y, width, height));
  }

  for (const edge of edges) {
    const geometry = geometries.get(edge.id);
    const text = contentFor(edge);
    const hasText = text.label.length > 0 || text.status.length > 0;
    const visible = hasText && edge.labelVisible !== false && geometry !== undefined && geometry.path.length > 0;
    const { width, height } = dimensions(text);
    const anchor = geometry ?? { path: "", labelX: 0, labelY: 0, start: null, end: null };
    const overridden = edge.labelPosition !== undefined;
    let x = anchor.labelX;
    let y = anchor.labelY;

    if (visible && !overridden) {
      const tangent = geometry?.tangent ?? { x: 1, y: 0 };
      const labelAnchor = { x: anchor.labelX, y: anchor.labelY };
      const evaluate = (point: GraphPoint) => {
        const box = boxAt(point.x, point.y, width, height);
        const labelQuery = expand(box, 2);
        const nodeQuery = expand(box, nodePadding);
        let labelOverlap = 0;
        for (const indexed of labelIndex.nearby(labelQuery)) {
          labelOverlap += overlapArea(labelQuery, indexed.box);
        }
        let nodeOverlap = 0;
        for (const indexed of nodeIndex.nearby(nodeQuery)) {
          nodeOverlap += overlapArea(nodeQuery, indexed.box);
        }
        return {
          labelOverlap,
          nodeOverlap,
          distance: Math.hypot(point.x - labelAnchor.x, point.y - labelAnchor.y),
        };
      };
      const base = evaluate(labelAnchor);
      let bestScore = base.labelOverlap * 100000 + base.nodeOverlap * 1000 + base.distance;
      if (base.labelOverlap !== 0 || base.nodeOverlap !== 0) {
        const candidates = candidatePoints(labelAnchor, tangent, width)
          .map((point, index) => ({
            point,
            index,
            distance: Math.hypot(point.x - labelAnchor.x, point.y - labelAnchor.y),
          }))
          .filter((candidate) => candidate.distance > 0)
          .sort((a, b) => a.distance - b.distance || a.index - b.index);
        for (const candidate of candidates) {
          const evaluation = evaluate(candidate.point);
          // Candidates are nearest-first. The first collision-free candidate
          // is therefore the closest useful placement; if the graph is too
          // dense, retain the least-overlapping deterministic fallback.
          if (evaluation.labelOverlap === 0 && evaluation.nodeOverlap === 0) {
            x = candidate.point.x;
            y = candidate.point.y;
            break;
          }
          const score = evaluation.labelOverlap * 100000 + evaluation.nodeOverlap * 1000 + candidate.distance;
          if (score < bestScore) {
            bestScore = score;
            x = candidate.point.x;
            y = candidate.point.y;
          }
        }
      }
    }

    const box = boxAt(x, y, width, height);
    if (visible && !overridden) labelIndex.add(box);
    const labelY = text.status.length > 0 ? y - lineHeight / 2 : y + fontSize * 0.35;
    const statusY = text.label.length > 0 ? y + lineHeight / 2 : y + fontSize * 0.35;
    result.set(edge.id, {
      edgeId: edge.id,
      x,
      y,
      labelX: x,
      labelY,
      statusX: x,
      statusY,
      width: visible ? width : 0,
      height: visible ? height : 0,
      visible,
      overridden,
    });
  }
  return result;
}
