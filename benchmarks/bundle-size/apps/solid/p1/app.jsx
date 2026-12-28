import { render } from "solid-js/web";
import { createSignal, For } from "solid-js";

function App() {
  const [count, setCount] = createSignal(0);
  const [items, setItems] = createSignal(["a", "b", "c"]);
  const move = (i, d) => setItems((xs) => {
    const j = i + d;
    if (j < 0 || j >= xs.length) return xs;
    const next = [...xs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  return (
    <div>
      <p>{count()}</p>
      <button onClick={() => setCount(count() + 1)}>+</button>
      <button onClick={() => setCount(count() - 1)}>-</button>
      <button onClick={() => setItems((xs) => [...xs, `item ${xs.length}`])}>add</button>
      <For each={items()}>
        {(label, i) => (
          <li>
            {label}{" "}
            <button onClick={() => move(i(), -1)}>▲</button>
            <button onClick={() => move(i(), 1)}>▼</button>
          </li>
        )}
      </For>
    </div>
  );
}
render(() => <App />, document.getElementById("app"));
