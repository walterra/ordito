/**
 * @orditojs/graph — renderer-neutral reactive graph foundations for ordito.
 *
 * The package owns retained ids, snapshots, selection/hover, hit-testing and
 * viewport transforms. Applications supply layout. The opt-in SVG view adds
 * reactive, accessible rendering, pointer/keyboard viewport interaction and
 * visible-node windowing without layout, workflow, authorization, or Pi Roam integration.
 */
export { createGraph, DEFAULT_NODE_HEIGHT, DEFAULT_NODE_WIDTH } from "./model.ts";
export {
  createGraphSvg,
  GRAPH_SVG_NAMESPACE,
  graphSvg,
  mountGraphSvg,
} from "./svg.ts";
export type {
  GraphSvgMode,
  GraphSvgOptions,
  GraphSvgSource,
  GraphSvgTemplate,
  GraphSvgWindowingOptions,
  GraphSvgView,
  ResolvedGraphSvgMode,
} from "./svg.ts";
export type {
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
  GraphViewport,
} from "./types.ts";
export {
  edgeGeometry,
  graphEdgeGeometryIntersectsRect,
  graphEdgeGeometries,
  graphEdgeIntersectsRect,
  svgPathMidpoint,
  svgPathIntersectsRect,
} from "./geometry.ts";
export type {
  EdgeGeometry,
  GraphEdgeGeometryOptions,
  GraphPathAnchor,
  GraphPathBounds,
  GraphRect,
  GraphViewBox,
} from "./geometry.ts";
export { placeGraphEdgeLabels } from "./labels.ts";
export type {
  GraphEdgeLabelContent,
  GraphEdgeLabelLayout,
  GraphEdgeLabelLayoutOptions,
} from "./labels.ts";
