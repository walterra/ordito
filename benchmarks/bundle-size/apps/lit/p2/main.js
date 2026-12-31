import { LitElement, html } from "lit";

const seed = Array.from({ length: 1000 }, (_, i) => ({ id: i, label: `row ${i}`, value: 0 }));

class RowTable extends LitElement {
  rows = seed;
  createRenderRoot() {
    return this;
  }
  render() {
    return html`<div>
      <button @click=${() => { const id = this.rows.length ? this.rows[this.rows.length - 1].id + 1 : 0; this.rows = [...this.rows, { id, label: `row ${id}`, value: 0 }]; }}>add</button>
      <button @click=${() => { this.rows = this.rows.map((r, i) => (i === 0 ? { ...r, value: r.value + 1 } : r)); }}>update</button>
      <button @click=${() => { this.rows = this.rows.slice(1); }}>remove</button>
      <table><tbody>${this.rows.map((r) => html`<tr><td>${r.id}</td><td>${r.label}</td><td>${r.value}</td></tr>`)}</tbody></table>
    </div>`;
  }
}
customElements.define("x-row-table", RowTable);
document.getElementById("app").append(document.createElement("x-row-table"));
