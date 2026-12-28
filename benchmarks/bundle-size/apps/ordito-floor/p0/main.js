// P0 floor — deep imports straight from dist (kernel + nothing else).
// NOTE: these subpaths are NOT in @orditojs/core's exports map (it only exposes
// "." and "./testing"), so a real consumer cannot do this — we reach into the
// workspace dist by relative path to measure the kernel-only floor. That the
// exports map blocks deep imports is itself a finding for the report.
// hello world + counter with pure signal/effect and manual DOM writes.
import { signal } from "../../../../../packages/core/dist/kernel/signal.js";
import { effect } from "../../../../../packages/core/dist/kernel/effect.js";

const count = signal(0);
const app = document.getElementById("app");
const h1 = document.createElement("h1");
h1.textContent = "hello";
const span = document.createElement("span");
const btn = document.createElement("button");
btn.textContent = "+1";
btn.onclick = () => count.update((n) => n + 1);
app.append(h1, span, btn);
effect(() => {
  span.textContent = String(count());
});
