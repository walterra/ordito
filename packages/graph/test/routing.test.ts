import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createGraph,
  graphEdgeGeometries,
  graphEdgeGeometryIntersectsRect,
  placeGraphEdgeLabels,
  svgPathMidpoint,
  svgPathIntersectsRect,
  type GraphEdgeInput,
  type GraphNodeInput,
  type GraphPoint,
} from "../src/index.ts";

const a: GraphNodeInput = { id: "a", x: 0, y: 0, width: 100, height: 40, label: "A" };
const b: GraphNodeInput = { id: "b", x: 200, y: 0, width: 100, height: 40, label: "B" };

function geometriesFor(edges: readonly GraphEdgeInput[]) {
  const graph = createGraph({ nodes: [a, b], edges });
  const nodes = new Map(graph.nodes().map((node) => [node.id, node] as const));
  const geometries = graphEdgeGeometries(graph.edges(), nodes);
  return { graph, nodes, geometries };
}

function box(layout: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }) {
  return {
    left: layout.x - layout.width / 2,
    right: layout.x + layout.width / 2,
    top: layout.y - layout.height / 2,
    bottom: layout.y + layout.height / 2,
  };
}

function overlaps(
  a: ReturnType<typeof box>,
  b: ReturnType<typeof box>,
  padding = 0,
): boolean {
  return (
    Math.min(a.right + padding, b.right) - Math.max(a.left - padding, b.left) > 0 &&
    Math.min(a.bottom + padding, b.bottom) - Math.max(a.top - padding, b.top) > 0
  );
}

test("parallel and opposite edges receive deterministic distinct lanes and explicit paths stay verbatim", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    { id: "ab-one", from: "a", to: "b", label: "one" },
    { id: "ab-two", from: "a", to: "b", label: "two" },
    { id: "ba", from: "b", to: "a", label: "reverse" },
    { id: "explicit", from: "a", to: "b", path: "M 1 2 C 3 4 5 6 7 8" },
  ]);
  t.after(() => graph.dispose());

  const routed = ["ab-one", "ab-two", "ba"].map((id) => geometries.get(id)!);
  assert.equal(new Set(routed.map((geometry) => geometry.path)).size, 3);
  assert.ok(routed.filter((geometry) => geometry.path.includes(" C")).length >= 2, "separated lanes use curves");
  assert.notEqual(geometries.get("ab-one")?.path, geometries.get("ba")?.path);
  assert.equal(geometries.get("explicit")?.path, "M 1 2 C 3 4 5 6 7 8");
  assert.equal(nodes.size, 2);

  const reversed = graphEdgeGeometries(graph.edges().slice().reverse(), nodes);
  assert.deepEqual([...reversed.entries()].sort(), [...geometries.entries()].sort(), "lane assignment is input-order independent");
});

test("small positive lane separations survive path serialization", (t) => {
  const { graph, nodes } = geometriesFor([
    { id: "ab-one", from: "a", to: "b" },
    { id: "ab-two", from: "a", to: "b" },
  ]);
  t.after(() => graph.dispose());
  const separated = graphEdgeGeometries(graph.edges(), nodes, { separation: 0.0001 });
  const paths = [...separated.values()].map((geometry) => geometry.path);
  assert.notEqual(paths[0], paths[1], "serialization must not collapse a positive lane offset");
  const first = svgPathMidpoint(paths[0]!)!;
  const second = svgPathMidpoint(paths[1]!)!;
  assert.ok(Math.hypot(first.point.x - second.point.x, first.point.y - second.point.y) > 0);
});

test("opposite-direction edges occupy distinct geometric lanes", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    { id: "ab", from: "a", to: "b", label: "forward" },
    { id: "ba", from: "b", to: "a", label: "reverse" },
  ]);
  t.after(() => graph.dispose());

  const forward = svgPathMidpoint(geometries.get("ab")!.path);
  const reverse = svgPathMidpoint(geometries.get("ba")!.path);
  assert.ok(forward !== null && reverse !== null);
  assert.ok(
    Math.hypot(forward.point.x - reverse.point.x, forward.point.y - reverse.point.y) > 1,
    "reversing an edge must not reverse its lane normal and collapse both paths onto one curve",
  );

  const reversedInput = graphEdgeGeometries(graph.edges().slice().reverse(), nodes);
  assert.deepEqual([...reversedInput.entries()].sort(), [...geometries.entries()].sort());
});

