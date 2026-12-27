/**
 * ordito dom — the error boundary: containment with fallback rendering
 * and retry.
 *
 * `errorBoundary(fallback, render)` renders a subtree inside its own
 * effect scope and registers it as an error boundary (the kernel seam in
 * `src/kernel/boundary.ts`). Errors thrown by the subtree's effects at
 * flush time — a column whose resource died, a binding that woke into a
 * throw — are contained: the failed subtree is replaced by the fallback
 * rendering and everything OUTSIDE the boundary keeps working (the rest of
 * the flush continues untouched). Errors thrown outside any boundary
 * surface to the host exactly as before; nothing is silently swallowed.
 *
 * Lifecycle guarantees:
 * - entering the fallback disposes the failed scope (every effect and
 *   listener the subtree created is torn down);
 * - `retry()` re-renders the subtree in a fresh scope;
 * - `onError(error)` fires once per failure — the reporting seam for
 *   OpenTelemetry (record the exception on the active span here).
 */

import {
  runInErrorBoundary,
  type ErrorBoundaryHandle,
} from "../kernel/boundary.ts";
import { effectScope, type Scope } from "../kernel/scope.ts";
import type { TemplateResult } from "./template.ts";

/**
 * The result of {@link errorBoundary}: a {@link TemplateResult} (mountable
 * and interpolatable like any template) that can also be retried and
 * inspected.
 */
export interface ErrorBoundaryResult extends TemplateResult {
  /**
   * Re-render the subtree in a fresh scope after a failure. No-op while
   * the boundary is healthy. If rendering fails again, the fallback comes
   * back and `onError` fires for the new error.
   */
  retry(): void;
  /** Whether the boundary is currently showing its fallback. */
  readonly failed: boolean;
  /** The error currently caught (shown in the fallback), or `null`. */
  readonly error: unknown;
}

/** Options for {@link errorBoundary}. */
export interface ErrorBoundaryOptions {
  /**
   * Called once per failure with the contained error — the reporting seam
   * for OTEL (`Span.recordException`) or any host error channel.
   */
  onError?(error: unknown): void;
}

/**
 * Render `render` as a contained subtree; on failure show `fallback`
 * instead.
 *
 * `fallback` is either a ready {@link TemplateResult} (adopted — the
 * boundary disposes it with itself) or a function of the caught error,
 * called once per failure to build a fresh one.
 *
 * @example
 * ```ts
 * const board = errorBoundary(
 *   (error) => html`<p class="col-error">Column failed: ${String(error)}</p>`,
 *   () => html`<div class="col">${items}</div>`,
 *   { onError: (err) => span.recordException(err as Error) },
 * );
 * mount(board, app);
 * // ... later, from a "Retry" button:
 * board.retry();
 * ```
 */
export function errorBoundary(
  fallback: TemplateResult | ((error: unknown) => TemplateResult),
  render: () => TemplateResult,
  options: ErrorBoundaryOptions = {},
): ErrorBoundaryResult {
  // The boundary occupies one node in the mounted tree: the anchor. Content
  // and fallback nodes are placed after it, so the boundary can swap them
  // in place after mounting (when the caller moved its nodes out of the
  // fragment) without ever guessing at siblings.
  const fragment = document.createDocumentFragment();
  const anchor = document.createComment("ordito:error-boundary");
  fragment.appendChild(anchor);

  let scope: Scope = effectScope();
  let content: TemplateResult | null = null;
  let fallbackResult: TemplateResult | null = null;
  /** True when fallbackResult was built by the fallback function — only
   * then is it disposed when it leaves the tree (a caller-passed instance
   * is adopted and lives until the boundary itself is disposed). */
  let fallbackOwned = false;
  /** The nodes currently placed in the tree (content or fallback). */
  let currentNodes: Node[] = [];
  let failed = false;
  let reported = false;
  let caughtError: unknown = null;
  let disposed = false;

  function removeCurrentNodes(): void {
    for (const node of currentNodes) {
      if (node.parentNode !== null) node.parentNode.removeChild(node);
    }
    currentNodes = [];
  }

  function place(result: TemplateResult): void {
    const nodes = [...result.fragment.childNodes];
    currentNodes = nodes;
    const parent = anchor.parentNode;
    if (parent === null) {
      // Not mounted yet: keep the nodes in our fragment, after the anchor.
      for (const node of nodes) fragment.appendChild(node);
    } else {
      for (const node of nodes) parent.insertBefore(node, anchor.nextSibling);
    }
  }

  const handle: ErrorBoundaryHandle = {
    catch(error: unknown): boolean {
      if (disposed || failed) return true; // contained already (idempotent)
      failed = true;
      caughtError = error;
      if (!reported) {
        reported = true;
        options.onError?.(error);
      }
      // The failed subtree is torn down: its scope, its template (cascading
      // to every nested template, effect and listener it owns).
      scope.dispose();
      if (content !== null) content.dispose();
      content = null;
      removeCurrentNodes();
      fallbackResult =
        typeof fallback === "function" ? fallback(error) : fallback;
      fallbackOwned = typeof fallback === "function";
      place(fallbackResult);
      return true;
    },
  };

  function mountContent(): void {
    content = null;
    scope = effectScope();
    try {
      content = scope.run(() => runInErrorBoundary(handle, render));
    } catch (error) {
      // The render itself threw (not an effect body): contain it too.
      handle.catch(error);
    }
    if (content !== null && failed) {
      // The subtree failed during this mount: drop its unplaced nodes.
      content.dispose();
      content = null;
    }
    if (content !== null) place(content);
  }

  mountContent();

  return {
    fragment,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      scope.dispose();
      content?.dispose();
      fallbackResult?.dispose();
      content = null;
      fallbackResult = null;
      currentNodes = [];
    },
    retry(): void {
      if (!failed || disposed) return;
      failed = false;
      reported = false;
      caughtError = null;
      removeCurrentNodes();
      if (fallbackResult !== null) {
        if (fallbackOwned) fallbackResult.dispose();
        fallbackResult = null;
        fallbackOwned = false;
      }
      mountContent();
    },
    get failed(): boolean {
      return failed;
    },
    get error(): unknown {
      return caughtError;
    },
  };
}