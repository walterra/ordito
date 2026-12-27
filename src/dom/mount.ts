/**
 * filament dom — component construction and mounting.
 *
 * `mount` adopts a template's rendered nodes into a live element and hands
 * back the template's disposer, so callers get one handle for teardown.
 */
import type { TemplateResult } from "./template.ts";

/**
 * Identity wrapper that makes component declarations read like components:
 * `const Counter = component(() => html`<p>0</p>`);`
 * It adds no behavior — filament has no component instances, only templates
 * whose bindings live in a kernel scope.
 */
export function component(fn: () => TemplateResult): () => TemplateResult {
  return fn;
}

/**
 * Append every top-level node of `result`'s fragment into `parent`, adopting
 * them into `parent`'s tree, and return the disposer that tears down the
 * template's effects and listeners (idempotent). The DOM nodes themselves
 * stay mounted; remove them yourself if you need to unmount.
 */
export function mount(result: TemplateResult, parent: Element): () => void {
  for (const node of [...result.fragment.childNodes]) {
    parent.appendChild(node);
  }
  return () => result.dispose();
}