import { createApp, ref } from "vue/dist/vue.esm-bundler.js";

createApp({
  setup() {
    const count = ref(0);
    const items = ref(["a", "b", "c"]);
    const move = (i, d) => {
      const j = i + d;
      if (j < 0 || j >= items.value.length) return;
      const xs = [...items.value];
      [xs[i], xs[j]] = [xs[j], xs[i]];
      items.value = xs;
    };
    return {
      count,
      items,
      inc: () => count.value++,
      dec: () => count.value--,
      add: () => items.value.push(`item ${items.value.length}`),
      move,
    };
  },
  template: `<div>
    <p>count: {{ count }}</p>
    <button @click="inc">+</button><button @click="dec">-</button>
    <button @click="add">add</button>
    <ul><li v-for="(label, i) in items" :key="i">
      {{ label }}
      <button @click="move(i, -1)">▲</button><button @click="move(i, 1)">▼</button>
    </li></ul>
  </div>`,
}).mount("#app");
