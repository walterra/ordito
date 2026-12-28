import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [count, setCount] = useState(0);
  const [items, setItems] = useState(["a", "b", "c"]);
  const move = (i, d) => setItems((xs) => {
    const j = i + d;
    if (j < 0 || j >= xs.length) return xs;
    const next = [...xs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  return h("div", null,
    h("p", null, `count: ${count}`),
    h("button", { onClick: () => setCount(count + 1) }, "+"),
    h("button", { onClick: () => setCount(count - 1) }, "-"),
    h("button", { onClick: () => setItems((xs) => [...xs, `item ${xs.length}`]) }, "add"),
    h("ul", null, items.map((label, i) =>
      h("li", { key: i }, label, " ",
        h("button", { onClick: () => move(i, -1) }, "▲"),
        h("button", { onClick: () => move(i, 1) }, "▼")))));
}
createRoot(document.getElementById("app")).render(h(App, null));
