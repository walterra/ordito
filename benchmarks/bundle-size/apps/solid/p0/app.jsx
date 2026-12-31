import { render } from "solid-js/web";
import { createSignal } from "solid-js";

function App() {
  const [n, setN] = createSignal(0);
  return (
    <div>
      <h1>hello</h1>
      <p><span>{n()}</span><button onClick={() => setN(n() + 1)}>+1</button></p>
    </div>
  );
}
render(() => <App />, document.getElementById("app"));
