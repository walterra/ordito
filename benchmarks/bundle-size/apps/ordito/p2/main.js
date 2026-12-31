// P2 — 1000-row table (create/update/remove) with keyed() reconciliation
// and fine-grained per-row bindings.
import { signal, keyed, mount, html } from "@orditojs/core";

const seed = Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}` }));
const rows = signal(seed);
const values = new Map(seed.map((r) => [r.id, signal(0)]));

const app = document.getElementById("app");
mount(
  html`<div>
    <button onclick=${() => {
      const id = rows().length ? rows()[rows().length - 1].id + 1 : 0;
      values.set(id, signal(0));
      rows.update((rs) => [...rs, { id, label: `row ${id}` }]);
    }}>add</button>
    <button onclick=${() => {
      const first = rows()[0];
      if (first) values.get(first.id).update((v) => v + 1);
    }}>update</button>
    <button onclick=${() => rows.update((rs) => rs.slice(1))}>remove</button>
    <table><tbody>${keyed(rows, { key: (r) => r.id }, (r) =>
      html`<tr><td>${() => r.id}</td><td>${() => r.label}</td><td>${() => values.get(r.id)()}</td></tr>`
    )}</tbody></table>
  </div>`,
  app,
);
