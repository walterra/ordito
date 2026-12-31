import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [n, setN] = useState(0);
  return h("div", null,
    h("h1", null, "hello"),
    h("p", null, h("span", null, n), h("button", { onClick: () => setN(n + 1) }, "+1")));
}
createRoot(document.getElementById("app")).render(h(App, null));
