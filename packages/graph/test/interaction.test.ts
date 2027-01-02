import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { batch, signal } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import {
  createGraph,
  mountGraphSvg,
  type GraphNodeInput,
  type GraphSnapshotInput,
} from "../src/index.ts";
import { svgPathIntersectsRect } from "../src/geometry.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      KeyboardEvent: typeof KeyboardEvent;
      Event: typeof Event;
      MouseEvent: typeof MouseEvent;
    };
  };
};

interface Env {
  readonly window: Window & {
    DOMParser: typeof DOMParser;
    KeyboardEvent: typeof KeyboardEvent;
    Event: typeof Event;
    MouseEvent: typeof MouseEvent;
  };
  readonly document: Document;
  readonly host: Element;
}

function setup(t: TestContext): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  t.after(() => dom.window.close());
  return { window: dom.window, document: dom.window.document, host };
}

function mockRect(element: Element, left = 0, top = 0, width = 600, height = 400): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }),
  });
}

interface PointerInit extends MouseEventInit {
  readonly pointerId?: number;
}

function firePointer(env: Env, target: EventTarget, type: string, init: PointerInit = {}): void {
  const { pointerId, ...mouseInit } = init;
  const event = new env.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    ...mouseInit,
  });
  if (pointerId !== undefined) Object.defineProperty(event, "pointerId", { value: pointerId });
  batch(() => target.dispatchEvent(event));
}

function fireWheel(env: Env, target: EventTarget, init: PointerInit & { deltaY: number }): void {
  const { pointerId, deltaY, ...mouseInit } = init;
  const event = new env.window.Event("wheel", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: mouseInit.clientX ?? 0 },
    clientY: { value: mouseInit.clientY ?? 0 },
    deltaY: { value: deltaY },
  });
  if (pointerId !== undefined) Object.defineProperty(event, "pointerId", { value: pointerId });
  batch(() => target.dispatchEvent(event));
}

function fireKey(env: Env, target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  batch(() => target.dispatchEvent(new env.window.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })));
}

function fireClick(env: Env, target: Element): void {
  batch(() => target.dispatchEvent(new env.window.Event("click", { bubbles: true, cancelable: true })));
}

function node(env: Env, id: string): SVGGElement {
  const result = Array.from(env.host.querySelectorAll<SVGGElement>("[data-node-id]"))
    .find((candidate) => candidate.getAttribute("data-node-id") === id);
  assert.ok(result !== undefined, `expected node ${id}`);
  return result;
}

function edge(env: Env, id: string): SVGGElement {
  const result = Array.from(env.host.querySelectorAll<SVGGElement>("[data-edge-id]"))
    .find((candidate) => candidate.getAttribute("data-edge-id") === id);
  assert.ok(result !== undefined, `expected edge ${id}`);
  return result;
}

function nodeIds(env: Env): string[] {
  return Array.from(env.host.querySelectorAll("[data-node-id]"))
    .map((element) => element.getAttribute("data-node-id")!);
}

function edgeIds(env: Env): string[] {
  return Array.from(env.host.querySelectorAll("[data-edge-id]"))
    .map((element) => element.getAttribute("data-edge-id")!);
}

const a: GraphNodeInput = { id: "a", x: 0, y: 0, width: 100, height: 40, label: "A" };
const b: GraphNodeInput = { id: "b", x: 200, y: 0, width: 100, height: 40, label: "B" };
const c: GraphNodeInput = { id: "c", x: 1000, y: 0, width: 100, height: 40, label: "C" };

test("graph hit-test candidate and stable-id filters compose without changing overlap priority", (t) => {
  const graph = createGraph({
    nodes: [
      { id: "a", x: 0, y: 0, width: 100, height: 40 },
      { id: "b", x: 0, y: 0, width: 100, height: 40 },
    ],
  });
  t.after(() => graph.dispose());
  const [first, second] = graph.nodes();
  assert.equal(graph.hitTest({ x: 20, y: 20 }, "world")?.id, "b");
  assert.equal(graph.hitTest({ x: 20, y: 20 }, { space: "world", nodes: [first!] })?.id, "a");
  assert.equal(graph.hitTest({ x: 20, y: 20 }, { space: "world", visibleIds: new Set<string>(["a"]) })?.id, "a");
  assert.equal(graph.hitTest({ x: 20, y: 20 }, { space: "world", visibleIds: new Set<string>() }), null);
  assert.equal(graph.hitTest({ x: 20, y: 20 }, { space: "world", nodes: [second!] })?.id, "b");
});

