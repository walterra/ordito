// P3 — tiny store (items) + derived selectors (computed) + multi-view toggle.
import { signal, computed, effect, mount, html } from "@orditojs/core";

const items = signal(
  Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 })),
);
const doneFlags = new Map(items().map((it) => [it.id, signal(it.done)]));
const view = signal("list");
const doneCount = computed(() => items().reduce((n, it) => n + (doneFlags.get(it.id)() ? 1 : 0), 0));
const remaining = computed(() => items().length - doneCount());

const app = document.getElementById("app");
const main = document.createElement("main");
mount(
  html`<div>
    <nav>
      <button onclick=${() => view.set("list")}>list</button>
      <button onclick=${() => view.set("stats")}>stats</button>
      <button onclick=${() => view.set("about")}>about</button>
    </nav>
  </div>`,
  app,
);
app.append(main);
effect(() => {
  const v = view();
  if (v === "stats") {
    main.replaceChildren(
      html`<p>done: ${doneCount} — remaining: ${remaining}</p>`.fragment.firstChild,
    );
  } else if (v === "about") {
    main.replaceChildren(html`<p>about: a tiny store demo.</p>`.fragment.firstChild);
  } else {
    main.replaceChildren(
      html`<ul>${items().map((it) =>
        html`<li onclick=${() => doneFlags.get(it.id).update((d) => !d)}>${() =>
          doneFlags.get(it.id)() ? "✔ " : ""}${() => it.label ?? `item ${it.id}`}</li>`
      )}</ul>`.fragment,
    );
  }
});
