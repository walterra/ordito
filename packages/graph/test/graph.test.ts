import { test } from "node:test";
import assert from "node:assert/strict";
import { effect, effectScope, signal } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import {
  createGraph,
  type Graph,
  type GraphEdgeInput,
  type GraphNodeInput,
  type GraphSnapshotInput,
} from "../src/index.ts";

const a: GraphNodeInput = { id: "a", x: 0, y: 0, width: 100, height: 40, label: "A" };
const b: GraphNodeInput = { id: "b", x: 180, y: 0, width: 100, height: 40, label: "B" };

function makeGraph() {
  return createGraph({
    nodes: [a, b],
    edges: [{ from: "a", to: "b" }],
  });
}

test("snapshots reconcile by stable id and preserve unchanged records", (t) => {
  const graph = makeGraph();
  t.after(() => graph.dispose());
  const originalA = graph.nodes()[0]!;
  const originalB = graph.nodes()[1]!;
  const originalEdge = graph.edges()[0]!;
  assert.equal(originalEdge.id, "a->b");

  graph.setSnapshot({
    nodes: [{ ...a, label: "A2" }, b],
    edges: [{ from: "a", to: "b", status: "active" }],
  });
  assert.equal(graph.nodes()[0]!.label, "A2");
  assert.notEqual(graph.nodes()[0], originalA);
  assert.equal(graph.nodes()[1], originalB, "unchanged node keeps identity");
  assert.notEqual(graph.edges()[0], originalEdge);
  assert.equal(graph.edges()[0]!.status, "active");

  graph.setPosition("a", 25, 35);
  assert.deepEqual(
    { x: graph.nodes()[0]!.x, y: graph.nodes()[0]!.y },
    { x: 25, y: 35 },
  );
  graph.setPosition("a", { x: 50, y: 60 });
  assert.deepEqual(
    { x: graph.nodes()[0]!.x, y: graph.nodes()[0]!.y },
    { x: 50, y: 60 },
  );
  assert.equal(graph.nodes()[1], originalB);

  const beforeNoop = graph.snapshot();
  graph.setSnapshot({
    nodes: [graph.nodes()[0]!, graph.nodes()[1]!],
    edges: graph.edges(),
  });
  assert.equal(graph.snapshot(), beforeNoop, "equivalent snapshots are a no-op");
});

test("reactive node and edge collections update snapshots and effects deterministically", async (t) => {
  const nodes = signal([a, b]);
  const edges = signal<GraphEdgeInput[]>([{ from: "a", to: "b" }]);
  const graph = createGraph({ nodes, edges });
  const seen: string[][] = [];
  const effectHandle = effect(() => {
    seen.push(graph.nodes().map((node) => node.id));
  });
  t.after(() => {
    effectHandle.dispose();
    graph.dispose();
  });

  nodes.set([a, b, { id: "c", x: 360, y: 0, width: 100, height: 40 }]);
  edges.set([{ from: "a", to: "b" }, { id: "b-c", from: "b", to: "c" }]);
  await settle();

  assert.deepEqual(graph.nodes().map((node) => node.id), ["a", "b", "c"]);
  assert.deepEqual(graph.edges().map((edge) => edge.id), ["a->b", "b-c"]);
  assert.deepEqual(seen.at(-1), ["a", "b", "c"]);
});

test("a reactive complete snapshot is accepted and remains stable by id", (t) => {
  const source = signal<GraphSnapshotInput>({
    nodes: [a, b],
    edges: [{ from: "a", to: "b" }],
  });
  const graph = createGraph(source);
  t.after(() => graph.dispose());
  const originalB = graph.nodes()[1]!;

  source.set({
    nodes: [{ ...a, status: "running" }, b],
    edges: [{ id: "dependency", from: "a", to: "b" }],
  });
  assert.equal(graph.nodes()[0]!.status, "running");
  assert.equal(graph.nodes()[1], originalB);
  assert.equal(graph.edges()[0]!.id, "dependency");
});

test("selection and hover survive retained ids and clear when nodes disappear", (t) => {
  const graph = makeGraph();
  t.after(() => graph.dispose());
  assert.equal(graph.selected, graph.selectedId);
  assert.equal(graph.hovered, graph.hoveredId);

  graph.select("a");
  graph.hover("b");
  assert.equal(graph.selected(), "a");
  assert.equal(graph.hovered(), "b");

  graph.setSnapshot({ nodes: [b] });
  assert.equal(graph.selected(), null);
  assert.equal(graph.hovered(), "b");
  graph.hover("missing");
  assert.equal(graph.hovered(), null);
  graph.select(null);
  assert.equal(graph.selected(), null);
});

