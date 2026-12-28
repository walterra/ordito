import { LitElement, html } from "lit";

class Hello extends LitElement {
  n = 0;
  createRenderRoot() {
    return this;
  }
  render() {
    return html`<div>
      <h1>hello</h1>
      <p><span>${this.n}</span><button @click=${() => { this.n++; this.requestUpdate(); }}>+1</button></p>
    </div>`;
  }
}
customElements.define("x-hello", Hello);
document.getElementById("app").append(document.createElement("x-hello"));
