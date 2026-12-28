import { render } from "solid-js/web";
import { For, createSignal } from "solid-js";

const seed = Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}`, value: 0 }));

function App() {
  const [rows, setRows] = createSignal(seed);
  return (
    <div>
      <button onClick={() => setRows((rs) => [...rs, { id: rs.length ? rs[rs.length - 1].id + 1 : 0, label: `row ${rs.length}`, value: 0 }])}>add</button>
      <button onClick={() => setRows((rs) => rs.map((r, i) => (i === 0 ? { ...r, value: r.value + 1 } : r)))}>update</button>
      <button onClick={() => setRows((rs) => rs.slice(1))}>remove</button>
      <table><tbody>
        <For each={rows()}>
          {(r) => (
            <tr><td>{r.id}</td><td>{r.label}</td><td>{r.value}</td></tr>
          )}
        </For>
      </tbody></table>
    </div>
  );
}
render(() => <App />, document.getElementById("app"));
