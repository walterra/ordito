import { createElement as h, render } from "preact";
import { useState } from "preact/hooks";

function App() {
  const [n, setN] = useState(0);
  return h("div", null,
    h("h1", null, "hello"),
    h("p", null, h("span", null, n), h("button", { onClick: () => setN(n + 1) }, "+1")));
}
render(h(App, null), document.getElementById("app"));
