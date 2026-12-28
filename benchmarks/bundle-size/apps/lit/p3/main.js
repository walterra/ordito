import { LitElement, html } from "lit";

class StoreApp extends LitElement {
  items = Array.from({ length: 10 }, (_, i) => ({ id: i, done: i % 2 === 0 }));
  view = "list";
  createRenderRoot() {
    return this;
  }
  get doneCount() {
    return this.items.filter((it) => it.done).length;
  }
  get remaining() {
    return this.items.length - this.doneCount;
  }
  toggle(id) {
    this.items = this.items.map((x) => (x.id === id ? { ...x, done: !x.done } : x));
    this.requestUpdate();
  }
  render() {
    return html`<div>
      <nav>
        <button @click=${() => { this.view = "list"; this.requestUpdate(); }}>list</button>
        <button @click=${() => { this.view = "stats"; this.requestUpdate(); }}>stats</button>
        <button @click=${() => { this.view = "about"; this.requestUpdate(); }}>about</button>
      </nav>
      ${this.view === "stats"
        ? html`<p>done: ${this.doneCount} — remaining: ${this.remaining}</p>`
        : this.view === "about"
          ? html`<p>about: a tiny store demo.</p>`
          : html`<ul>${this.items.map((it) => html`<li @click=${() => this.toggle(it.id)}>${it.done ? "✔ " : ""}item ${it.id}</li>`)}</ul>`}
    </div>`;
  }
}
customElements.define("x-store-app", StoreApp);
document.getElementById("app").append(document.createElement("x-store-app"));
