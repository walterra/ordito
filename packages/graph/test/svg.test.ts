import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  batch,
  effectScope,
  mount,
  signal,
} from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import {
  createGraph,
  GRAPH_SVG_NAMESPACE,
  graphSvg,
  mountGraphSvg,
  type GraphEdgeInput,
  type GraphNodeInput,
  type GraphSnapshotInput,
  type GraphSvgView,
} from "../src/index.ts";

// jsdom is a dev-only test dependency; the renderer itself has no DOM dependency
// beyond the host document supplied by the consumer.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & {
      DOMParser: typeof DOMParser;
      KeyboardEvent: typeof KeyboardEvent;
      Event: typeof Event;
    };
  };
};

interface Env {
  readonly window: Window & {
    DOMParser: typeof DOMParser;
    KeyboardEvent: typeof KeyboardEvent;
    Event: typeof Event;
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

const a: GraphNodeInput = {
  id: "a",
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  label: "A",
  status: "ready",
};
const b: GraphNodeInput = {
  id: "b",
  x: 200,
  y: 0,
  width: 100,
  height: 40,
  label: "B",
  status: "pending",
};

function makeGraph() {
  return createGraph({
    nodes: [a, b],
    edges: [{ id: "ab", from: "a", to: "b", label: "depends" }],
  });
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

function label(env: Env, id: string): string | null {
  return node(env, id).querySelector(".ordito-graph-node-label")?.textContent ?? null;
}

function fireKey(env: Env, element: Element, key: string): void {
  batch(() => {
    element.dispatchEvent(new env.window.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    }));
  });
}

function fireClick(env: Env, element: Element): void {
  batch(() => {
    element.dispatchEvent(new env.window.Event("click", { bubbles: true, cancelable: true }));
  });
}

function focus(element: Element): void {
  const target = element as Element & { focus?: () => void };
  batch(() => target.focus?.());
}

test("reactive snapshots retain the root and keyed node/edge DOM identity", async (t) => {
  const env = setup(t);
  const source = signal<GraphSnapshotInput>({
    nodes: [a, b],
    edges: [{ id: "ab", from: "a", to: "b", label: "old" }],
  });
  const view = mountGraphSvg(source, env.host, { title: "Run graph" });
  t.after(() => view.dispose());
  const root = view.element;
  assert.equal(root.getAttribute("aria-labelledby"), root.querySelector("title")?.id);
  const originalA = node(env, "a");
  const originalB = node(env, "b");
  const originalEdge = edge(env, "ab");

  source.set({
    nodes: [{ ...a, label: "A2", status: "running" }, b],
    edges: [{ id: "ab", from: "a", to: "b", label: "new", path: "M1 2 L3 4" }],
  });
  await settle();

  assert.equal(view.element, root, "snapshot version does not remount the SVG root");
  assert.equal(node(env, "a"), originalA, "node identity is retained by id");
  assert.equal(node(env, "b"), originalB, "unchanged node identity is retained");
  assert.equal(edge(env, "ab"), originalEdge, "edge identity is retained by id");
  assert.equal(label(env, "a"), "A2");
  assert.match(node(env, "a").querySelector(".ordito-graph-node-status")?.textContent ?? "", /running/);
  assert.equal(edge(env, "ab").querySelector("path")?.getAttribute("d"), "M1 2 L3 4");
  assert.match(edge(env, "ab").textContent ?? "", /new/);
});

test("reactive node and edge collections are accepted by the view", async (t) => {
  const env = setup(t);
  const nodes = signal<GraphNodeInput[]>([a, b]);
  const edges = signal<GraphEdgeInput[]>([{ from: "a", to: "b" }]);
  const view = mountGraphSvg({ nodes, edges }, env.host);
  t.after(() => view.dispose());

  nodes.set([a, b, { id: "c", x: 400, y: 0, width: 100, height: 40, label: "C" }]);
  edges.set([{ from: "a", to: "b" }, { id: "bc", from: "b", to: "c" }]);
  await settle();

  assert.deepEqual(
    Array.from(env.host.querySelectorAll("[data-node-id]")).map((element) => element.getAttribute("data-node-id")),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    Array.from(env.host.querySelectorAll("[data-edge-id]")).map((element) => element.getAttribute("data-edge-id")),
    ["a->b", "bc"],
  );
});

test("SVG namespaces, text labels, status cues, and accessible names are correct", (t) => {
  const env = setup(t);
  const view = mountGraphSvg({
    nodes: [{ ...a, label: "<b>A</b>", status: "running" }, b],
    edges: [{ from: "a", to: "b", label: "depends", status: "failed" }],
  }, env.host);
  t.after(() => view.dispose());

  const elements = [view.element, ...Array.from(view.element.querySelectorAll("*"))];
  for (const element of elements) {
    assert.equal(element.namespaceURI, GRAPH_SVG_NAMESPACE, `${element.localName} must be SVG namespaced`);
  }
  assert.equal(view.element.querySelector("b"), null, "label markup is text, not parsed HTML");
  assert.match(view.element.textContent ?? "", /<b>A<\/b>/);
  assert.equal(node(env, "a").getAttribute("role"), "button");
  assert.equal(node(env, "a").getAttribute("aria-label"), "Node <b>A</b>, status running");
  assert.match(node(env, "a").querySelector(".ordito-graph-node-status")?.textContent ?? "", /▶ running/);
  assert.match(edge(env, "a->b").textContent ?? "", /depends/);
  assert.match(edge(env, "a->b").textContent ?? "", /✕ failed/);
});

test("inferred edges join boundaries, follow manual positions, and preserve explicit paths", async (t) => {
  const env = setup(t);
  const view = mountGraphSvg({
    nodes: [a, b],
    edges: [
      { id: "inferred", from: "a", to: "b" },
      { id: "explicit", from: "a", to: "b", path: "M 1 2 C 3 4 5 6 7 8" },
    ],
  }, env.host);
  t.after(() => view.dispose());

  assert.equal(edge(env, "inferred").querySelector("path")?.getAttribute("d"), "M100 20 L200 20");
  assert.equal(edge(env, "explicit").querySelector("path")?.getAttribute("d"), "M 1 2 C 3 4 5 6 7 8");

  view.graph.setPosition("b", 300, 0);
  await settle();
  assert.equal(edge(env, "inferred").querySelector("path")?.getAttribute("d"), "M100 20 L300 20");
  assert.equal(edge(env, "explicit").querySelector("path")?.getAttribute("d"), "M 1 2 C 3 4 5 6 7 8");
});

test("interactive nodes provide roving tabindex, keyboard focus, and selection", (t) => {
  const env = setup(t);
  const graph = makeGraph();
  const view = mountGraphSvg(graph, env.host);
  t.after(() => {
    view.dispose();
    graph.dispose();
  });
  const aElement = node(env, "a");
  const bElement = node(env, "b");

  assert.equal(aElement.getAttribute("tabindex"), "0");
  assert.equal(bElement.getAttribute("tabindex"), "-1");
  assert.equal(aElement.getAttribute("aria-pressed"), "false");
  focus(aElement);
  fireKey(env, aElement, "ArrowRight");
  assert.equal(env.document.activeElement, bElement);
  assert.equal(bElement.getAttribute("tabindex"), "0");
  assert.equal(aElement.getAttribute("tabindex"), "-1");

  fireKey(env, bElement, "Enter");
  assert.equal(graph.selected(), "b");
  assert.equal(bElement.getAttribute("aria-pressed"), "true");
  fireKey(env, bElement, "Escape");
  assert.equal(graph.selected(), null);
  assert.equal(bElement.getAttribute("aria-pressed"), "false", "false ARIA values remain strings");
  fireKey(env, bElement, " ");
  assert.equal(graph.selected(), "b", "Space selects the focused node");
  fireKey(env, bElement, "Escape");
  assert.equal(graph.selected(), null);
});

test("static/read-only mode has no tab stops or interaction listeners and includes text equivalent", (t) => {
  const env = setup(t);
  const graph = makeGraph();
  const view = mountGraphSvg(graph, env.host, {
    mode: "read-only",
    title: "Static graph",
    ariaLabel: "Static accessible graph",
    description: "A description",
    instructions: "Read only",
  });
  t.after(() => {
    view.dispose();
    graph.dispose();
  });

  assert.equal(view.mode, "static");
  assert.equal(view.element.getAttribute("role"), "img");
  assert.equal(view.element.getAttribute("aria-label"), "Static accessible graph");
  assert.equal(view.element.getAttribute("aria-labelledby"), null);
  assert.equal(view.element.querySelectorAll("[tabindex]").length, 0);
  assert.equal(view.element.querySelectorAll("[role='button']").length, 0);
  const equivalent = view.element.querySelector("[data-graph-text-equivalent]")?.textContent ?? "";
  assert.match(equivalent, /Node A \(status: ready\)/);
  assert.match(equivalent, /Node B \(status: pending\)/);
  assert.match(equivalent, /Edge depends/);
  batch(() => {
    graph.setSnapshot({
      nodes: [{ ...a, label: "A2", status: "running" }, b],
      edges: graph.edges(),
    });
  });
  assert.match(
    view.element.querySelector("[data-graph-text-equivalent]")?.textContent ?? "",
    /Node A2 \(status: running\)/,
  );
  fireClick(env, node(env, "a"));
  fireKey(env, node(env, "a"), "Enter");
  assert.equal(graph.selected(), null, "static nodes do not invoke interaction handlers");
});

test("view and model validation reject invalid input without mounting partial DOM", (t) => {
  const env = setup(t);
  assert.throws(() => mountGraphSvg({ nodes: [a, a] }, env.host), /duplicate node id/);
  assert.throws(
    () => mountGraphSvg({ nodes: [a], edges: [{ from: "a", to: "missing" }] }, env.host),
    /unknown target node/,
  );
  assert.throws(
    () => mountGraphSvg({ nodes: [a, b], edges: [{ from: "a", to: "b", path: "" }] }, env.host),
    /path must be a non-empty string/,
  );
  assert.throws(
    () => mountGraphSvg({ nodes: [a] }, env.host, { mode: "invalid" as never }),
    /SVG mode/,
  );
  assert.equal(env.host.querySelector("svg"), null);
});

test("disposal is idempotent, prevents duplicate mounts, and stops listeners and effects", async (t) => {
  const env = setup(t);
  const source = signal<GraphSnapshotInput>({ nodes: [a, b], edges: [{ from: "a", to: "b" }] });
  const view = mountGraphSvg(source, env.host);
  const retainedNode = node(env, "a");
  const retainedLabel = retainedNode.querySelector(".ordito-graph-node-label")?.textContent;

  view.mount(env.host);
  view.mount(env.host);
  assert.equal(env.host.querySelectorAll("svg").length, 1);
  view.dispose();
  view.dispose();
  assert.equal(view.disposed, true);
  assert.equal(view.graph.disposed, true, "internally created graph is disposed");
  assert.equal(view.focusNode("a"), false, "disposed views cannot focus nodes");
  assert.equal(env.host.querySelector("svg"), null);
  assert.throws(() => view.mount(env.host), /disposed/);

  source.set({ nodes: [{ ...a, label: "after dispose" }, b] });
  await settle();
  assert.equal(retainedNode.querySelector(".ordito-graph-node-label")?.textContent, retainedLabel);
  fireClick(env, retainedNode);
  fireKey(env, retainedNode, "Enter");
  assert.equal(view.graph.selected(), null, "disposed listeners do not select nodes");
});

test("graphSvg keeps core mount disposal semantics for raw templates", (t) => {
  const env = setup(t);
  const template = graphSvg({ nodes: [a] });
  t.after(() => template.dispose());
  const dispose = mount(template, env.host);
  assert.equal(env.host.querySelectorAll("svg").length, 1);
  dispose();
  dispose();
  assert.equal(template.disposed, true);
  assert.equal(env.host.querySelectorAll("svg").length, 1, "core mount leaves adopted DOM in place");
});

test("arrowheads, haloed labels, waypoint updates, visibility overrides, and fixed sizing are deterministic", async (t) => {
  const env = setup(t);
  const source = signal<GraphSnapshotInput>({
    nodes: [a, b],
    edges: [{
      id: "route",
      from: "a",
      to: "b",
      waypoints: [{ x: 150, y: 60 }],
      label: "route",
      status: "ready",
    }],
  });
  const view = mountGraphSvg(source, env.host, {
    width: 320,
    height: 180,
    responsive: false,
    windowing: false,
  });
  t.after(() => view.dispose());

  const marker = view.element.querySelector("marker[data-graph-arrowhead]");
  assert.ok(marker !== null);
  const edgeElement = edge(env, "route");
  const path = edgeElement.querySelector(".ordito-graph-edge-path")!;
  assert.match(path.getAttribute("d") ?? "", /L150 60/);
  assert.equal(path.getAttribute("marker-end"), `url(#${marker.id})`);
  assert.match(view.element.getAttribute("style") ?? "", /width:\s*320px/);
  assert.match(view.element.getAttribute("style") ?? "", /height:\s*180px/);
  assert.equal(view.element.getAttribute("data-graph-responsive"), "false");
  for (const text of edgeElement.querySelectorAll(".ordito-graph-edge-label, .ordito-graph-edge-status")) {
    assert.equal(text.getAttribute("paint-order"), "stroke");
    assert.equal(text.getAttribute("stroke"), "white");
    assert.equal(text.getAttribute("font-size"), "12");
  }

  batch(() => source.set({
    nodes: [a, b],
    edges: [{
      id: "route",
      from: "a",
      to: "b",
      waypoints: [{ x: 160, y: 70 }],
      label: "route",
      status: "ready",
      labelVisible: false,
    }],
  }));
  await settle();
  assert.equal(edge(env, "route"), edgeElement, "routing and visibility updates retain edge DOM identity");
  assert.match(path.getAttribute("d") ?? "", /L160 70/);
  assert.equal(edgeElement.getAttribute("data-label-visible"), "false");
  assert.equal(edgeElement.querySelector(".ordito-graph-edge-label")?.getAttribute("display"), "none");
  assert.equal(edgeElement.querySelector(".ordito-graph-edge-status")?.getAttribute("display"), "none");

  batch(() => source.set({
    nodes: [a, b],
    edges: [{
      id: "route",
      from: "a",
      to: "b",
      waypoints: [{ x: 160, y: 70 }],
      label: "route",
      status: "ready",
      labelPosition: { x: 33, y: 44 },
    }],
  }));
  await settle();
  assert.equal(edgeElement.getAttribute("data-label-visible"), "true");
  assert.equal(edgeElement.querySelector(".ordito-graph-edge-label")?.getAttribute("x"), "33");
  assert.equal(edgeElement.querySelector(".ordito-graph-edge-label")?.getAttribute("y"), "37");

  const responsiveView = mountGraphSvg({ nodes: [a] }, env.host, { responsive: true });
  t.after(() => responsiveView.dispose());
  assert.equal(responsiveView.element.getAttribute("data-graph-responsive"), "true");
  assert.match(responsiveView.element.getAttribute("style") ?? "", /width:\s*100%/);
});

test("scope disposal tears down a view without disposing a caller-owned graph", (t) => {
  const env = setup(t);
  const graph = makeGraph();
  const scope = effectScope();
  let view: GraphSvgView | undefined;
  scope.run(() => {
    view = mountGraphSvg(graph, env.host);
  });
  t.after(() => {
    scope.dispose();
    view?.dispose();
    graph.dispose();
  });

  scope.dispose();
  assert.equal(view?.disposed, true);
  assert.equal(graph.disposed, false, "caller-owned graph remains alive");
  assert.equal(env.host.querySelector("svg"), null);
});
