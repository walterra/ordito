/**
 * ordito dom — the lazy boundary: code-split views with resource-like states.
 *
 * {@link lazy} wraps a dynamic import — `lazy(() => import("./view.ts"))` —
 * in a boundary that behaves like a resource: the boundary tracks
 * `pending` / `ready` / `errored` as reactive state (a kernel signal behind
 * a {@link Computed} status), renders an optional fallback while the chunk
 * loads, and swaps in the loaded view when it resolves. The boundary itself
 * is a {@link TemplateResult}: interpolatable inside `html` and mountable
 * with `mount`, exactly like any other template — that is ordito's component
 * surface (there are no component instances, only templates whose bindings
 * live in a kernel scope).
 *
 * Loader shapes. `loader` returns a promise that may resolve to:
 * - a component — `() => TemplateResult` (what `component()` wraps),
 * - a ready {@link TemplateResult},
 * - a module namespace (or CJS interop object) with a `default` export that
 *   is itself one of the above (the chain is unwrapped).
 *
 * When loading starts. The dynamic import is invoked at `lazy()` creation —
 * the chunk request starts as early as possible, so bundlers can code-split
 * the view out of the initial bundle. What is NOT started early is the view
 * itself: **the loaded module's resources begin fetching only after mount.**
 * A view renders — and only then do its `resource()`s fetch on their first
 * read — once the boundary's anchor is connected to the document (mounted).
 * Resolving a chunk before the boundary is mounted leaves the view unrendered
 * (zero fetches) until mounting connects it. On hosts without a
 * `MutationObserver` the view renders as soon as the chunk resolves; the
 * no-fetch-before-mount guarantee then depends on mounting before the
 * import settles.
 *
 * Errors. A rejected loader never crashes the graph: the boundary enters the
 * `errored` state with the error reachable through `boundary.error` (a
 * reactive computed), `boundary.error.peek()` or `boundary.peek().error`.
 * `retry()` re-invokes the loader from `errored`. A synchronous throw from
 * the loaded view's render is contained the same way. Effects the view
 * creates LATER (re-runs, listeners) compose with `errorBoundary`
 * (src/dom/error-boundary.ts): when the lazy boundary was created inside an
 * error boundary's subtree, the view's effect errors are offered to that
 * boundary instead of rethrowing.
 *
 * SSR. On the server, `lazy` always renders its fallback: the boundary's
 * fragment is never connected to a document, so the loaded view never
 * renders server-side — even if the import settles. The client bundle loads
 * the chunk and the boundary swaps in the view on mount.
 */
import { computed, signal, type Computed } from "../kernel/signal.ts";
import { effectScope, type Scope } from "../kernel/scope.ts";
import {
  getCurrentErrorBoundary,
  runInErrorBoundary,
  type ErrorBoundaryHandle,
} from "../kernel/boundary.ts";
import type { TemplateResult } from "./template.ts";

/** Lifecycle of a lazy boundary, mirroring the resource vocabulary. */
export type LazyStatus = "pending" | "ready" | "errored";

/** Snapshot state of a lazy boundary (the resource-shaped read). */
export interface LazyState {
  /** Current lifecycle state. */
  status: LazyStatus;
  /** The error currently caught (errored only), or `null`. */
  error: unknown;
}

/** An ordito component: a zero-arg function returning a {@link TemplateResult}. */
export type LazyComponent = () => TemplateResult;

/**
 * What a loader's promise may resolve to: a component, a ready template, or
 * a module namespace / interop object whose `default` export is one of those.
 */
export type LazyModule = LazyComponent | TemplateResult | { default: unknown };

/** The loader of a {@link lazy} boundary — typically a dynamic import. */
export type LazyLoader = () => Promise<LazyModule>;

/** Options for {@link lazy}. */
export interface LazyOptions {
  /**
   * Rendered while the boundary is `pending` (and kept visible while it is
   * `errored`, so the layout never collapses): either a ready
   * {@link TemplateResult} or a function building one. The fallback is built
   * at creation — server renders include it.
   */
  fallback?: TemplateResult | (() => TemplateResult);
}

/**
 * The result of {@link lazy}: a {@link TemplateResult} (interpolatable inside
 * `html` and mountable with `mount`) that also carries the boundary's
 * resource-like state and retry seam. Single-use: like every template, its
 * fragment is consumed once.
 */
