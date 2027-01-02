import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { batch } from "@orditojs/core";
import { settle } from "@orditojs/core/testing";
import { GRAPH_SVG_NAMESPACE } from "../src/index.ts";
import {
  createSdlcFixture,
  mountSdlcFixture,
  sdlcFixtureSnapshot,
} from "../examples/sdlc.ts";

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
  readonly interactiveParent: Element;
  readonly readOnlyParent: Element;
}

function setup(t: TestContext): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  const interactiveParent = dom.window.document.createElement("div");
  const readOnlyParent = dom.window.document.createElement("div");
  dom.window.document.body.append(interactiveParent, readOnlyParent);
  t.after(() => dom.window.close());
  return { window: dom.window, document: dom.window.document, interactiveParent, readOnlyParent };
}

function node(env: Env, id: string, parent: Element = env.interactiveParent): SVGGElement {
  const result = Array.from(parent.querySelectorAll<SVGGElement>("[data-node-id]"))
    .find((candidate) => candidate.getAttribute("data-node-id") === id);
  assert.ok(result !== undefined, `expected node ${id}`);
  return result;
}

function nodeIds(parent: Element): string[] {
  return Array.from(parent.querySelectorAll("[data-node-id]"))
    .map((element) => element.getAttribute("data-node-id")!);
}

function edgeIds(parent: Element): string[] {
  return Array.from(parent.querySelectorAll("[data-edge-id]"))
    .map((element) => element.getAttribute("data-edge-id")!);
}

function click(env: Env, target: Element): void {
  batch(() => target.dispatchEvent(new env.window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  })));
}

test("SDLC fixture data has stable ids, statuses, labels, and explicit/inferred edges", (t) => {
  const fixture = createSdlcFixture();
  t.after(() => fixture.graph.dispose());

  assert.deepEqual(fixture.graph.nodes().map((node) => node.id), [
    "plan",
    "build",
    "test-unit",
    "test-integration",
    "security-scan",
    "approve-release",
    "dead-letter",
    "deploy-staging",
    "deploy-production",
    "verify-release",
    "rollback",
  ]);
  assert.equal(fixture.graph.node("test-integration")?.label, "Integration tests");
  assert.equal(fixture.graph.node("test-integration")?.status, "running");
  assert.equal(fixture.graph.node("security-scan")?.status, "blocked");
  assert.equal(fixture.graph.node("dead-letter")?.status, "failed");
  assert.equal(fixture.graph.node("rollback")?.status, "cancelled");
  assert.equal(fixture.graph.edge("plan->build")?.from, "plan", "omitted edge id is inferred");
  assert.equal(fixture.graph.edge("build-to-unit")?.path, "M 400 102 C 440 102 460 62 500 62");
  assert.equal(fixture.graph.edge("build-to-integration")?.path, undefined, "other edges use inferred geometry");
  assert.equal(fixture.graph.edge("retry-after-dead-letter")?.metadata?.kind, "retry");

  const originalPlan = fixture.graph.node("plan");
  fixture.setStatus("test-integration", "succeeded");
  assert.equal(fixture.graph.node("test-integration")?.status, "succeeded");
  assert.equal(fixture.graph.node("plan"), originalPlan, "unchanged records retain identity");
  assert.throws(() => fixture.setStatus("missing", "pending"), /unknown node id/);

  fixture.reset();
  assert.equal(fixture.graph.node("test-integration")?.status, "running");
  assert.deepEqual(fixture.graph.viewport(), { x: 0, y: 0, scale: 1 });
  assert.equal(fixture.graph.selected(), null);
  assert.equal(fixture.graph.hovered(), null);
  assert.equal(sdlcFixtureSnapshot.nodes.length, 11, "fixture data is not mutated by edits");
});

