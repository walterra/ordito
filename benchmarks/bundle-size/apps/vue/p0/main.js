import { createApp, ref } from "vue/dist/vue.esm-bundler.js";

createApp({
  setup() {
    const n = ref(0);
    return { n, inc: () => n.value++ };
  },
  template: `<div><h1>hello</h1><p><span>{{ n }}</span><button @click="inc">+1</button></p></div>`,
}).mount("#app");
