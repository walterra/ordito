import { createApp, ref } from "vue/dist/vue.esm-bundler.js";

const seed = Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}`, value: 0 }));

createApp({
  setup() {
    const rows = ref(seed);
    return {
      rows,
      add: () => rows.value.push({ id: rows.value.length ? rows.value[rows.value.length - 1].id + 1 : 0, label: `row ${rows.value.length}`, value: 0 }),
      update: () => { const r = rows.value[0]; if (r) r.value++; },
      remove: () => rows.value.shift(),
    };
  },
  template: `<div>
    <button @click="add">add</button><button @click="update">update</button><button @click="remove">remove</button>
    <table><tbody>
      <tr v-for="r in rows" :key="r.id"><td>{{ r.id }}</td><td>{{ r.label }}</td><td>{{ r.value }}</td></tr>
    </tbody></table>
  </div>`,
}).mount("#app");
