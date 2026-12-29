/**
 * Correctness tests for the bench-table example app (jsdom).
 *
 * These pin the app CONTRACT, not timings: keys are stable and unique,
 * surviving rows keep their exact DOM nodes across structural changes
 * (surgical moves, no recreation), selective updates touch only the changed
 * rows' bindings, and selection is a two-row class change. The timing claims
 * live in the benchmark runner (bench/), measured in a real browser.
 *
 * jsdom is a devDependency (test-only; the demo itself is zero-dependency).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { settle, waitFor } from "@orditojs/core/testing";

const dom = new JSDOM(`<!doctype html><html><body><div id="host"></div></body></html>`, {
  url: "http://localhost:4173/",
});

// A browser-shaped global environment for core's DOM runtime (same pattern
// as the dashboard example's smoke test).
const saved = {};
for (const key of ["window", "document", "DOMParser", "HTMLElement", "Node", "Event", "MouseEvent"]) {
  saved[key] = globalThis[key];
  if (key === "window") {
    globalThis.window = dom.window;
  } else {
    globalThis[key] = dom.window[key];
  }
}

const { createTableApp } = await import("../src/app.js");
const doc = dom.window.document;
const api = createTableApp(doc.getElementById("host"));
const tbody = () => doc.querySelector("[data-tbody]");
const rows = () => [...tbody().querySelectorAll("tr")];

test.after(() => {
  api.dispose();
  for (const [key, value] of Object.entries(saved)) globalThis[key] = value;
  dom.window.close();
});

test("create 1,000 rows: keyed, unique keys, official table shape", async () => {
  api.app.run(1000);
  await settle();

  const trs = rows();
  assert.equal(trs.length, 1000, "1,000 rows rendered");

  // Every row is stamped with its stable key (keyed()'s data-okey marker).
  const keys = trs.map((tr) => tr.getAttribute("data-okey"));
  assert.ok(keys.every((k) => k !== null), "every row carries a key marker");
  assert.equal(new Set(keys).size, 1000, "keys are unique");

  // Official keyed-app shape: id cell, label link, remove affordance, tags
  // column (extension), fillers.
  const first = trs[0].children;
  assert.equal(first.length, 7, "seven columns");
  assert.match(first[0].textContent, /^\d+$/, "id cell");
  assert.equal(first[1].querySelector("a").tagName, "A", "label is a link");
  assert.ok(first[2].querySelector(".glyphicon-remove"), "remove affordance");
  assert.ok(
    ["bold", "italic"].includes(first[3].textContent),
    "tags column carries a tag",
  );
});

test("append: surviving rows keep their exact DOM nodes; new rows are keyed", async () => {
  const before = rows();
  const firstRow = before[0];
  const lastBefore = before[999];

  api.app.add(1000);
  await settle();

  const after = rows();
  assert.equal(after.length, 2000, "appended to 2,000");
  // The signature of keyed reconciliation: the SAME Node objects, moved —
  // not re-created. Nothing about the old table was rebuilt.
  assert.equal(tbody().children[0], firstRow, "first row is the same Node");
  assert.equal(tbody().children[999], lastBefore, "old last row is the same Node");
  assert.notEqual(tbody().children[1000], firstRow, "new rows are distinct nodes");
  const newKeys = after.slice(1000).map((tr) => tr.getAttribute("data-okey"));
  assert.equal(new Set(newKeys).size, 1000, "new keys are unique");
});

test("select: exactly one row highlights, and it is the clicked one", async () => {
  const target = tbody().children[5];
  target.querySelector("td a").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  await settle();

  const selected = tbody().querySelectorAll("tr.danger");
  assert.equal(selected.length, 1, "exactly one selected row");
  assert.equal(selected[0], target, "the clicked row");

  // Selecting another row moves the highlight (old row loses .danger).
  tbody().children[7].querySelector("td a").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  await settle();
  const after = tbody().querySelectorAll("tr.danger");
  assert.equal(after.length, 1);
  assert.equal(after[0], tbody().children[7]);
  assert.equal(target.className, "", "old selection cleared");
});

test("partial update (every 10th): only those rows' labels change", async () => {
  const trs = rows();
  const textsBefore = trs.map((tr) => tr.children[1].textContent);

  api.app.update(10);
  await settle();

  const after = rows();
  assert.equal(after.length, trs.length, "no structural change");
  for (let i = 0; i < after.length; i++) {
    const changed = after[i].children[1].textContent !== textsBefore[i];
    assert.equal(changed, i % 10 === 0, `row ${i} ${i % 10 === 0 ? "should" : "should not"} have been updated`);
    if (i % 10 === 0) assert.match(after[i].children[1].textContent, / !!!$/, "suffix appended");
  }
});

test("swap rows: two nodes exchange places, everything else keeps its node", async () => {
  const before = rows();
  const row1 = before[1];
  const row998 = before[998];
  const id998 = row998.children[0].textContent;

  api.app.swaprows();
  await settle();

  const after = rows();
  assert.equal(after.length, 2000);
  assert.equal(tbody().children[1], row998, "row from 998 moved to position 1");
  assert.equal(tbody().children[998], row1, "row from 1 moved to position 998");
  assert.equal(row998.children[0].textContent, id998, "ids travel with the nodes");
  // Untouched rows keep their exact nodes.
  assert.equal(tbody().children[0], before[0]);
  assert.equal(tbody().children[500], before[500]);
});

test("remove one row: that node is disposed, the rest keep their nodes", async () => {
  const before = rows();
  const victim = before[3];
  const victimKey = victim.getAttribute("data-okey");

  api.app.remove(api.rows.peek()[3]);
  await settle();

  const after = rows();
  assert.equal(after.length, 1999, "one row fewer");
  assert.ok(!after.includes(victim), "removed node is gone");
  assert.ok(!tbody().querySelector(`[data-okey="${victimKey}"]`), "removed key is gone");
  assert.equal(tbody().children[3], before[4], "the row after the victim moved up");
});

test("toggle tags: every row's tag cell flips, nothing else changes", async () => {
  api.app.run(1000);
  await settle();

  const before = rows();
  const labelsBefore = before.map((tr) => tr.children[1].textContent);
  const tagsBefore = before.map((tr) => tr.children[3].textContent);

  api.app.toggleTags();
  await settle();

  const after = rows();
  assert.equal(after.length, 1000, "no structural change");
  for (let i = 0; i < after.length; i++) {
    // Rows keep their exact nodes (no list work at all).
    assert.equal(after[i], before[i], `row ${i} is the same Node`);
    assert.equal(after[i].children[1].textContent, labelsBefore[i], "label untouched");
    assert.notEqual(after[i].children[3].textContent, tagsBefore[i], "tag flipped");
    assert.ok(["bold", "italic"].includes(after[i].children[3].textContent));
  }
});

test("partial tag update (every 10th): only those tag cells change", async () => {
  const before = rows();
  const tagsBefore = before.map((tr) => tr.children[3].textContent);
  const labelsBefore = before.map((tr) => tr.children[1].textContent);

  api.app.updateTags(10);
  await settle();

  const after = rows();
  assert.equal(after.length, 1000);
  for (let i = 0; i < after.length; i++) {
    assert.equal(after[i], before[i], `row ${i} is the same Node`);
    assert.equal(after[i].children[1].textContent, labelsBefore[i], "label never touched");
    const tagChanged = after[i].children[3].textContent !== tagsBefore[i];
    assert.equal(tagChanged, i % 10 === 0, `row ${i} tag change`);
  }
});

test("removeevery(2): half the rows go, survivors keep their exact nodes", async () => {
  api.app.run(1000);
  await settle();

  const before = rows();
  api.app.removeevery(2);
  await settle();

  const after = rows();
  assert.equal(after.length, 500, "every 2nd row removed");
  // Survivor i (original index 2i) is the same Node, in output order.
  for (let i = 0; i < 500; i += 250) {
    assert.equal(after[i], before[i * 2], `survivor ${i} is the same Node`);
  }
  const keys = after.map((tr) => tr.getAttribute("data-okey"));
  assert.equal(new Set(keys).size, 500, "remaining keys unique");
});

test("removeevery is a no-op below 2", async () => {
  const before = rows();
  api.app.removeevery(1);
  await settle();
  assert.equal(rows().length, before.length);
});

test("clear: the table empties completely", async () => {
  api.app.clear();
  await settle();
  assert.equal(rows().length, 0, "no rows");
});

test("swap is a no-op below 999 rows", async () => {
  api.app.run(10);
  await settle();
  const before = rows();
  api.app.swaprows();
  await settle();
  assert.equal(rows().length, 10);
  assert.equal(tbody().children[0], before[0], "nothing moved");
});

test("timing HUD: reports the last op's ms and row count before → after", async () => {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const hudApp = createTableApp(host, { hud: true });
  try {
    const hud = () => host.querySelector(".bench-hud").textContent;

    hudApp.app.run(100);
    await waitFor(() => /run — [\d.]+ ms — rows 0 → 100/.test(hud()));

    hudApp.app.updateTags(10);
    await waitFor(() => /updateTags — [\d.]+ ms — rows 100 → 100/.test(hud()));

    hudApp.app.clear();
    await waitFor(() => /clear — [\d.]+ ms — rows 100 → 0/.test(hud()));
  } finally {
    hudApp.dispose();
    host.remove();
  }
});