test("mounted SDLC fixture exercises SVG selection, hover, reactive status, and windowing", async (t) => {
  const env = setup(t);
  const fixture = mountSdlcFixture(env.interactiveParent, env.readOnlyParent);
  t.after(() => fixture.dispose());

  assert.equal(fixture.interactive.element.namespaceURI, GRAPH_SVG_NAMESPACE);
  assert.equal(fixture.interactive.element.getAttribute("data-graph-mode"), "interactive");
  assert.equal(fixture.interactive.element.getAttribute("data-graph-windowing"), "true");
  assert.notEqual(fixture.readOnly.graph, fixture.graph, "the views own independent viewports");
  const initialIds = nodeIds(env.interactiveParent);
  assert.ok(initialIds.includes("plan"));
  assert.ok(!initialIds.includes("deploy-production"), "off-window nodes are culled");
  assert.ok(initialIds.length < fixture.graph.nodes().length);

  const build = node(env, "build");
  batch(() => build.dispatchEvent(new env.window.MouseEvent("pointerover", {
    bubbles: true,
    clientX: 295,
    clientY: 72,
  })));
  assert.equal(fixture.graph.hovered(), "build");
  click(env, node(env, "plan"));
  assert.equal(fixture.graph.selected(), "plan");
  assert.equal(node(env, "plan").getAttribute("aria-pressed"), "true");

  fixture.setStatus("test-integration", "succeeded");
  await settle();
  assert.match(
    node(env, "test-integration").querySelector(".ordito-graph-node-status")?.textContent ?? "",
    /✓ succeeded/,
  );
  assert.match(
    node(env, "test-integration", env.readOnlyParent).querySelector(".ordito-graph-node-status")?.textContent ?? "",
    /✓ succeeded/,
    "the independent static graph receives the same reactive fixture update",
  );

  const staticViewport = fixture.readOnly.graph.viewport();
  const staticTransform = fixture.readOnly.element.querySelector("[data-graph-viewport]")?.getAttribute("transform");
  batch(() => fixture.graph.pan(-600, 0));
  await settle();
  assert.ok(nodeIds(env.interactiveParent).includes("deploy-production"));
  assert.ok(!nodeIds(env.interactiveParent).includes("plan"));
  assert.equal(fixture.graph.selected(), "plan", "selection is model state and survives culling");
  assert.ok(fixture.interactive.visibleNodes().length < fixture.graph.nodes().length);

  fixture.graph.zoom(1.2, { x: 300, y: 150 });
  await settle();
  assert.equal(fixture.graph.viewport().scale, 1.2);
  assert.deepEqual(fixture.readOnly.graph.viewport(), staticViewport, "interactive zoom does not move the static view");
  assert.equal(
    fixture.readOnly.element.querySelector("[data-graph-viewport]")?.getAttribute("transform"),
    staticTransform,
    "the static SVG transform stays unchanged",
  );
  fixture.graph.resetViewport();
  await settle();
  assert.deepEqual(fixture.graph.viewport(), { x: 0, y: 0, scale: 1 });
  assert.deepEqual(fixture.readOnly.graph.viewport(), staticViewport);
});

test("SDLC fixture provides a complete static/read-only representation", (t) => {
  const env = setup(t);
  const fixture = mountSdlcFixture(env.interactiveParent, env.readOnlyParent);
  t.after(() => fixture.dispose());

  assert.equal(fixture.readOnly.mode, "static");
  assert.equal(fixture.readOnly.element.getAttribute("role"), "img");
  assert.equal(nodeIds(env.readOnlyParent).length, fixture.graph.nodes().length);
  assert.equal(edgeIds(env.readOnlyParent).length, fixture.graph.edges().length);
  assert.equal(env.readOnlyParent.querySelectorAll("[tabindex]").length, 0);
  assert.equal(env.readOnlyParent.querySelectorAll("[role='button']").length, 0);
  const equivalent = env.readOnlyParent.querySelector("[data-graph-text-equivalent]")?.textContent ?? "";
  assert.match(equivalent, /Node Integration tests \(status: running\)/);
  assert.match(equivalent, /Edge retry/);
  assert.match(equivalent, /Node Rollback \(status: cancelled\)/);

  click(env, node(env, "plan", env.readOnlyParent));
  assert.equal(fixture.graph.selected(), null, "static nodes have no selection handler");
});

