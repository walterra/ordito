/**
 * Test environment: install a jsdom window as globals BEFORE react-dom is
 * imported (module evaluation order follows import order — every test file
 * imports this first).
 */
import { createRequire } from "node:module";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup: string, opts?: { pretendToBeVisual?: boolean }) => {
    window: Window & typeof globalThis;
  };
};

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
const { window } = dom;

// navigator is a getter-only global on Node; define rather than assign.
Object.defineProperty(globalThis, "navigator", {
  value: window.navigator,
  configurable: true,
  writable: true,
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "HTMLAnchorElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const) {
  Object.defineProperty(globalThis, key, {
    value: (window as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}

// React 19 act() requires this flag; the dev build asserts on it.
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;