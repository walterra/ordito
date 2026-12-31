// P0 floor — hello world + one reactive counter, via the @orditojs/core barrel.
import { signal, mount, html } from "@orditojs/core";

const count = signal(0);
const app = document.getElementById("app");

mount(
  html`<div>
    <h1>hello</h1>
    <p><span>${() => count()}</span>
    <button onclick=${() => count.update((n) => n + 1)}>+1</button></p>
  </div>`,
  app,
);
