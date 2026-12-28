<script>
  let rows = $state(
    Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}`, value: 0 })),
  );
  function add() {
    const id = rows.length ? rows[rows.length - 1].id + 1 : 0;
    rows.push({ id, label: `row ${id}`, value: 0 });
  }
  function update() {
    if (rows[0]) rows[0].value++;
  }
  function remove() {
    rows.shift();
  }
</script>

<button onclick={add}>add</button>
<button onclick={update}>update</button>
<button onclick={remove}>remove</button>
<table>
  <tbody>
    {#each rows as r (r.id)}
      <tr><td>{r.id}</td><td>{r.label}</td><td>{r.value}</td></tr>
    {/each}
  </tbody>
</table>
