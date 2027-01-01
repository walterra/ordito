import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { waitFor } from "@orditojs/core/testing";
import { generate, encodeTelemetry } from "../scripts/generate-data.mjs";

test("resource fetching is reactive during load and refresh, and disposal is clean", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost:4173/",
    pretendToBeVisual: true,
  });
  const saved = {};
  for (const key of [
    "window",
    "document",
    "DOMParser",
    "HTMLElement",
    "Node",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "CustomEvent",
  ]) {
    saved[key] = globalThis[key];
    if (key === "window") globalThis.window = dom.window;
    else globalThis[key] = dom.window[key];
  }

  const bytes = encodeTelemetry(generate(64));
  const response = () => new Response(bytes, { status: 200 });
  const pending = [];
  const fetchImpl = () => new Promise((resolve) => pending.push(resolve));
  let dispose = () => {};

  try {
    const { mountExplorer } = await import("../src/app.js");
    const root = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(root);
    dispose = mountExplorer(root, {
      dataUrl: "fixture.bin",
      resourceKey: "million-rows-resource-state-test",
      fetchImpl,
    });

    await waitFor(() => pending.length === 1);
    assert.equal(root.getAttribute("aria-busy"), "true");
    assert.equal(root.dataset.fetching, "true");
    assert.ok(root.querySelector('[data-testid="loading"]'));
    pending.shift()(response());
    await waitFor(() => root.querySelectorAll('[data-testid="row"]').length > 0);
    assert.equal(root.getAttribute("aria-busy"), "false");
    assert.equal(root.querySelector('[data-testid="resource-state"]').textContent, "ready");

    // A refresh keeps the old rows visible while Resource.fetching is true.
    root.querySelector('[data-testid="refresh"]').dispatchEvent(
      new dom.window.Event("click", { bubbles: true }),
    );
    await waitFor(() => pending.length === 1 && root.dataset.fetching === "true");
    assert.equal(root.querySelector('[data-testid="resource-state"]').textContent, "refreshing");
    assert.ok(root.querySelectorAll('[data-testid="row"]').length > 0);
    pending.shift()(response());
    await waitFor(() => root.dataset.fetching === "false" && root.querySelectorAll('[data-testid="row"]').length > 0);
    assert.equal(root.querySelector('[data-testid="resource-state"]').textContent, "ready");

    dispose();
    dispose = () => {};
    assert.equal(root.childNodes.length, 0);
    assert.equal(root.hasAttribute("aria-busy"), false);
  } finally {
    dispose();
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
    dom.window.close();
  }
});