test("waypoints route between node boundaries and explicit path labels use the path midpoint", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    {
      id: "waypoints",
      from: "a",
      to: "b",
      waypoints: [{ x: 150, y: 60 }, { x: 150, y: 100 }],
      label: "routed",
    },
    { id: "explicit", from: "a", to: "b", path: "M 0 0 L 100 0" },
  ]);
  t.after(() => graph.dispose());

  const routed = geometries.get("waypoints")!;
  assert.match(routed.path, /L150 60/);
  assert.match(routed.path, /L150 100/);
  assert.ok(routed.start !== null && routed.end !== null);
  assert.ok(svgPathMidpoint(routed.path) !== null);
  const explicit = geometries.get("explicit")!;
  const midpoint = svgPathMidpoint(explicit.path)!;
  assert.ok(Math.abs(explicit.labelX - midpoint.point.x) <= 10);
  assert.ok(Math.abs(explicit.labelY - midpoint.point.y) <= 10);
  assert.equal(nodes.size, 2);
});

test("routed geometry retains crossing paths during windowing and rejects distant bounds", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    { id: "one", from: "a", to: "b" },
    { id: "two", from: "a", to: "b" },
  ]);
  t.after(() => graph.dispose());
  const crossing = { left: 90, top: -100, right: 210, bottom: 100 };
  const distant = { left: 1000, top: 1000, right: 1100, bottom: 1100 };
  for (const geometry of geometries.values()) {
    assert.equal(graphEdgeGeometryIntersectsRect(geometry, crossing), true);
    assert.equal(graphEdgeGeometryIntersectsRect(geometry, distant), false);
  }
  assert.equal(nodes.size, 2);
  const diagonal = {
    path: "M0 0 L100 100",
    labelX: 50,
    labelY: 50,
    start: { x: 0, y: 0 },
    end: { x: 100, y: 100 },
    polyline: [{ x: 0, y: 0 }, { x: 100, y: 100 }],
  };
  assert.equal(graphEdgeGeometryIntersectsRect(diagonal, {
    left: 0, top: 100, right: 10, bottom: 110,
  }), false, "straight segments do not retain bounding-box-only false positives");
  assert.equal(graphEdgeGeometryIntersectsRect(diagonal, {
    left: 40, top: 40, right: 60, bottom: 60,
  }), true);
});

test("polyline culling uses the same coordinates as the serialized route", (t) => {
  const graph = createGraph({
    nodes: [
      { ...a, y: 0.0004 },
      { ...b, y: 0.0004 },
    ],
    edges: [{ id: "thin", from: "a", to: "b" }],
  });
  t.after(() => graph.dispose());
  const nodes = new Map(graph.nodes().map((node) => [node.id, node] as const));
  const geometry = graphEdgeGeometries(graph.edges(), nodes).get("thin")!;
  const rect = { left: 0, top: 0, right: 300, bottom: 20.0002 };
  assert.equal(
    graphEdgeGeometryIntersectsRect(geometry, rect),
    svgPathIntersectsRect(geometry.path, rect),
    "rounding the SVG path must not change whether the edge is culled",
  );
});

test("label collision placement is deterministic and avoids node rectangles", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    { id: "one", from: "a", to: "b", label: "same label", status: "ready" },
    { id: "two", from: "a", to: "b", label: "same label", status: "ready" },
  ]);
  t.after(() => graph.dispose());
  const shared = geometries.get("one")!;
  const sharedGeometries = new Map([
    ["one", shared],
    ["two", { ...shared, path: "M100 20 L200 20" }],
  ]);
  const content = (edge: { readonly label?: unknown; readonly status?: unknown }) => ({
    label: String(edge.label ?? ""),
    status: String(edge.status ?? ""),
  });
  const first = placeGraphEdgeLabels(graph.edges(), sharedGeometries, [], content);
  const second = placeGraphEdgeLabels(graph.edges(), sharedGeometries, [], content);
  assert.deepEqual(first, second);
  const one = box(first.get("one")!);
  const two = box(first.get("two")!);
  assert.equal(overlaps(one, two, 2), false, "labels do not overlap");

  const nodeLayouts = placeGraphEdgeLabels(graph.edges().slice(0, 1), geometries, graph.nodes(), content);
  const nodeBox = box(nodeLayouts.get("one")!);
  for (const node of nodes.values()) {
    assert.equal(overlaps(nodeBox, {
      left: node.x,
      right: node.x + node.width,
      top: node.y,
      bottom: node.y + node.height,
    }, 5), false, "label clears node rectangles");
  }
});

test("automatic labels reserve exact position overrides regardless of input order", (t) => {
  const graph = createGraph({
    nodes: [a, b],
    edges: [
      { id: "automatic", from: "a", to: "b", label: "automatic" },
      { id: "override", from: "a", to: "b", label: "override", labelPosition: { x: 50, y: 20 } },
    ],
  });
  t.after(() => graph.dispose());
  const geometry = {
    path: "M0 20 L100 20",
    labelX: 50,
    labelY: 20,
    start: null,
    end: null,
    tangent: { x: 1, y: 0 },
  };
  const geometries = new Map(graph.edges().map((edge) => [edge.id, geometry] as const));
  let contentCalls = 0;
  const layouts = placeGraphEdgeLabels(graph.edges(), geometries, [], (edge) => {
    contentCalls += 1;
    return { label: String(edge.label ?? ""), status: "" };
  });
  const automatic = box(layouts.get("automatic")!);
  const override = box(layouts.get("override")!);
  assert.equal(overlaps(automatic, override, 2), false, "the automatic label must move away from the later override");
  assert.equal(layouts.get("override")?.x, 50);
  assert.equal(layouts.get("override")?.y, 20);
  assert.equal(contentCalls, 2, "content is evaluated once per edge despite the override pre-pass");
});

