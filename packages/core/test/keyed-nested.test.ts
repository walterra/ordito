import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/kernel/signal.ts";
import { batch } from "../src/kernel/scheduler.ts";
import { html } from "../src/dom/template.ts";
import { mount } from "../src/dom/mount.ts";
import { keyed } from "../src/dom/keyed.ts";

// Nested keyed() lists (issue #72): these tests pin the documented behavior.
// A nested keyed() source that is a plain array captured at render time goes
// stale when the upstream data changes under an unchanged outer key — the
// outer entry is reused without re-running render(), so the inner list keeps
// the old items. A computed re-derived from the top level by key propagates
// STRUCTURE (inserts/evictions), but content under an unchanged inner key
// still needs a reactive binding (or must participate in the key itself).
// See the "Nested lists" subsection of keyed()'s JSDoc and
// examples/nested-keyed.ts.

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => { window: { document: Document; DOMParser: typeof DOMParser } };
};

function setup(): Document {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  return dom.window.document;
}

interface Group {
  date: string;
  title: string;
}
interface Column {
  name: string;
  groups: Group[];
}

// CLAIM (issue #72): nested keyed() over a plain array captured at render
// time goes stale when the outer keyed() reuses an item (same key, new
// object).
test("stale: inner source is the plain array captured at render time", () => {
  const document = setup();
  const board = signal<Column[]>([
    { name: "Todo", groups: [{ date: "2026-01-01", title: "first" }] },
    { name: "Done", groups: [] },
  ]);

  const host = document.createElement("div");
  document.body.appendChild(host);

  const view = html`
    <section>
      ${keyed(board, { key: (c) => c.name }, (column) => html`
        <div data-col=${column.name}>
          ${keyed(column.groups, { key: (g) => g.date }, (group) => html`
            <p>${group.title}</p>
          `)}
        </div>
      `)}
    </section>
  `;
  mount(view, host);

  const col = host.querySelector('[data-col="Todo"]')!;
  assert.match(col.textContent!, /first/);

  // Same key "Todo", new object, changed captured data.
  batch(() =>
    board.set([
      { name: "Todo", groups: [{ date: "2026-01-01", title: "UPDATED" }] },
      { name: "Done", groups: [{ date: "2026-01-02", title: "fresh" }] },
    ]),
  );

  // STALE: the inner list still shows the old captured title.
  assert.match(col.textContent!, /first/, "inner list is stale when its source is captured");
  assert.doesNotMatch(col.textContent!, /UPDATED/);
});

// FIX PATTERN PART 1: inner source is a computed re-derived from the top
// level by key. Structural changes (inserts/evictions) propagate — but a
// CONTENT change under an unchanged inner key does NOT (the inner keyed()
// applies the same identity guarantee to its own entries).
test("fix part 1: computed inner source propagates structure, not content", () => {
  const document = setup();
  const board = signal<Column[]>([
    { name: "Todo", groups: [{ date: "2026-01-01", title: "first" }] },
    { name: "Done", groups: [] },
  ]);

  const host = document.createElement("div");
  document.body.appendChild(host);

  const view = html`
    <section>
      ${keyed(board, { key: (c) => c.name }, (column) => {
        const groups = computed(() => board().find((c) => c.name === column.name)?.groups ?? []);
        return html`
          <div data-col=${column.name}>
            ${keyed(groups, { key: (g) => g.date }, (group) => html`
              <p>${group.title}</p>
            `)}
          </div>
        `;
      })}
    </section>
  `;
  mount(view, host);

  const col = host.querySelector('[data-col="Todo"]')!;
  assert.match(col.textContent!, /first/);

  batch(() =>
    board.set([
      { name: "Todo", groups: [
        { date: "2026-01-01", title: "UPDATED" },
        { date: "2026-01-02", title: "fresh-new" },
      ] },
      { name: "Done", groups: [] },
    ]),
  );

  // Structural change under the same outer key: the new group APPEARS.
  assert.match(col.textContent!, /fresh-new/);
  // But content under an unchanged inner key (date) is STILL stale:
  assert.match(col.textContent!, /first/, "content staleness persists with unchanged key");
  assert.doesNotMatch(col.textContent!, /UPDATED/);
});

// FULL FIX: re-derived computed source + reactive content binding (the
// mutable field is read through a computed inside the item template).
test("full fix: computed source + reactive content binding updates content", () => {
  const document = setup();
  const board = signal<Column[]>([
    { name: "Todo", groups: [{ date: "2026-01-01", title: "first" }] },
    { name: "Done", groups: [] },
  ]);

  const host = document.createElement("div");
  document.body.appendChild(host);

  const view = html`
    <section>
      ${keyed(board, { key: (c) => c.name }, (column) => {
        const groups = computed(() => board().find((c) => c.name === column.name)?.groups ?? []);
        return html`
          <div data-col=${column.name}>
            ${keyed(groups, { key: (g) => g.date }, (group) => {
              const title = computed(
                () =>
                  board().find((c) => c.name === column.name)?.groups.find((x) => x.date === group.date)?.title ?? "",
              );
              return html`<p>${title}</p>`;
            })}
          </div>
        `;
      })}
    </section>
  `;
  mount(view, host);

  const col = host.querySelector('[data-col="Todo"]')!;
  assert.match(col.textContent!, /first/);

  batch(() =>
    board.set([
      { name: "Todo", groups: [{ date: "2026-01-01", title: "UPDATED" }] },
      { name: "Done", groups: [{ date: "2026-01-02", title: "fresh" }] },
    ]),
  );

  assert.match(col.textContent!, /UPDATED/);
  assert.doesNotMatch(col.textContent!, /first/);
});