test("interactive fixture fills its host while the static fixture remains fixed-size and readable", (t) => {
  const env = setup(t);
  const fixture = mountSdlcFixture(env.interactiveParent, env.readOnlyParent);
  t.after(() => fixture.dispose());

  assert.equal(fixture.interactive.element.getAttribute("data-graph-responsive"), "true");
  assert.match(fixture.interactive.element.getAttribute("style") ?? "", /width:\s*100%/);
  assert.match(fixture.interactive.element.getAttribute("style") ?? "", /height:\s*auto/);
  assert.equal(fixture.readOnly.element.getAttribute("data-graph-responsive"), "false");
  assert.match(fixture.readOnly.element.getAttribute("style") ?? "", /width:\s*1580px/);
  assert.match(fixture.readOnly.element.getAttribute("style") ?? "", /height:\s*450px/);
  assert.equal((env.readOnlyParent as HTMLElement).style.overflow, "auto");

  const labels = edgeLabelBoxes(env.readOnlyParent);
  for (let first = 0; first < labels.length; first += 1) {
    for (let second = first + 1; second < labels.length; second += 1) {
      assert.equal(
        boxesOverlap(labels[first]!, labels[second]!, 2),
        false,
        `${labels[first]!.id} and ${labels[second]!.id} labels must not overlap`,
      );
    }
    for (const node of nodeBoxes(env.readOnlyParent)) {
      assert.equal(
        boxesOverlap(labels[first]!, node, 5),
        false,
        `${labels[first]!.id} label must clear ${node.id}`,
      );
    }
  }
  const retry = labels.find((box) => box.id === "retry-after-dead-letter")!;
  const deadLetter = labels.find((box) => box.id === "integration-to-dead-letter")!;
  assert.notEqual(`${retry.x},${retry.y}`, `${deadLetter.x},${deadLetter.y}`);
});

interface TestBox {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function boxesOverlap(a: TestBox, b: TestBox, padding = 0): boolean {
  return (
    Math.min(a.right + padding, b.right) - Math.max(a.left - padding, b.left) > 0 &&
    Math.min(a.bottom + padding, b.bottom) - Math.max(a.top - padding, b.top) > 0
  );
}

function edgeLabelBoxes(parent: Element): TestBox[] {
  return Array.from(parent.querySelectorAll<SVGGElement>("[data-edge-id]")).map((edge) => {
    const label = edge.querySelector(".ordito-graph-edge-label")!;
    const status = edge.querySelector(".ordito-graph-edge-status")!;
    const labelText = label.textContent ?? "";
    const statusText = status.textContent ?? "";
    const x = Number(label.getAttribute("x"));
    const labelY = Number(label.getAttribute("y"));
    const statusY = Number(status.getAttribute("y"));
    const hasLabel = labelText.length > 0;
    const hasStatus = statusText.length > 0;
    const y = hasLabel && hasStatus
      ? (labelY + statusY) / 2
      : hasLabel ? labelY - 12 * 0.35 : statusY - 12 * 0.35;
    const width = Math.max(labelText.length, statusText.length) * 12 * 0.58 + 8;
    const height = (Number(hasLabel) + Number(hasStatus)) * 14 + 8;
    return {
      id: edge.getAttribute("data-edge-id")!,
      x,
      y,
      left: x - width / 2,
      right: x + width / 2,
      top: y - height / 2,
      bottom: y + height / 2,
    };
  });
}

function nodeBoxes(parent: Element): TestBox[] {
  return Array.from(parent.querySelectorAll<SVGGElement>("[data-node-id]")).map((node) => {
    const rect = node.querySelector("rect")!;
    const x = Number(rect.getAttribute("x"));
    const y = Number(rect.getAttribute("y"));
    const width = Number(rect.getAttribute("width"));
    const height = Number(rect.getAttribute("height"));
    return {
      id: node.getAttribute("data-node-id")!,
      x: x + width / 2,
      y: y + height / 2,
      left: x,
      right: x + width,
      top: y,
      bottom: y + height,
    };
  });
}