test("label position and visibility overrides are honored and invalid routing input is atomic", (t) => {
  const { graph, nodes, geometries } = geometriesFor([
    {
      id: "hidden",
      from: "a",
      to: "b",
      label: "hidden",
      labelPosition: { x: 12, y: 34 },
      labelVisible: false,
    },
    {
      id: "shown",
      from: "a",
      to: "b",
      label: "shown",
      labelPosition: { x: 20, y: 40 },
    },
  ]);
  t.after(() => graph.dispose());
  const layouts = placeGraphEdgeLabels(graph.edges(), geometries, [...nodes.values()], (edge) => ({
    label: String(edge.label ?? ""),
    status: "",
  }));
  assert.equal(layouts.get("hidden")?.visible, false);
  assert.equal(layouts.get("hidden")?.overridden, true);
  assert.equal(layouts.get("shown")?.visible, true);
  assert.equal(layouts.get("shown")?.x, 20);
  assert.equal(layouts.get("shown")?.y, 40);

  const before = graph.snapshot();
  assert.throws(() => graph.setSnapshot({
    nodes: [a, b],
    edges: [{ from: "a", to: "b", waypoints: [{ x: Number.NaN, y: 0 }] }],
  }), /finite/);
  assert.throws(() => graph.setSnapshot({
    nodes: [a, b],
    edges: [{ from: "a", to: "b", labelVisible: "no" as never }],
  }), /labelVisible/);
  assert.equal(graph.snapshot(), before);
});

test("self-loops receive separate lanes and duplicate waypoints are removed", (t) => {
  const loops = createGraph({
    nodes: [a],
    edges: [
      { id: "loop-a", from: "a", to: "a" },
      { id: "loop-b", from: "a", to: "a" },
    ],
  });
  t.after(() => loops.dispose());
  const loopNodes = new Map(loops.nodes().map((node) => [node.id, node] as const));
  const loopGeometries = graphEdgeGeometries(loops.edges(), loopNodes);
  assert.notEqual(loopGeometries.get("loop-a")?.path, loopGeometries.get("loop-b")?.path);

  const routed = createGraph({
    nodes: [a, b],
    edges: [{
      id: "duplicate-waypoints",
      from: "a",
      to: "b",
      waypoints: [{ x: 100, y: 20 }, { x: 100, y: 20 }],
    }],
  });
  t.after(() => routed.dispose());
  const routedNodes = new Map(routed.nodes().map((node) => [node.id, node] as const));
  assert.equal(
    graphEdgeGeometries(routed.edges(), routedNodes).get("duplicate-waypoints")?.path,
    "M100 20 L200 20",
  );
});

test("self-loop lanes stay distinct when large separations would clamp negative reaches", (t) => {
  const loops = createGraph({
    nodes: [a],
    edges: Array.from({ length: 10 }, (_, index) => ({
      id: `loop-${String(index).padStart(2, "0")}`,
      from: "a",
      to: "a",
    })),
  });
  t.after(() => loops.dispose());
  const loopNodes = new Map(loops.nodes().map((node) => [node.id, node] as const));
  const geometries = graphEdgeGeometries(loops.edges(), loopNodes, { separation: 100 });
  const paths = [...geometries.values()].map((geometry) => geometry.path);
  assert.equal(new Set(paths).size, paths.length, "every self-loop must have its own route");
});

test("path midpoint sampling supports lines, curves, relative commands, and conservative arcs", () => {
  const line = svgPathMidpoint("M0 0 L100 0")!;
  assert.deepEqual(line.point, { x: 50, y: 0 });
  assert.deepEqual(line.tangent, { x: 1, y: 0 });
  const relative = svgPathMidpoint("m10 10 l20 0 l0 20")!;
  assert.ok(Number.isFinite(relative.point.x) && Number.isFinite(relative.point.y));
  const curve = svgPathMidpoint("M0 0 C0 100 100 100 100 0")!;
  assert.ok(Math.abs(curve.point.x - 50) < 0.001);
  assert.equal(svgPathMidpoint("M0 0 A10 10 0 0 1 20 0"), null);
  const point: GraphPoint = line.point;
  assert.equal(point.x, 50);
});
