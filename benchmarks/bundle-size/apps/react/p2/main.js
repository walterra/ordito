import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";

const seed = Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}`, value: 0 }));

function App() {
  const [rows, setRows] = useState(seed);
  return h("div", null,
    h("button", { onClick: () => setRows((rs) => [...rs, { id: rs.length ? rs[rs.length - 1].id + 1 : 0, label: `row ${rs.length}`, value: 0 }]) }, "add"),
    h("button", { onClick: () => setRows((rs) => rs.map((r, i) => (i === 0 ? { ...r, value: r.value + 1 } : r))) }, "update"),
    h("button", { onClick: () => setRows((rs) => rs.slice(1)) }, "remove"),
    h("table", null, h("tbody", null, rows.map((r) =>
      h("tr", { key: r.id },
        h("td", null, r.id),
        h("td", null, r.label),
        h("td", null, r.value))))));
}
createRoot(document.getElementById("app")).render(h(App, null));
