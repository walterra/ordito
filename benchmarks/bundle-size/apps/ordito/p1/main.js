// P1 — reactive signal + manual DOM writes (closest to ordito's mental model):
// signal + effect doing direct DOM updates; list append/reorder via DOM ops.
import { signal, effect } from "@orditojs/core";

const count = signal(0);
const items = signal(["a", "b", "c"]);

const app = document.getElementById("app");

const countP = document.createElement("p");
app.append(countP);
effect(() => {
  countP.textContent = `count: ${count()}`;
});

const inc = document.createElement("button");
inc.textContent = "+";
inc.onclick = () => count.update((n) => n + 1);
const dec = document.createElement("button");
dec.textContent = "-";
dec.onclick = () => count.update((n) => n - 1);
const add = document.createElement("button");
add.textContent = "add";
add.onclick = () => items.update((xs) => [...xs, `item ${xs.length}`]);
app.append(inc, dec, add);

const ul = document.createElement("ul");
app.append(ul);
effect(() => {
  ul.replaceChildren(
    ...items().map((label, i) => {
      const li = document.createElement("li");
      li.textContent = label + " ";
      const up = document.createElement("button");
      up.textContent = "▲";
      up.onclick = () => move(i, -1);
      const down = document.createElement("button");
      down.textContent = "▼";
      down.onclick = () => move(i, 1);
      li.append(up, down);
      return li;
    }),
  );
});
function move(i, d) {
  items.update((xs) => {
    const j = i + d;
    if (j < 0 || j >= xs.length) return xs;
    const next = [...xs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
}
