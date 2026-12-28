<script>
  let items = $state(
    Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 })),
  );
  let view = $state("list");
  const doneCount = $derived(items.filter((it) => it.done).length);
  const remaining = $derived(items.length - doneCount);
  function toggle(id) {
    const it = items.find((x) => x.id === id);
    if (it) it.done = !it.done;
  }
</script>

<nav>
  <button onclick={() => (view = "list")}>list</button>
  <button onclick={() => (view = "stats")}>stats</button>
  <button onclick={() => (view = "about")}>about</button>
</nav>
{#if view === "stats"}
  <p>done: {doneCount} — remaining: {remaining}</p>
{:else if view === "about"}
  <p>about: a tiny store demo.</p>
{:else}
  {#each items as it (it.id)}
    <li onclick={() => toggle(it.id)}>{it.done ? "✔ " : ""}item {it.id}</li>
  {/each}
{/if}