test("arc paths are retained conservatively instead of risking false culling", () => {
  const path = "M0 0 A100 100 0 1 1 10 0";
  const distantRect = { left: 1000, top: 1000, right: 1100, bottom: 1100 };
  assert.equal(svgPathIntersectsRect(path, distantRect), true);
});

test("pointer drag pans, wheel zoom preserves its anchor, and node hover/click keep WP2 behavior", (t) => {
  const env = setup(t);
  const graph = createGraph({ nodes: [a, b, c], edges: [{ from: "a", to: "b" }] });
  const view = mountGraphSvg(graph, env.host, { width: 600, height: 400 });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  mockRect(view.element, 10, 20, 600, 400);
  let captures = 0;
  let releases = 0;
  Object.defineProperty(view.element, "setPointerCapture", { value: () => { captures += 1; } });
  Object.defineProperty(view.element, "releasePointerCapture", { value: () => { releases += 1; } });
  view.mount(env.host);
  view.mount(env.host);

  firePointer(env, view.element, "pointerdown", { button: 0, pointerId: 7, clientX: 110, clientY: 120 });
  firePointer(env, view.element, "pointermove", { pointerId: 7, clientX: 130, clientY: 150 });
  assert.deepEqual(graph.viewport(), { x: 20, y: 30, scale: 1 });
  firePointer(env, env.document, "pointermove", { pointerId: 7, clientX: 140, clientY: 160 });
  assert.deepEqual(graph.viewport(), { x: 30, y: 40, scale: 1 }, "document fallback pans once, not twice");
  firePointer(env, env.document, "pointerup", { pointerId: 7, clientX: 140, clientY: 160 });
  assert.equal(captures, 1, "one capture per gesture, not per mount/update");
  assert.equal(releases, 1);

  const anchor = { x: 100, y: 100 };
  const before = graph.viewport();
  const world = {
    x: (anchor.x - before.x) / before.scale,
    y: (anchor.y - before.y) / before.scale,
  };
  fireWheel(env, view.element, { clientX: 110, clientY: 120, deltaY: -100 });
  const after = graph.viewport();
  assert.equal(after.scale, 1.2);
  assert.ok(Math.abs(world.x * after.scale + after.x - anchor.x) < 1e-9);
  assert.ok(Math.abs(world.y * after.scale + after.y - anchor.y) < 1e-9);

  assert.equal(view.hitTest({ x: 20, y: 30 }, "screen")?.id, "a");
  assert.equal(view.hitTest({ x: 1050, y: 30 }, "screen"), null, "culled nodes are not hit-tested");

  const aScreen = {
    x: (a.x + a.width! / 2) * after.scale + after.x,
    y: (a.y + a.height! / 2) * after.scale + after.y,
  };
  firePointer(env, node(env, "a"), "pointerover", {
    clientX: 10 + aScreen.x,
    clientY: 20 + aScreen.y,
  });
  assert.equal(graph.hovered(), "a");
  fireClick(env, node(env, "a"));
  assert.equal(graph.selected(), "a");
  assert.equal(env.document.activeElement, node(env, "a"));
});

