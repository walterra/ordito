import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { waitFor } from "@orditojs/core/testing";
import { generate, encodeTelemetry } from "../scripts/generate-data.mjs";

const GLOBAL_KEYS = [
  "window",
  "document",
  "DOMParser",
  "HTMLElement",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "CustomEvent",
];

async function withDom(run) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost:4173/",
    pretendToBeVisual: true,
  });
  const saved = {};
  for (const key of GLOBAL_KEYS) {
    saved[key] = globalThis[key];
    if (key === "window") globalThis.window = dom.window;
    else globalThis[key] = dom.window[key];
  }

  let disposeAllExplorers = () => {};
  try {
    const appModule = await import("../src/app.js");
    disposeAllExplorers = appModule.disposeAllExplorers;
    await run({ dom, mountExplorer: appModule.mountExplorer });
  } finally {
    disposeAllExplorers();
    for (const key of GLOBAL_KEYS) {
      if (saved[key] === undefined) delete globalThis[key];
      else globalThis[key] = saved[key];
    }
    dom.window.close();
  }
}

test("loading progress advances with streamed bytes without remounting", async () => {
  await withDom(async ({ dom, mountExplorer }) => {
    const bytes = new Uint8Array(encodeTelemetry(generate(64)));
    const split = Math.floor(bytes.byteLength / 2);
    let streamController;
    const body = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });
    const root = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(root);
    const dispose = mountExplorer(root, {
      dataUrl: "progress.bin",
      resourceKey: "million-rows-loading-progress-stream-test",
      fetchImpl: async () => new Response(body, {
        status: 200,
        headers: { "content-length": String(bytes.byteLength) },
      }),
    });

    try {
      await waitFor(() => root.querySelector('[data-testid="loading-progress"]'));
      const container = root.querySelector('[data-testid="loading-progress-container"]');
      const progress = root.querySelector('[data-testid="loading-progress"]');
      assert.equal(container.getAttribute("data-indeterminate"), "true");
      assert.ok(root.querySelector('[data-testid="loading-spinner"]'));

      streamController.enqueue(bytes.slice(0, split));
      await waitFor(() => {
        const value = Number(progress.getAttribute("value"));
        return value > 0 && value < 1;
      });
      assert.equal(root.querySelector('[data-testid="loading-progress"]'), progress);
      assert.equal(container.hasAttribute("data-indeterminate"), false);
      assert.match(root.querySelector('[data-testid="loading-progress-label"]').textContent, /\//);

      streamController.enqueue(bytes.slice(split));
      streamController.close();
      await waitFor(() => root.querySelectorAll('[data-testid="row"]').length > 0);
      assert.equal(root.querySelector('[data-testid="loading"]'), null);
      assert.equal(root.getAttribute("aria-busy"), "false");
    } finally {
      try {
        streamController?.close();
      } catch {
        // The stream was already closed after a successful load.
      }
      dispose();
    }
  });
});

test("loading shows an indeterminate spinner when a response has no stream", async () => {
  await withDom(async ({ dom, mountExplorer }) => {
    const bytes = new Uint8Array(encodeTelemetry(generate(64)));
    let resolveBuffer;
    const root = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(root);
    const dispose = mountExplorer(root, {
      dataUrl: "fallback.bin",
      resourceKey: "million-rows-loading-progress-fallback-test",
      fetchImpl: async () => ({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: () => new Promise((resolve) => {
          resolveBuffer = resolve;
        }),
      }),
    });

    try {
      await waitFor(() => typeof resolveBuffer === "function" &&
        root.querySelector('[data-testid="loading-spinner"]'));
      const container = root.querySelector('[data-testid="loading-progress-container"]');
      const progress = root.querySelector('[data-testid="loading-progress"]');
      assert.equal(container.getAttribute("data-indeterminate"), "true");
      assert.equal(Number(progress.getAttribute("value") ?? 0), 0);
      assert.match(root.querySelector('[data-testid="loading-progress-label"]').textContent, /waiting/);

      resolveBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      await waitFor(() => root.querySelectorAll('[data-testid="row"]').length > 0);
      assert.equal(root.querySelector('[data-testid="loading"]'), null);
    } finally {
      resolveBuffer?.(new ArrayBuffer(0));
      dispose();
    }
  });
});
