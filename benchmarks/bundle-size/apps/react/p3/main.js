import { createElement as h, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [items, setItems] = useState(
    Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 })),
  );
  const [view, setView] = useState("list");
  const doneCount = useMemo(() => items.filter((it) => it.done).length, [items]);
  const remaining = items.length - doneCount;
  const toggle = (id) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, done: !x.done } : x)));
  return h("div", null,
    h("nav", null,
      h("button", { onClick: () => setView("list") }, "list"),
      h("button", { onClick: () => setView("stats") }, "stats"),
      h("button", { onClick: () => setView("about") }, "about")),
    view === "stats"
      ? h("p", null, `done: ${doneCount} — remaining: ${remaining}`)
      : view === "about"
        ? h("p", null, "about: a tiny store demo.")
        : h("ul", null, items.map((it) =>
            h("li", { key: it.id, onClick: () => toggle(it.id) }, it.done ? "✔ " : "", `item ${it.id}`))));
}
createRoot(document.getElementById("app")).render(h(App, null));