test("hit-testing converts screen and world coordinates with scale-aware rectangles", (t) => {
  const graph = createGraph({
    nodes: [{ id: "a", x: 10, y: 20, width: 100, height: 50 }],
  });
  t.after(() => graph.dispose());

  assert.equal(graph.hitTest({ x: 20, y: 30 })?.id, "a");
  assert.equal(graph.hitTest({ x: 20, y: 30 }, "world")?.id, "a");
  assert.equal(graph.hitTest(20, 30, "world")?.id, "a");

  graph.viewport.set({ x: 100, y: 50, scale: 2 });
  assert.equal(graph.hitTest({ x: 130, y: 100 }, "screen")?.id, "a");
  assert.equal(graph.hitTest({ x: 20, y: 30 }, "world")?.id, "a");
  assert.equal(graph.hitTest({ x: 20, y: 30 }, "screen"), null);
  assert.equal(graph.hitTest({ x: 130, y: 100 }, { space: "screen" })?.id, "a");
  assert.equal(graph.hitTest(130, 100, "screen")?.id, "a");

  graph.setSnapshot({
    nodes: [
      { id: "a", x: 10, y: 20, width: 100, height: 50 },
      { id: "b", x: 10, y: 20, width: 100, height: 50 },
    ],
  });
  assert.equal(graph.hitTest({ x: 20, y: 30 }, "world")?.id, "b", "later nodes win overlaps");
});

test("pan, anchored zoom, and resetViewport update the viewport signal", (t) => {
  const graph = makeGraph();
  t.after(() => graph.dispose());
  graph.viewport.set({ x: 10, y: 20, scale: 2 });
  const anchor = { x: 100, y: 80 };
  const before = graph.viewport();
  const world = {
    x: (anchor.x - before.x) / before.scale,
    y: (anchor.y - before.y) / before.scale,
  };

  graph.zoom(3, anchor);
  const after = graph.viewport();
  assert.equal(after.scale, 6);
  assert.ok(Math.abs(world.x * after.scale + after.x - anchor.x) < 1e-9);
  assert.ok(Math.abs(world.y * after.scale + after.y - anchor.y) < 1e-9);

  graph.pan(5, -10);
  assert.deepEqual(graph.viewport(), { x: after.x + 5, y: after.y - 10, scale: 6 });
  graph.zoom(2, 100, 80);
  assert.equal(graph.viewport().scale, 12);
  graph.resetViewport();
  assert.deepEqual(graph.viewport(), { x: 0, y: 0, scale: 1 });
  assert.throws(() => graph.zoom(0), /greater than zero/);
  assert.throws(() => graph.pan(Number.NaN, 0), /finite/);
});

test("validation rejects duplicate ids and unknown edge references atomically", (t) => {
  const graph = makeGraph();
  t.after(() => graph.dispose());
  const before = graph.snapshot();

  assert.throws(
    () => graph.setSnapshot({ nodes: [a, a] }),
    /duplicate node id/,
  );
  assert.throws(
    () => graph.setSnapshot({ nodes: [a], edges: [{ from: "a", to: "missing" }] }),
    /unknown target node/,
  );
  assert.throws(
    () => graph.setSnapshot({ nodes: [a], edges: [{ from: "missing", to: "a" }] }),
    /unknown source node/,
  );
  assert.throws(
    () => graph.setSnapshot({ nodes: [a, b], edges: [{ from: "a", to: "b" }, { from: "a", to: "b" }] }),
    /duplicate edge id/,
  );
  assert.throws(() => graph.setPosition("missing", 1, 2), /unknown node id/);
  assert.equal(graph.snapshot(), before);
});

test("dispose is idempotent, stops reactive sources, and is scope-aware", (t) => {
  const source = signal<GraphSnapshotInput>({ nodes: [a, b] });
  const graph = createGraph(source);
  graph.dispose();
  graph.dispose();
  assert.equal(graph.disposed, true);
  source.set({ nodes: [{ ...a, label: "after dispose" }] });
  assert.equal(graph.nodes()[0]!.label, "A");
  graph.setPosition("a", 99, 99);
  assert.equal(graph.nodes()[0]!.x, 0);
  graph.pan(10, 10);
  assert.deepEqual(graph.viewport(), { x: 0, y: 0, scale: 1 });

  const scope = effectScope();
  let scoped: Graph | undefined;
  scope.run(() => {
    scoped = createGraph({ nodes: [a] });
  });
  t.after(() => scope.dispose());
  scope.dispose();
  assert.equal(scoped!.disposed, true);
  scoped!.dispose();
});