export interface LazyBoundary extends TemplateResult {
  /** Reactive status — read it tracked (`status()`) or untracked (`status.peek()`). */
  readonly status: Computed<LazyStatus>;
  /** Reactive error read (`error()` / `error.peek()`): the caught error, or `null`. */
  readonly error: Computed<unknown>;
  /** Untracked snapshot of the whole state, resource-style. */
  peek(): LazyState;
  /**
   * Re-invoke the loader. Only meaningful from `errored` — a no-op while the
   * boundary is `pending` or `ready` (the same "no-op while healthy" rule as
   * `errorBoundary.retry`).
   */
  retry(): void;
}

/** Structural check for anything shaped like a {@link TemplateResult}. */
function isTemplateResultLike(value: unknown): value is TemplateResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { dispose?: unknown }).dispose === "function" &&
    (value as { fragment?: unknown }).fragment !== undefined
  );
}

/**
 * Normalize a loader resolution into a component: unwrap `default` chains
 * (module namespaces and CJS interop), then accept a component function or
 * a ready template. Anything else throws — the throw becomes the boundary's
 * `errored` state, never a graph crash.
 */
function resolveComponent(mod: unknown): LazyComponent {
  let current: unknown = mod;
  while (
    typeof current === "object" &&
    current !== null &&
    !isTemplateResultLike(current) &&
    (current as { default?: unknown }).default !== undefined
  ) {
    current = (current as { default: unknown }).default;
  }
  if (typeof current === "function") return current as LazyComponent;
  if (isTemplateResultLike(current)) return () => current as TemplateResult;
  throw new Error(
    "ordito: lazy() loader must resolve to a component, a TemplateResult, or a module with a default export",
  );
}

/**
 * Create a mount observer for a detached fragment, or `null` when the host
 * has no MutationObserver (jsdom and browsers both have one). The callback
 * fires on document mutations so a boundary mounted AFTER its chunk resolved
 * still renders; once the content is placed the observer is disconnected.
 */
function createMountObserver(onChange: () => void): MutationObserver | null {
  if (typeof document === "undefined") return null;
  const ctor =
    typeof MutationObserver === "function"
      ? MutationObserver
      : document.defaultView?.MutationObserver;
  if (typeof ctor !== "function") return null;
  const observer = new ctor(onChange);
  observer.observe(document, { childList: true, subtree: true });
  return observer;
}

/**
 * Wrap `loader` in a lazy boundary with `pending` / `ready` / `errored`
 * states, an optional fallback, and a retry seam.
 *
 * @example
 * ```ts
 * const board = lazy(() => import("./board.ts"), {
 *   fallback: () => html`<p class="loading">Board…</p>`,
 * });
 * mount(html`<main>${board}</main>`, app);
 * // board() -> { status: "pending" | "ready" | "errored", error }
 * // board.retry();  // from "errored"
 * ```
 */
