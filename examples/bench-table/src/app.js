// js-framework-benchmark keyed-table app — ordito implementation.
//
// Same table shape (id + label + remove + filler), same button ids, same
// random-data generator, same row semantics as the official keyed apps
// (see attribution note below). Built on ordito's fine-grained primitives:
//
//   - every row owns a `label` signal -> the "update" scenarios touch only
//     the text bindings of the rows that actually changed (no list work);
//   - every row owns a `selected`-derived computed -> "select row" updates
//     exactly the old and the new row's class attribute;
//   - structural changes (create/replace/append/remove/swap/clear) go
//     through a `rows` signal + `keyed()` reconciliation: nodes for
//     surviving keys are MOVED, never recreated; evicted keys are disposed.
//
// Extensions beyond the official button set (all documented in README.md):
//   - a `tags` column (old-js-framework-benchmark style: each row carries a
//     "bold"/"italic" tag): `toggleTags` flips every row's tag, `updateTags`
//     flips only every n-th — both write the rows' own `tag` signals, so
//     only the affected tag cells re-render;
//   - `removeevery(n)` drops every n-th row in one reconcile pass;
//   - an opt-in timing HUD (`{ hud: true }`) reporting the last operation's
//     wall time and the tbody row count before/after it — a measurement aid,
//     not a marketing surface (see README "Timing HUD").
//
// Attribution: the random-data word lists, the `Math.round(Math.random()*1000)
// % max` generator, the button ids (run/update/clear/runlots/add/swaprows),
// the 4+3-column table layout, the " !!!" partial-update suffix, the swap of
// rows 1 and 998, and the danger-highlight select semantics follow
// krausest/js-framework-benchmark (MIT License, Copyright (c) 2017-2026
// Stefan Krause and contributors, https://github.com/krausest/js-framework-
// benchmark). Nothing from that project's code is copied; this is an
// independent implementation of its app contract.

import { signal, computed, batch, html, keyed, mount } from "@orditojs/core";

// --- js-framework-benchmark random-data generator (see attribution above) ---
const ADJECTIVES = [
  "pretty", "large", "big", "small", "tall", "short", "long", "handsome",
  "plain", "quaint", "clean", "elegant", "easy", "angry", "crazy", "helpful",
  "mushy", "odd", "unsightly", "adorable", "important", "inexpensive",
  "cheap", "expensive", "fancy",
];
const COLORS = [
  "red", "yellow", "blue", "green", "pink", "brown", "purple", "brown",
  "white", "black", "orange",
];
const NOUNS = [
  "table", "chair", "house", "bbq", "desk", "car", "pony", "cookie",
  "sandwich", "burger", "pizza", "mouse", "keyboard",
];

const random = (max) => Math.round(Math.random() * 1000) % max;

// Row tags (old-js-framework-benchmark flavor). Alternating by build order,
// so correctness tests are deterministic without seeding the label RNG.
const TAGS = ["bold", "italic"];
const flipTag = (tag) => (tag === "bold" ? "italic" : "bold");

/**
 * Build the keyed-table app inside `root` (an Element). Returns the app's
 * API object (see below) so callers — the demo page itself, the benchmark
 * runner, tests — can drive it programmatically.
 *
 * options.hud: mount the timing HUD (last operation's ms + tbody row count
 * before → after) and wrap every operation so it is timed. Off by default —
 * the benchmark runner measures with its own window and wants no wrapper.
 *
 * The returned API:
 *   - `app`      — the operations (run/runlots/createmany/add/clear/update/
 *                  swaprows/remove/select), identical to the click handlers.
 *   - `rows`     — the rows signal (read with `rows()` or `rows.peek()`).
 *   - `selected` — the selected-row-id signal.
 *   - `dispose()` — tear the app down (removes nodes, disposes every effect).
 */
