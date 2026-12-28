<script>
  let count = $state(0);
  let items = $state(["a", "b", "c"]);
  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const xs = [...items];
    [xs[i], xs[j]] = [xs[j], xs[i]];
    items = xs;
  }
</script>

<p>count: {count}</p>
<button onclick={() => count++}>+</button>
<button onclick={() => count--}>-</button>
<button onclick={() => items.push(`item ${items.length}`)}>add</button>
{#each items as label, i (i)}
  <li>
    {label}{" "}
    <button onclick={() => move(i, -1)}>▲</button>
    <button onclick={() => move(i, 1)}>▼</button>
  </li>
{/each}
