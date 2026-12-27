/**
 * Composite TemplateResults: pair a rendered template with an extra kernel
 * {@link Scope} so components can own imperative lifecycles (portals,
 * overlays, focus traps) that die with the component's own `dispose()`.
 *
 * Components are plain functions, not scope-owned: the `html` runtime
 * creates a scope per template, but effects created in the component body
 * before the template runs would register with no scope and leak. The
 * composite result disposes both halves — the template scope AND the
 * component scope — so `mount`/`render` teardown is complete.
 */
import { effectScope, type Scope } from "@orditojs/core";
import type { TemplateResult } from "@orditojs/core";

/**
 * Run `fn` (which may create effects) inside a fresh scope and return the
 * scope handle. Callers pass it to {@link composite} so the scope's
 * disposals run with the component's teardown.
 */
export function componentScope(): Scope {
  return effectScope();
}

/**
 * Wrap a template result so disposing it also disposes `scope` (template
 * scope first, then the component scope — portals open inside the component
 * scope are torn down before their host template disappears).
 */
export function composite(root: TemplateResult, scope: Scope): TemplateResult {
  return {
    fragment: root.fragment,
    dispose(): void {
      root.dispose();
      scope.dispose();
    },
  };
}