export function createTableApp(root, options = {}) {
  let nextId = 1;

  // Each row is a plain object whose label is a signal: the per-row unit of
  // reactivity. The id is the stable key.
  const buildData = (count) => {
    const data = new Array(count);
    for (let i = 0; i < count; i++) {
      data[i] = {
        id: nextId++,
        label: signal(
          `${ADJECTIVES[random(ADJECTIVES.length)]} ${COLORS[random(COLORS.length)]} ${NOUNS[random(NOUNS.length)]}`,
        ),
        tag: signal(TAGS[i % 2]),
      };
    }
    return data;
  };

  const rows = signal([]);
  const selected = signal(0); // 0 = no selection (ids start at 1)

  const api = {
    // Append n freshly-built rows (official `add`).
    add(n = 1000) {
      rows.set([...rows.peek(), ...buildData(n)]);
    },
    // Replace the whole table with n fresh rows (official `run` = clear+add;
    // a single `set` with all-new keys is exactly that, keyed-disposed).
    run(n = 1000) {
      rows.set(buildData(n));
    },
    runlots() {
      api.run(10000);
    },
    // Extension beyond the official scenarios: 100k rows.
    createmany() {
      api.run(100000);
    },
    clear() {
      rows.set([]);
    },
    // Official `update`: every 10th row gets " !!!" appended. `every = 1`
    // updates every row (the other official update mode). Writes go to the
    // rows' own signals, so only the changed rows' text bindings re-render.
    update(every = 10) {
      const data = rows.peek();
      for (let i = 0; i < data.length; i += every) {
        const row = data[i];
        row.label.set(row.label.peek() + " !!!");
      }
    },
    // Official `swaprows`: swap rows at index 1 and 998 (needs >= 999 rows).
    swaprows() {
      const data = rows.peek();
      if (data.length < 999) return;
      const clone = data.slice();
      const d1 = clone[1];
      clone[1] = clone[998];
      clone[998] = d1;
      rows.set(clone);
    },
    remove(row) {
      const clone = rows.peek().slice();
      const i = clone.indexOf(row);
      if (i < 0) return;
      clone.splice(i, 1);
      rows.set(clone);
    },
    // Official select semantics without the toggle-off re-click (the
    // benchmark always selects the same row; see README methodology).
    select(row) {
      selected.set(row.id);
    },
    // Extension: flip every row's tag (bold ↔ italic). One batched write
    // pass; every tag cell re-renders, nothing structural happens.
    toggleTags() {
      batch(() => {
        for (const row of rows.peek()) row.tag.set(flipTag(row.tag.peek()));
      });
    },
    // Extension: partial tag update — flip only every n-th row's tag
    // (n = 10 → exactly the rows a label update would touch, but the label
    // bindings never run: only the tag cells re-render).
    updateTags(every = 10) {
      const data = rows.peek();
      batch(() => {
        for (let i = 0; i < data.length; i += every) {
          const row = data[i];
          row.tag.set(flipTag(row.tag.peek()));
        }
      });
    },
    // Extension: remove every n-th row (n ≥ 2) in one reconcile pass.
    removeevery(every = 2) {
      if (every < 2) return;
      const data = rows.peek();
      rows.set(data.filter((_, i) => i % every !== every - 1));
    },
  };

  const Row = (row) => {
    // Per-row fine-grained bindings: selecting a row runs exactly two
    // effects (old row's class off, new row's class on) — no list work.
    const isSelected = computed(() => (selected() === row.id ? "danger" : ""));
    // Tag column: one binding per row (whole-attribute interpolation — core
    // requires it for class).
    const tagClass = computed(() => `col-md-2 tag ${row.tag()}`);
    return html`<tr class=${isSelected}
      ><td class="col-md-1">${row.id}</td
      ><td class="col-md-4"
        ><a onclick=${() => api.select(row)}>${row.label}</a></td
      ><td class="col-md-1"
        ><a onclick=${() => api.remove(row)}
          ><span class="glyphicon glyphicon-remove" aria-hidden="true"></span></a
        ></td
      ><td class=${tagClass}>${row.tag}</td
      ><td class="col-md-2"></td
      ><td class="col-md-1"></td
      ><td class="col-md-1"></td
    ></tr>`;
  };

  const view = html`
    <div class="jumbotron">
      <div class="row">
        <div class="col-md-6">
          <h1>ordito (keyed)</h1>
        </div>
        <div class="col-md-6">
          <div class="row">
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="run" onclick=${() => api.run()}>Create 1,000 rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="update" onclick=${() => api.update()}>Update 1,000 rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="clear" onclick=${() => api.clear()}>Clear</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="runlots" onclick=${() => api.runlots()}>Create 10,000 rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="add" onclick=${() => api.add()}>Append 1,000 rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="swaprows" onclick=${() => api.swaprows()}>Swap Rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-primary btn-block" id="createmany" onclick=${() => api.createmany()}>Create 100,000 rows</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-secondary btn-block" id="toggletags" onclick=${() => api.toggleTags()}>Toggle Tags</button>
            </div>
            <div class="col-sm-4 smallpad">
              <button type="button" class="btn btn-secondary btn-block" id="removeevery" onclick=${() => api.removeevery(2)}>Remove Every 2nd</button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <table class="table table-hover table-striped test-data">
      <tbody data-tbody></tbody>
    </table>
    <span class="preloadicon glyphicon glyphicon-remove" aria-hidden="true"></span>
  `;

  mount(view, root);

  // --- timing HUD (opt-in) -------------------------------------------------
  // Records, per operation: wall time (action + scheduler flush + forced
  // layout) and the tbody row count before → after. A measurement aid; the
  // README explains exactly what the window does and does not include.
  const tbodyCount = () => root.querySelector("[data-tbody]")?.childElementCount ?? 0;
  let hud = null;
  if (options.hud) {
    const last = signal(null);
    const hudEl = document.createElement("div");
    hudEl.className = "bench-hud";
    root.appendChild(hudEl);
    mount(
      html`<strong>last op:</strong> ${computed(() => {
        const r = last();
        return r
          ? `${r.name} — ${r.ms.toFixed(2)} ms — rows ${r.before} → ${r.after}`
          : "none yet";
      })}`,
      hudEl,
    );
    hud = (rec) => last.set(rec);
  }

  // The keyed rows go directly into the <tbody> via mount(): an interpolated
  // slot inside <tbody> would be foster-parented out of the table by the HTML
  // parser (text nodes are not valid table-section content).
  const tbody = root.querySelector("[data-tbody]");
  const disposeRows = mount(keyed(rows, { key: (row) => row.id }, Row), tbody);

  // With the HUD on, every operation is wrapped so it is timed. The measured
  // window ends after the scheduler flush + one forced layout read; the HUD
  // record itself lands in a later microtask so it can't be charged to the
  // operation.
  if (hud) {
    for (const name of Object.keys(api)) {
      const fn = api[name];
      api[name] = (...args) => {
        const before = tbodyCount();
        const t0 = performance.now();
        fn(...args);
        (async () => {
          for (let i = 0; i < 3; i++) await Promise.resolve(); // scheduler flush
          void document.body.offsetHeight; // style + layout inside the window
          hud({ name, ms: performance.now() - t0, before, after: tbodyCount() });
        })();
      };
    }
  }

  return {
    app: api,
    rows,
    selected,
    dispose() {
      disposeRows();
      root.replaceChildren();
    },
  };
}

// The demo page (index.html) boots the app into #main automatically; the
// benchmark runner and tests import createTableApp() and drive it directly.
if (typeof document !== "undefined") {
  const main = document.getElementById("main");
  if (main) createTableApp(main, { hud: true });
}