test("spatial windowing includes overscan, retains surviving ids, and filters view hit-testing", async (t) => {
  const env = setup(t);
  const graph = createGraph({
    nodes: [
      { ...a, x: 0 },
      { ...b, x: 200 },
      { ...c, x: 400 },
    ],
  });
  const view = mountGraphSvg(graph, env.host, { width: 250, height: 100, windowing: true });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  assert.deepEqual(nodeIds(env), ["a", "b"]);
  const retainedA = node(env, "a");
  const retainedB = node(env, "b");
  assert.equal(view.hitTest({ x: 450, y: 20 }, "world"), null);
  assert.equal(graph.hitTest({ x: 450, y: 20 }, "world")?.id, "c");

  batch(() => graph.viewport.set({ x: -150, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), ["b", "c"]);
  assert.equal(node(env, "b"), retainedB, "surviving node keeps its DOM identity");
  assert.equal(view.hitTest({ x: 450, y: 20 }, "world")?.id, "c");

  batch(() => graph.viewport.set({ x: 0, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), ["a", "b"]);
  assert.equal(node(env, "b"), retainedB);
  assert.notEqual(node(env, "a"), retainedA, "a re-entered node is a new keyed appearance");

  view.dispose();
  const overscanGraph = createGraph({ nodes: [a, b, c] });
  const overscanView = mountGraphSvg(overscanGraph, env.host, {
    width: 150,
    height: 100,
    windowing: { overscan: 100 },
  });
  t.after(() => {
    overscanView.dispose();
    overscanGraph.dispose();
  });
  assert.deepEqual(nodeIds(env), ["a", "b"], "100px overscan reaches b but not c");
  assert.equal(overscanView.visibleNodes().some((item) => item.id === "c"), false);
  overscanView.dispose();

  const fullGraph = createGraph({ nodes: [a, b, c] });
  const fullView = mountGraphSvg(fullGraph, env.host, { width: 150, height: 100, windowing: false });
  t.after(() => {
    fullView.dispose();
    fullGraph.dispose();
  });
  assert.deepEqual(nodeIds(env), ["a", "b", "c"], "windowing:false retains legacy full rendering");
  assert.equal(fullView.hitTest({ x: 1050, y: 20 }, "world")?.id, "c");
});

test("crossing inferred and explicit edges survive while off-window nodes and edges are culled", (t) => {
  const env = setup(t);
  const graph = createGraph({
    nodes: [
      { id: "left", x: -200, y: 0, width: 100, height: 40 },
      { id: "right", x: 500, y: 0, width: 100, height: 40 },
      { id: "far-a", x: 0, y: 500, width: 100, height: 40 },
      { id: "far-b", x: 300, y: 500, width: 100, height: 40 },
    ],
    edges: [
      { id: "inferred-crossing", from: "left", to: "right" },
      { id: "explicit-crossing", from: "left", to: "right", path: "M -100 50 L 300 50" },
      { id: "offscreen", from: "far-a", to: "far-b" },
    ],
  });
  const view = mountGraphSvg(graph, env.host, { width: 200, height: 100, windowing: true });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  assert.deepEqual(nodeIds(env), []);
  assert.deepEqual(edgeIds(env).sort(), ["explicit-crossing", "inferred-crossing"]);
  assert.equal(edge(env, "inferred-crossing").querySelector("path")?.getAttribute("d"), "M-100 20 L500 20");
  assert.equal(edge(env, "explicit-crossing").querySelector("path")?.getAttribute("d"), "M -100 50 L 300 50");
  assert.equal(view.hitTest({ x: -150, y: 20 }, "world"), null);

  view.dispose();
  const staticView = mountGraphSvg(graph, env.host, { mode: "read-only", width: 200, height: 100 });
  t.after(() => staticView.dispose());
  assert.equal(nodeIds(env).length, 4, "static/read-only rendering retains the full snapshot");
  assert.equal(edgeIds(env).length, 3);
  assert.equal(staticView.element.hasAttribute("tabindex"), false);
  assert.match(staticView.element.querySelector("[data-graph-text-equivalent]")?.textContent ?? "", /Node far-a/);
});

test("parallel routed crossing edges survive windowing without endpoint nodes", (t) => {
  const env = setup(t);
  const graph = createGraph({
    nodes: [
      { id: "left", x: -200, y: 0, width: 100, height: 40 },
      { id: "right", x: 500, y: 0, width: 100, height: 40 },
      { id: "far-a", x: 0, y: 500, width: 100, height: 40 },
      { id: "far-b", x: 300, y: 500, width: 100, height: 40 },
    ],
    edges: [
      { id: "cross-a", from: "left", to: "right" },
      { id: "cross-b", from: "left", to: "right" },
      { id: "offscreen", from: "far-a", to: "far-b" },
    ],
  });
  const view = mountGraphSvg(graph, env.host, { width: 200, height: 100, windowing: true });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  assert.deepEqual(nodeIds(env), []);
  assert.deepEqual(edgeIds(env).sort(), ["cross-a", "cross-b"]);
  assert.notEqual(
    edge(env, "cross-a").querySelector("path")?.getAttribute("d"),
    edge(env, "cross-b").querySelector("path")?.getAttribute("d"),
  );
  for (const id of ["cross-a", "cross-b"]) {
    assert.match(edge(env, id).querySelector("path")?.getAttribute("marker-end") ?? "", /^url\(#.*-arrow\)$/);
  }
});

test("focus falls back when its node is culled while selection remains retained", async (t) => {
  const env = setup(t);
  const graph = createGraph({ nodes: [a, { ...b, x: 200 }] });
  const view = mountGraphSvg(graph, env.host, { width: 100, height: 100, windowing: true });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  assert.deepEqual(nodeIds(env), ["a"]);
  assert.equal(view.focusNode("a"), true);
  graph.select("a");
  graph.hover("a");
  const aElement = node(env, "a");
  assert.equal(env.document.activeElement, aElement);

  batch(() => graph.viewport.set({ x: -150, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), ["b"]);
  assert.equal(graph.selected(), "a", "selection is model state and survives culling");
  assert.equal(graph.hovered(), null, "hover is cleared when its node leaves the window");
  assert.equal(env.document.activeElement, node(env, "b"), "focus falls back to the first visible node");
  assert.equal(node(env, "b").getAttribute("tabindex"), "0");
  assert.equal(view.focusNode("a"), false, "a culled node cannot be focused directly");

  batch(() => graph.viewport.set({ x: -1000, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), []);
  assert.equal(graph.selected(), "a");
  assert.equal(env.document.activeElement, view.element, "empty windows retain keyboard access on the root");
});

test("reactive snapshots re-window without remounting the root or surviving node DOM", async (t) => {
  const env = setup(t);
  const source = signal<GraphSnapshotInput>({
    nodes: [{ ...a, x: 0 }, { ...b, x: 200 }, { ...c, x: 400 }],
    edges: [{ id: "ac", from: "a", to: "c" }],
  });
  const view = mountGraphSvg(source, env.host, { width: 250, height: 100, windowing: true });
  t.after(() => view.dispose());
  const root = view.element;
  const retainedB = node(env, "b");
  assert.deepEqual(nodeIds(env), ["a", "b"]);
  assert.deepEqual(edgeIds(env), ["ac"]);

  source.set({
    nodes: [
      { ...a, x: 0, label: "A2" },
      { ...b, x: 200, label: "B2" },
      { ...c, x: 400 },
      { id: "d", x: 600, y: 0, width: 100, height: 40 },
    ],
    edges: [
      { id: "ac", from: "a", to: "c" },
      { id: "cd", from: "c", to: "d" },
    ],
  });
  await settle();
  assert.equal(view.element, root);
  assert.equal(node(env, "b"), retainedB);
  assert.match(node(env, "b").querySelector(".ordito-graph-node-label")?.textContent ?? "", /B2/);

  batch(() => view.graph.viewport.set({ x: -150, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), ["b", "c"]);
  assert.equal(node(env, "b"), retainedB);
  assert.deepEqual(edgeIds(env), ["ac"]);

  batch(() => view.graph.viewport.set({ x: -700, y: 0, scale: 1 }));
  await settle();
  assert.deepEqual(nodeIds(env), ["d"]);
  assert.deepEqual(edgeIds(env), [], "edges outside the new window are evicted");
  assert.equal(view.element, root);
});

test("1,000-node graph keeps rendered DOM and hit-testing bounded at both ends", async (t) => {
  const env = setup(t);
  const nodes: GraphNodeInput[] = Array.from({ length: 1000 }, (_, index) => ({
    id: `n${index}`,
    x: index * 150,
    y: 0,
    width: 100,
    height: 40,
  }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: `e${index}`,
    from: nodes[index]!.id,
    to: node.id,
  }));
  const graph = createGraph({ nodes, edges });
  const view = mountGraphSvg(graph, env.host, { width: 200, height: 100, windowing: true });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  const root = view.element;
  assert.equal(graph.nodes().length, 1000);
  assert.ok(view.visibleNodes().length <= 3);
  assert.ok(nodeIds(env).length <= 3);
  assert.ok(edgeIds(env).length <= 3);

  batch(() => view.graph.viewport.set({ x: -149800, y: 0, scale: 1 }));
  await settle();
  assert.equal(view.element, root);
  assert.ok(nodeIds(env).includes("n999"));
  assert.ok(nodeIds(env).length <= 3);
  assert.ok(edgeIds(env).length <= 3);
  assert.equal(view.hitTest({ x: 149900, y: 20 }, "world")?.id, "n999");
  assert.equal(view.hitTest({ x: 50, y: 20 }, "world"), null, "off-window hit-testing does not scan n0");
});

test("disposal cancels an active document drag and releases its pointer capture", (t) => {
  const env = setup(t);
  const graph = createGraph({ nodes: [a, b] });
  const view = mountGraphSvg(graph, env.host);
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  let releases = 0;
  Object.defineProperty(view.element, "setPointerCapture", { value: () => {} });
  Object.defineProperty(view.element, "releasePointerCapture", { value: () => { releases += 1; } });
  firePointer(env, view.element, "pointerdown", { button: 0, pointerId: 11, clientX: 10, clientY: 10 });
  const before = graph.viewport();
  view.dispose();
  view.dispose();
  assert.equal(releases, 1);
  firePointer(env, env.document, "pointermove", { pointerId: 11, clientX: 100, clientY: 100 });
  firePointer(env, env.document, "pointerup", { pointerId: 11, clientX: 100, clientY: 100 });
  assert.deepEqual(graph.viewport(), before);
  assert.equal(graph.disposed, false);
});

test("keyboard viewport shortcuts coexist with node navigation and disposal removes pointer listeners", async (t) => {
  const env = setup(t);
  const graph = createGraph({ nodes: [a, b] });
  const view = mountGraphSvg(graph, env.host, { width: 600, height: 400, panStep: 25, zoomStep: 2 });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  fireKey(env, view.element, "ArrowRight", { shiftKey: true });
  assert.deepEqual(graph.viewport(), { x: 25, y: 0, scale: 1 });
  fireKey(env, view.element, "+");
  assert.equal(graph.viewport().scale, 2);
  fireKey(env, view.element, "0");
  assert.deepEqual(graph.viewport(), { x: 0, y: 0, scale: 1 });

  const aElement = node(env, "a");
  batch(() => aElement.focus());
  fireKey(env, aElement, "ArrowRight");
  assert.equal(env.document.activeElement, node(env, "b"), "unshifted arrows still move node focus");
  fireKey(env, node(env, "b"), "ArrowRight", { shiftKey: true });
  assert.deepEqual(graph.viewport(), { x: 25, y: 0, scale: 1 }, "shift+arrow pans instead of moving focus");

  const retainedRoot = view.element;
  const retainedNode = node(env, "b");
  const before = graph.viewport();
  view.dispose();
  view.dispose();
  firePointer(env, retainedRoot, "pointerdown", { button: 0, pointerId: 9, clientX: 10, clientY: 10 });
  firePointer(env, retainedRoot, "pointermove", { pointerId: 9, clientX: 100, clientY: 100 });
  fireWheel(env, retainedRoot, { clientX: 10, clientY: 10, deltaY: -100 });
  fireKey(env, retainedRoot, "+");
  fireClick(env, retainedNode);
  assert.deepEqual(graph.viewport(), before);
  assert.equal(graph.selected(), null);
  assert.equal(graph.disposed, false, "caller-owned graph remains alive after view disposal");
  await settle();
});
