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
 * computed) renders normally. Keyed-list slots adopt their server nodes by
 * key: a `keyed()` result carries an `adoptKeyed` hook (src/dom/keyed.ts)
 * that the adopt matcher feeds the server's marked (`data-okey`) item nodes,
 * so surviving keys reuse the exact server nodes — bindings wired onto them
 * via per-item adoption — while keys the server didn't render are created
 * normally and server nodes for stale keys are discarded. Unkeyed list
 * bindings (plain array slots) keep the v0.1 behavior: contents re-render.
 * If `component()` returns a `keyed()` result directly, its marked nodes in
 * `root` are adopted the same way.
 *
 * Because adoption moves nodes through the list's fragment, a focused input
 * inside the adopted subtree would lose focus to the transient detach;
 * `hydrate()` therefore captures `document.activeElement` beforehand and
 * restores it once the adopted tree is back in `root`.
 *
 * Structural mismatch never falls back to a silent re-render: it throws a
 * clear "ordito: hydration mismatch at ..." error identifying the template
 * path and what the DOM had instead.
 *
 * Composes with state resumability: pair with `rehydrate()` (src/ssr/payload.ts)
 * so resource-driven views hydrate with their data already present — no
 * pending flash, no refetch.
 */

import { renderForAdoption, isKeyedItemNode, type TemplateResult } from "../dom/template.ts";

/**
 * Hydrate server-rendered markup: wire the template's bindings onto the
 * EXISTING DOM inside `root` instead of creating new nodes. `component` is
 * invoked in adopt-mode: structure elements are reused (node identity
 * preserved), attribute slots bind onto the corresponding existing
 * attributes, text slots bind onto existing text nodes when the slot is the
 * parent's only text content, or an inserted empty marker text node
 * otherwise, and keyed-list slots adopt the server's item nodes by key
 * (zero node replacements for surviving keys). The element focused before
 * hydration is refocused after the adopt moves. Effects and listeners
 * register in a kernel effectScope created for the call; the returned
 * disposer tears everything down (idempotent). Throws a clear "ordito:
 * hydration mismatch at ..." error when the existing DOM does not
 * structurally match the template.
 */
export function hydrate(
  root: Element,
  component: () => TemplateResult,
): () => void {
  // Adoption moves nodes through fragments; a focused element inside the
  // subtree would lose focus to the transient detach. Remember it, and
  // restore it once the adopted tree is back in `root`.
  const focused = document.activeElement;
  const result = renderForAdoption(root, component);
  // A keyed list hydrated directly (component() returns the keyed result):
  // adopt root's marked item nodes before its fragment goes back in.
  if (result.adoptKeyed !== undefined) {
    const marked = [...root.childNodes].filter(isKeyedItemNode);
    if (marked.length > 0) {
      for (const node of marked) root.removeChild(node);
      result.adoptKeyed(marked);
    }
  }
  // The adopted tree now lives in the fragment; move it back into `root`
  // (node identity is preserved by the move).
  root.appendChild(result.fragment);
  if (focused !== null && focused !== document.body && focused.isConnected) {
    const focusable = focused as Element & { focus?: () => void };
    if (typeof focusable.focus === "function") focusable.focus();
  }
  return () => result.dispose();
}