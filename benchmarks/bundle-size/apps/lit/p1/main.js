import { LitElement, html } from "lit";

class TodoList extends LitElement {
  count = 0;
  items = ["a", "b", "c"];
  createRenderRoot() {
    return this;
  }
  move(i, d) {
    const j = i + d;
    if (j < 0 || j >= this.items.length) return;
    const xs = [...this.items];
    [xs[i], xs[j]] = [xs[j], xs[i]];
    this.items = xs;
    this.requestUpdate();
  }
  render() {
    return html`<div>
      <p>count: ${this.count}</p>
      <button @click=${() => { this.count++; this.requestUpdate(); }}>+</button>
      <button @click=${() => { this.count--; this.requestUpdate(); }}>-</button>
      <button @click=${() => { this.items = [...this.items, `item ${this.items.length}`]; this.requestUpdate(); }}>add</button>
      <ul>${this.items.map((label, i) => html`<li>
        ${label}{" "}
        <button @click=${() => this.move(i, -1)}>▲</button>
        <button @click=${() => this.move(i, 1)}>▼</button>
      </li>`)}</ul>
    </div>`;
  }
}
customElements.define("x-todo-list", TodoList);
document.getElementById("app").append(document.createElement("x-todo-list"));
