/**
 * popover: anchor-mode dismissal passthrough (#93) — the options land on
 * core's overlay() untouched, and anchor mode keeps its imperative contract.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { html } from "@orditojs/core";
import { popover } from "../src/popover.ts";
import { setup } from "./helpers.ts";

test("popover anchor mode: dismissal options forward to the overlay and fire", (t) => {
  const { document, host, window } = setup();
  const anchor = document.createElement("div");
  anchor.textContent = "anchor";
  host.appendChild(anchor);

  let dismisses = 0;
  const pop = popover({
    anchor,
    content: html`<span>body</span>`,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
    onDismiss: () => {
      dismisses += 1;
      pop.dispose();
    },
  });
  t.after(() => pop.dispose());
  assert.ok(pop.element.hasAttribute("data-o-overlay"), "portalled overlay wrapper");

  // Press outside: dismiss (and the handler disposes, so listeners go away).
  host.dispatchEvent(
    new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  assert.equal(dismisses, 1, "outside press dismisses");

  // Presses and Escape after disposal do nothing.
  host.dispatchEvent(
    new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  host.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(dismisses, 1, "no dismissal after dispose");
});

test("popover anchor mode: dismissal is off by default (back-compat)", (t) => {
  const { document, host, window } = setup();
  const anchor = document.createElement("div");
  host.appendChild(anchor);
  let dismisses = 0;
  const pop = popover({
    anchor,
    content: html`<span>body</span>`,
    onDismiss: () => {
      dismisses += 1;
    },
  });
  t.after(() => pop.dispose());
  host.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  host.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(dismisses, 0, "no dismissal without the opt-ins");
});