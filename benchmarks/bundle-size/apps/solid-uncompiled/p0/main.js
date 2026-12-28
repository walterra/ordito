// Contrast row: solid WITHOUT its compiler — hand-rolled DOM creation plus
// solid's signals/effect. Not idiomatic (solid's fine-grained output requires
// babel-preset-solid), but it isolates what solid-js/web + solid-js cost on
// their own, next to the compiled solid rows.
import { render } from "solid-js/web";
import { createSignal, createEffect } from "solid-js";

render(() => {
  const [n, setN] = createSignal(0);
  const h1 = document.createElement("h1");
  h1.textContent = "hello";
  const span = document.createElement("span");
  const btn = document.createElement("button");
  btn.textContent = "+1";
  btn.onclick = () => setN(n() + 1);
  createEffect(() => {
    span.textContent = String(n());
  });
  const p = document.createElement("p");
  p.append(span, btn);
  const div = document.createElement("div");
  div.append(h1, p);
  return div;
}, document.getElementById("app"));
