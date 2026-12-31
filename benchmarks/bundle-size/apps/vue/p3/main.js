import { createApp, reactive, computed, ref } from "vue/dist/vue.esm-bundler.js";

createApp({
  setup() {
    const state = reactive({
      items: Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 })),
    });
    const view = ref("list");
    const doneCount = computed(() => state.items.filter((it) => it.done).length);
    const remaining = computed(() => state.items.length - doneCount.value);
    const toggle = (id) => {
      const it = state.items.find((x) => x.id === id);
      if (it) it.done = !it.done;
    };
    return { state, view, doneCount, remaining, toggle };
  },
  template: `<div>
    <nav>
      <button @click="view = 'list'">list</button>
      <button @click="view = 'stats'">stats</button>
      <button @click="view = 'about'">about</button>
    </nav>
    <p v-if="view === 'stats'">done: {{ doneCount }} — remaining: {{ remaining }}</p>
    <p v-else-if="view === 'about'">about: a tiny store demo.</p>
    <ul v-else><li v-for="it in state.items" :key="it.id" @click="toggle(it.id)">
      {{ it.done ? "✔ " : "" }}item {{ it.id }}
    </li></ul>
  </div>`,
}).mount("#app");
