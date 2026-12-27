/**
 * ordito ssr — DOM-adopt hydration.
 *
 * {@link hydrate} wires a template's bindings onto the EXISTING DOM inside
 * `root` instead of creating new nodes: `component` is invoked in adopt-mode,
 * so the template's structure elements are matched against the
 * server-rendered markup and reused (node identity preserved), attribute
 * slots bind onto the corresponding existing attributes, and text slots bind
 * onto existing text nodes when the slot is the parent's only text content —
 * or onto an inserted empty marker text node otherwise (the surrounding
 * literal text is rebuilt from the template; element identity is what
 * survives, and text nodes are rebindable content).
 *
 * Adopt-mode mechanism: `renderForAdoption` (src/dom/template.ts) arms a
 * module-level one-shot root; the FIRST template invocation inside
 * `component()` — `html()` or a `compile()` factory — adopts onto the DOM,
 * while every nested invocation (template values, list items built by a
 * computed) renders normally. Because v0.1 list bindings have no keyed
 * diffing, a list slot re-renders its contents into the adopted markup
 * rather than reusing the server's list nodes.
 *
 * Structural mismatch never falls back to a silent re-render: it throws a
 * clear "ordito: hydration mismatch at ..." error identifying the template
 * path and what the DOM had instead.
 *
 * Composes with state resumability: pair with `rehydrate()` (src/ssr/payload.ts)
 * so resource-driven views hydrate with their data already present — no
 * pending flash, no refetch.
 */

import { renderForAdoption, type TemplateResult } from "../dom/template.ts";

/**
 * Hydrate server-rendered markup: wire the template's bindings onto the
 * EXISTING DOM inside `root` instead of creating new nodes. `component` is
 * invoked in adopt-mode: structure elements are reused (node identity
 * preserved), attribute slots bind onto the corresponding existing
 * attributes, text slots bind onto existing text nodes when the slot is the
 * parent's only text content, or an inserted empty marker text node
 * otherwise. Effects and listeners register in a kernel effectScope created
 * for the call; the returned disposer tears everything down (idempotent).
 * Throws a clear "ordito: hydration mismatch at ..." error when the existing
 * DOM does not structurally match the template.
 */
export function hydrate(
  root: Element,
  component: () => TemplateResult,
): () => void {
  const result = renderForAdoption(root, component);
  // The adopted tree now lives in the fragment; move it back into `root`
  // (node identity is preserved by the move).
  root.appendChild(result.fragment);
  return () => result.dispose();
}