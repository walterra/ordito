/**
 * tabs: arrow keys move the active tab (signal + focus), panels swap,
 * aria state tracks selection, clicks select.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { html, signal } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { tabs } from "../src/tabs.ts";
import { setup } from "./helpers.ts";

function harness() {
  const { document, host, fire, key } = setup();
  const active = signal("one");
  const { dispose } = render(
    () =>
      tabs({
        active,
        tabs: [
          { id: "one", label: "First", content: html`<p>Panel one</p>` },
          { id: "two", label: "Second", content: html`<p>Panel two</p>` },
          { id: "three", label: "Third", content: "Panel three" },
        ],
      }),
    { container: host },
  );
  return { document, host, fire, key, active, dispose };
}

test("tabs: renders the ARIA tabs pattern with the active panel shown", async () => {
  const { document, host, active, dispose } = harness();
  void host;
  const tablist = document.querySelector("[role='tablist']")!;
  assert.ok(tablist);
  const tabBtns = [...tablist.querySelectorAll<HTMLElement>("[role='tab']")];
  assert.equal(tabBtns.length, 3);
  assert.equal(tabBtns[0]?.getAttribute("aria-selected"), "true");
  assert.equal(tabBtns[0]?.getAttribute("tabindex"), "0");
  assert.equal(tabBtns[1]?.getAttribute("aria-selected"), "false");
  assert.equal(tabBtns[1]?.getAttribute("tabindex"), "-1");

  const panels = [...document.querySelectorAll<HTMLElement>("[role='tabpanel']")];
  assert.equal(panels.length, 3);
  assert.equal(panels[0]?.hasAttribute("hidden"), false);
  assert.equal(panels[1]?.hasAttribute("hidden"), true);
  assert.equal(panels[2]?.textContent, "Panel three");

  active.set("two");
  await settle();
  assert.equal(tabBtns[1]?.getAttribute("aria-selected"), "true");
  assert.equal(tabBtns[1]?.classList.contains("oc-tabs__tab--active"), true);
  assert.equal(panels[1]?.hasAttribute("hidden"), false);
  assert.equal(panels[0]?.hasAttribute("hidden"), true);

  dispose();
});

test("tabs: clicking a tab selects it", async () => {
  const { document, active, dispose } = harness();
  const second = document.querySelector<HTMLElement>("#oc-tab-two")!;
  userEvent.click(second);
  await settle();
  assert.equal(active(), "two");
  assert.equal(second.getAttribute("aria-selected"), "true");
  dispose();
});

test("tabs: ArrowRight/ArrowLeft move active + focus with wraparound", async () => {
  const { document, host, fire, key, active, dispose } = harness();
  void host;
  const list = document.querySelector<HTMLElement>("[role='tablist']")!;

  fire(list, key("ArrowRight"));
  await settle();
  assert.equal(active(), "two");
  assert.equal(document.activeElement, document.querySelector("#oc-tab-two"));

  fire(list, key("ArrowRight"));
  await settle();
  assert.equal(active(), "three");

  // Wraps around to the first.
  fire(list, key("ArrowRight"));
  await settle();
  assert.equal(active(), "one");

  fire(list, key("ArrowLeft"));
  await settle();
  assert.equal(active(), "three", "ArrowLeft wraps to the last tab");

  // Home/End jump.
  fire(list, key("Home"));
  await settle();
  assert.equal(active(), "one");
  fire(list, key("End"));
  await settle();
  assert.equal(active(), "three");

  dispose();
});