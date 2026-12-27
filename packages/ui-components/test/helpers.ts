/**
 * Shared test harness: a jsdom window installed on globalThis (the html
 * runtime's skeleton parser needs `document`/`DOMParser`) plus an ATTACHED
 * host element to render into, and a small `fire` helper for raw events
 * (userEvent covers click/type/select/clear; keyboard sequences are
 * dispatched directly here).
 */
import { createRequire } from "node:module";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: TestWindow };
};

/** The jsdom window surface these tests use. */
export type TestWindow = Window & {
  DOMParser: typeof DOMParser;
  Event: typeof Event;
  KeyboardEvent: typeof KeyboardEvent;
};

export interface Env {
  window: TestWindow;
  document: Document;
  /** An element attached to document.body to render into. */
  host: Element;
  /** Dispatch a raw event (e.g. a KeyboardEvent sequence) on an element. */
  fire(el: Element, event: Event): void;
  /** Build a bubbling, cancelable KeyboardEvent from this window. */
  key(key: string, init?: { shiftKey?: boolean }): KeyboardEvent;
}

/** Create a fresh jsdom environment and install it on globalThis. */
export function setup(): Env {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    window,
    document: window.document,
    host,
    fire: (el, event) => {
      el.dispatchEvent(event);
    },
    key: (key, init) =>
      new window.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
  };
}