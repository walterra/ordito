// Contrast row: the P0 hello-world + counter on Vue's RUNTIME-ONLY build
// (no compiler). Runtime-only can't take a template string, so this uses a
// render function — which is also what a precompiled SFC/vite app ships.
import { createApp, ref, h } from "vue/dist/vue.runtime.esm-bundler.js";

createApp({
  setup() {
    const n = ref(0);
    return () =>
      h("div", null, [
        h("h1", null, "hello"),
        h("p", null, [h("span", null, n.value), h("button", { onClick: () => n.value++ }, "+1")]),
      ]);
  },
}).mount("#app");