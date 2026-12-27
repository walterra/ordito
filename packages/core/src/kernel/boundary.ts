/**
 * ordito kernel — the error-boundary registry (containment seam).
 *
 * The kernel does not know what a fallback looks like; it only needs one
 * place to ask "is anyone containing this?". `effect()` captures the
 * innermost boundary active at CREATION time (the same rule as scopes and
 * async contexts) and consults it when a body throws — including re-runs
 * executed later by the scheduler. When a boundary answers `true`, the
 * throw is contained there and the rest of the flush continues; when no
 * boundary is active the error rethrows, so uncaught errors still surface
 * to the host exactly as before.
 *
 * The dom layer (`src/dom/error-boundary.ts`) builds boundaries on this
 * seam: fallback rendering, scope disposal, retry.
 */

/** An active containment boundary, as the kernel sees it. */
export interface ErrorBoundaryHandle {
  /**
   * Offer a thrown error to the boundary. Return `true` when the error is
   * contained (the kernel then continues the flush), `false` to rethrow.
   */
  catch(error: unknown): boolean;
}

/** The stack of boundaries active during creation (effects, templates). */
const stack: ErrorBoundaryHandle[] = [];

/**
 * Run `fn` with `boundary` as the innermost active error boundary.
 * Effects/computations created inside `fn` (directly, or within rendered
 * templates) report their body errors to `boundary` instead of rethrowing.
 * Boundaries nest: the innermost active one wins for the subtree.
 */
export function runInErrorBoundary<T>(
  boundary: ErrorBoundaryHandle,
  fn: () => T,
): T {
  stack.push(boundary);
  try {
    return fn();
  } finally {
    stack.pop();
  }
}

/** The innermost boundary active during creation, or `null`. */
export function getCurrentErrorBoundary(): ErrorBoundaryHandle | null {
  return stack.length === 0 ? null : stack[stack.length - 1]!;
}