export function lazy(
  loader: LazyLoader,
  options: LazyOptions = {},
): LazyBoundary {
  const scope: Scope = effectScope();
  // The boundary occupies one node in the mounted tree: the anchor. Content
  // and fallback nodes are placed after it, so the boundary can swap them in
  // place after mounting without ever guessing at siblings (the same anchor
  // discipline as errorBoundary).
  const fragment = document.createDocumentFragment();
  const anchor = document.createComment("ordito:lazy");
  fragment.appendChild(anchor);

  // The reactive state (resource-shaped): status/error computeds derive from it.
  const stateSignal = signal<LazyState>({ status: "pending", error: null });

  // The error boundary active at CREATION (the containment seam): effects
  // created while the loaded view renders report to it, so a lazy view inside
  // an errorBoundary composes with containment instead of rethrowing.
  const containingBoundary: ErrorBoundaryHandle | null =
    getCurrentErrorBoundary();

  // Fallback: built once at creation (server renders include it); its nodes
  // are kept so a retry can re-place them.
  let fallbackResult: TemplateResult | null = null;
  let fallbackNodes: Node[] = [];
  if (options.fallback !== undefined) {
    fallbackResult =
      typeof options.fallback === "function"
        ? options.fallback()
        : options.fallback;
    fallbackNodes = [...fallbackResult.fragment.childNodes];
    for (const node of fallbackNodes) fragment.appendChild(node);
  }
  let fallbackPlaced = fallbackNodes.length > 0;

  /** The normalized view, set when the chunk resolves. */
  let componentFn: LazyComponent | null = null;
  /** The rendered view (mounted when the boundary is connected). */
  let content: TemplateResult | null = null;
  let contentPlaced = false;
  /** Loader generation: stale resolutions (superseded by retry) are dropped. */
  let generation = 0;
  let disposed = false;

  const observer: MutationObserver | null = createMountObserver(() => sync());

  /** Has the boundary's anchor reached the document (i.e. is it mounted)? */
  const isMounted = (): boolean => anchor.isConnected;

  function removeNodes(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (node.parentNode !== null) node.parentNode.removeChild(node);
    }
  }

  /** Place nodes after the anchor — in the live tree, or in our fragment. */
  function placeNodes(nodes: readonly Node[]): void {
    const parent = anchor.parentNode;
    if (parent === null) {
      for (const node of nodes) fragment.appendChild(node);
    } else {
      for (const node of nodes) parent.insertBefore(node, anchor.nextSibling);
    }
  }

  /** Render the loaded view and swap it in for the fallback. */
  function renderContent(): void {
    if (disposed || contentPlaced || componentFn === null) return;
    let result: TemplateResult;
    const render = componentFn as LazyComponent;
    try {
      // The view renders inside the boundary scope, inside the containing
      // error boundary (when one was active at creation) so its effects
      // compose with containment.
      result = scope.run(() =>
        containingBoundary !== null
          ? runInErrorBoundary(containingBoundary, render)
          : render(),
      );
      if (!isTemplateResultLike(result)) {
        throw new Error(
          "ordito: lazy() component must return a TemplateResult",
        );
      }
    } catch (error) {
      // A render-time throw becomes the errored state, never a crash.
      stateSignal.set({ status: "errored", error });
      return;
    }
    content = result;
    contentPlaced = true;
    observer?.disconnect();
    placeNodes([...result.fragment.childNodes]);
    if (fallbackPlaced) {
      removeNodes(fallbackNodes);
      fallbackPlaced = false;
    }
  }

  /**
   * Bring the DOM in line with the state, if the boundary is mounted. Called
   * on state changes and by the mount observer (a boundary mounted after its
   * chunk resolved renders here). Without an observer (host lacks
   * MutationObserver) the view renders on resolve regardless of mounting.
   */
  function sync(): void {
    if (disposed || contentPlaced) return;
    if (stateSignal.peek().status !== "ready") return;
    if (observer === null || isMounted()) renderContent();
  }

  /** Invoke the loader and wire its settlement into the state machine. */
  function load(): void {
    const gen = generation;
    let promise: Promise<unknown>;
    try {
      promise = Promise.resolve(loader());
    } catch (error) {
      stateSignal.set({ status: "errored", error });
      return;
    }
    promise.then(
      (mod: unknown) => {
        if (disposed || gen !== generation) return;
        let component: LazyComponent;
        try {
          component = resolveComponent(mod);
        } catch (error) {
          stateSignal.set({ status: "errored", error });
          return;
        }
        componentFn = component;
        stateSignal.set({ status: "ready", error: null });
        sync();
      },
      (error: unknown) => {
        if (disposed || gen !== generation) return;
        stateSignal.set({ status: "errored", error });
      },
    );
  }

  const api: LazyBoundary = {
    fragment,
    status: computed<LazyStatus>(() => stateSignal().status),
    error: computed<unknown>(() => stateSignal().error),
    peek(): LazyState {
      return stateSignal.peek();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      content?.dispose();
      content = null;
      if (typeof options.fallback === "function") fallbackResult?.dispose();
      fallbackResult = null;
      fallbackNodes = [];
      scope.dispose();
    },
    retry(): void {
      if (disposed) return;
      if (stateSignal.peek().status !== "errored") return; // no-op while healthy
      generation += 1;
      stateSignal.set({ status: "pending", error: null });
      if (!fallbackPlaced && fallbackNodes.length > 0) {
        placeNodes(fallbackNodes);
        fallbackPlaced = true;
      }
      load();
    },
  };

  load();
  return api;
}