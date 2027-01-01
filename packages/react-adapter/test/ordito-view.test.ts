import "./env.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, StrictMode, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { html, type TemplateResult } from "@orditojs/core";
import { OrditoView } from "../src/index.ts";

// env.ts installs the jsdom window but not DOMParser, which core's html tag
// uses when a template is instantiated. Install it before any test factory runs.
Object.defineProperty(globalThis, "DOMParser", {
  value: window.DOMParser,
  configurable: true,
  writable: true,
});

interface ViewHarness {
  container: HTMLDivElement;
  render(element: ReactElement): void;
  unmount(): void;
}

function viewHarness(): ViewHarness {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);

  return {
    container,
    render(element) {
      act(() => {
        root.render(element);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function trackedTemplate(label: string, onDispose: () => void): TemplateResult {
  const result = html`<span>${label}</span>`;
  return {
    fragment: result.fragment,
    dispose: () => {
      onDispose();
      result.dispose();
    },
  };
}

test("OrditoView mounts a template, applies class and CSS variables, and cleans up", () => {
  const h = viewHarness();
  const render = (): TemplateResult => html`<p>ordito</p>`;

  h.render(
    createElement(OrditoView, {
      render,
      className: "theme-host",
      cssVariables: { "--accent": "rgb(1, 2, 3)" },
    }),
  );

  const host = h.container.firstElementChild as HTMLDivElement;
  assert.equal(host.className, "theme-host");
  assert.equal(host.style.getPropertyValue("--accent"), "rgb(1, 2, 3)");
  assert.equal(host.querySelector("p")?.textContent, "ordito");

  h.unmount();
  assert.equal(host.childNodes.length, 0, "disposed template nodes are removed");
});

test("StrictMode disposes replayed factory results and keeps only the live template", () => {
  const h = viewHarness();
  let created = 0;
  let disposed = 0;
  const render = (): TemplateResult => {
    created += 1;
    const label = created;
    return trackedTemplate(`view-${label}`, () => {
      disposed += 1;
    });
  };

  h.render(
    createElement(
      StrictMode,
      null,
      createElement(OrditoView, { render }),
    ),
  );

  const host = h.container.firstElementChild as HTMLDivElement;
  assert.ok(created >= 2, "StrictMode replays the effect setup");
  assert.equal(disposed, created - 1, "each superseded result is disposed");
  assert.equal(host.textContent, `view-${created}`);
  assert.equal(host.childNodes.length, 1, "no disposed nodes remain");

  h.unmount();
  assert.equal(disposed, created, "the live result is disposed on unmount");
  assert.equal(host.childNodes.length, 0);
});

test("themeKey remounts a fresh template and removes the previous nodes", () => {
  const h = viewHarness();
  let created = 0;
  let disposed = 0;
  const render = (): TemplateResult => {
    created += 1;
    const label = created;
    return trackedTemplate(`theme-${label}`, () => {
      disposed += 1;
    });
  };

  h.render(createElement(OrditoView, { render, themeKey: "first" }));
  const host = h.container.firstElementChild as HTMLDivElement;
  const firstNode = host.firstElementChild;
  assert.equal(host.textContent, "theme-1");

  h.render(createElement(OrditoView, { render, themeKey: "second" }));
  assert.equal(created, 2);
  assert.equal(disposed, 1);
  assert.notEqual(host.firstElementChild, firstNode);
  assert.equal(host.textContent, "theme-2");
  assert.equal(host.childNodes.length, 1);

  h.unmount();
  assert.equal(disposed, 2);
});

test("cssVariables updates use CSSOM without remounting the template", () => {
  const h = viewHarness();
  let created = 0;
  const render = (): TemplateResult => {
    created += 1;
    return html`<p>stable</p>`;
  };

  h.render(
    createElement(OrditoView, {
      render,
      cssVariables: { "--accent": "red", "--old": "remove-me" },
    }),
  );
  const host = h.container.firstElementChild as HTMLDivElement;
  const templateNode = host.firstElementChild;

  h.render(
    createElement(OrditoView, {
      render,
      cssVariables: { "--accent": "blue" },
    }),
  );

  assert.equal(created, 1, "a style-only update does not remount");
  assert.equal(host.firstElementChild, templateNode);
  assert.equal(host.style.getPropertyValue("--accent"), "blue");
  assert.equal(host.style.getPropertyValue("--old"), "");

  h.unmount();
});

test("server rendering renders only the host and does not invoke the factory", () => {
  let calls = 0;
  const markup = renderToString(
    createElement(OrditoView, {
      className: "ssr-host",
      render: () => {
        calls += 1;
        return html`<p>client only</p>`;
      },
    }),
  );

  assert.equal(calls, 0);
  assert.match(markup, /class="ssr-host"/);
  assert.doesNotMatch(markup, /client only/);
});
