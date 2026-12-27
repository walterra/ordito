/**
 * ordito dom — the portal primitive.
 *
 * {@link portal} moves a template's already-rendered nodes into another part
 * of the document (default `document.body`) so content can escape overflow
 * and stacking contexts, while keeping every binding live: the nodes keep
 * their identity, effects keep writing into them, and disposal is wired into
 * the current kernel scope (plus callable explicitly).
 */
import { getCurrentScope } from "../kernel/scope.ts";
import type { TemplateResult } from "./template.ts";

// ---------------------------------------------------------------------------
// portal
// ---------------------------------------------------------------------------

/** Options for {@link portal}. */
export interface PortalOptions {
  /**
   * The element the nodes are moved into. Defaults to `document.body` —
   * the escape hatch out of overflow/stacking contexts.
   */
  target?: Element;
}

/**
 * A live portal: the moved nodes plus teardown. Disposal removes the nodes
 * from the target and disposes the content template (stopping its effects
 * and listeners). Disposal is automatic when the portal is created inside a
 * kernel scope (the scope's disposal cascades) and always callable
 * explicitly; it is idempotent.
 */
export interface PortalResult {
  /**
   * The top-level nodes that were moved into the target, in document
   * order — the handle callers can adopt, observe, or remove individually.
   */
  readonly nodes: readonly Node[];
  /** The element the nodes were moved into. */
  readonly target: Element;
  /** Tear the portal down: remove the nodes and dispose the content. Idempotent. */
  dispose(): void;
  /** Whether {@link PortalResult.dispose} has run. */
  readonly disposed: boolean;
}

/**
 * Render `content` into another part of the document: the template's
 * rendered nodes are MOVED (same Node objects, bindings intact) into
 * `options.target` (default `document.body`) and keep updating reactively.
 *
 * Lifetime: disposal is registered on the current kernel scope when one is
 * active, so disposing the owning scope tears the portal down (nodes are
 * removed, the content template's effects and listeners stop). `dispose()`
 * does the same on demand; repeated disposal is a no-op.
 *
 * Focus behavior: because the nodes are moved rather than recreated, DOM
 * state — including focus on a two-way input — is identical to in-tree
 * content.
 */
export function portal(content: TemplateResult, options?: PortalOptions): PortalResult {
  const target = options?.target ?? document.body;
  const nodes = [...content.fragment.childNodes];
  for (const node of nodes) target.appendChild(node);

  let isDisposed = false;
  const teardown = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    for (const node of nodes) node.parentNode?.removeChild(node);
    content.dispose();
  };

  getCurrentScope()?.onDispose(teardown);

  return {
    nodes,
    target,
    dispose: teardown,
    get disposed(): boolean {
      return isDisposed;
    },
  };
}
