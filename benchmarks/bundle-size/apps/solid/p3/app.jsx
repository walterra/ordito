import { render } from "solid-js/web";
import { createSignal, For, Show } from "solid-js";

function App() {
  const [items, setItems] = createSignal(
    Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 })),
  );
  const [view, setView] = createSignal("list");
  const doneCount = () => items().filter((it) => it.done).length;
  const remaining = () => items().length - doneCount();
  const toggle = (id) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, done: !x.done } : x)));
  return (
    <div>
      <nav>
        <button onClick={() => setView("list")}>list</button>
        <button onClick={() => setView("stats")}>stats</button>
        <button onClick={() => setView("about")}>about</button>
      </nav>
      <Show when={view() === "stats"}>
        <p>done: {doneCount()} — remaining: {remaining()}</p>
      </Show>
      <Show when={view() === "about"}>
        <p>about: a tiny store demo.</p>
      </Show>
      <Show when={view() === "list"}>
        <For each={items()}>
          {(it) => <li onClick={() => toggle(it.id)}>{it.done ? "✔ " : ""}{`item ${it.id}`}</li>}
        </For>
      </Show>
    </div>
  );
}
render(() => <App />, document.getElementById("app"));
