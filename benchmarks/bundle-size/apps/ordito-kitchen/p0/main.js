// "Kitchen" row: @orditojs/core barrel + @orditojs/ui-components barrel
// (tree-shaken down to just what the app uses).
import { signal, mount, html } from "@orditojs/core";
import { button } from "@orditojs/ui-components";

const count = signal(0);
const app = document.getElementById("app");

mount(
  html`<div>
    <h1>hello</h1>
    <p><span>${() => count()}</span> ${button({
      variant: "primary",
      onclick: () => count.update((n) => n + 1),
      children: "+1",
    })}</p>
  </div>`,
  app,
);
