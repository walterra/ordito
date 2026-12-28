/**
 * ordito interop — islands: mounting ordito widgets inside a foreign page.
 *
 * An island is the seam a non-ordito app (typically React) uses to embed an
 * ordito widget: the host page marks an element with an
 * `data-ordito-island="<id>"` marker, registers an ordito mount function for
 * that id with {@link defineIsland}, and calls {@link mountIslands} once its
 * route is in the DOM. Each marked element is mounted exactly once; re-scans
 * are idempotent, and teardown runs through the kernel scope system so every
 * effect, listener, and resource an island created dies with it.
 *
 * This module imports no third-party code — react never appears here. The
 * bridge is framework-agnostic on purpose: the host app owns its own
 * lifecycle and simply calls the returned dispose.
 *
 * ## Pattern: ordito inside React (islands)
 *
 * ```tsx
 * // Inside the React app — react stays imported by the app, never by ordito.
 * import { useEffect, useRef } from "react";
 * import { defineIsland, mountIslands } from "@orditojs/core/src/interop/islands.ts";
 * import { Counter } from "./ordito/widgets.ts"; // an ordito view
 *
 * // Register once, e.g. in the widget module:
 * defineIsland((el) => {
 *   // mount() adopts the template's nodes into el and returns its disposer.
 *   return mount(Counter(), el);
 * }, "counter");
 *
 * function CounterRoute() {
 *   const ref = useRef<HTMLDivElement>(null);
 *   useEffect(() => {
 *     // Scope the scan to the host element; the cleanup disposes every
 *     // island mounted from it — the no-leaks-on-unmount guarantee.
 *     const el = ref.current;
 *     return el === null ? undefined : mountIslands(el).dispose;
 *   }, []);
 *   return <div ref={ref} data-ordito-island="counter" />;
 * }
 * ```
 *
 * The ref'd container carries the marker and is the scan root at the same
 * time — the scan matches the root itself, not just its descendants, so this
 * pattern mounts.
 *
 * The reverse direction (React inside ordito) is the component adapter in
 * `src/interop/adapter.ts`; the migration-codemod mapping lives in that
 * module's docs.
 *
 * ## Discovery rules
 *
 * - By default every element matching `[data-ordito-island]` inside the scan
 *   root is a marker — and so is the root itself when it carries the marker
 *   (`mountIslands(el)` mounts `el`, matching a whole-document scan; a
 *   `Document` root is never its own marker). `options.selector` replaces the
 *   selector entirely and `options.attribute` replaces the attribute the
 *   island id is read from.
 * - The marker's attribute value names the island: `defineIsland(fn, "id")`
 *   registers it under `"id"`, and only the islands passed via
 *   `options.islands` (or all registered ones, by default) are candidates.
 * - A valueless marker (`data-ordito-island` with an empty value) resolves to
 *   the sole candidate island; with several candidates that is an error.
 * - A marker naming an unregistered island id throws — a typo should fail
 *   loudly, not silently skip.
 * - Mounts run in document order, and after each island mounts, its freshly
 *   rendered subtree is scanned again, so markers the island creates (nested
 *   islands) mount too. Elements are tracked globally: a marker mounted by
 *   any scan is never mounted twice.
 */
import { effectScope } from "../kernel/scope.ts";

/** The default marker attribute; overridable per scan via `options.attribute`. */
export const ISLAND_ATTR = "data-ordito-island";

/** A registered island: an id markers select by, plus its mount function. */
export interface IslandDefinition {
  /** The id a `[data-ordito-island="<id>"]` marker selects. */
  readonly id: string;
  /**
   * Mount the widget into `el` and return its teardown. The function runs
   * inside a fresh kernel scope, so ordito effects it creates (via `effect`,
   * `html` templates, `mount`) are disposed together with the returned
   * teardown when the island unmounts.
   */
  readonly mount: (el: Element) => () => void;
}

/** Options for a single {@link mountIslands} scan. */
export interface MountIslandsOptions {
  /** Attribute the island id is read from. Defaults to {@link ISLAND_ATTR}. */
  readonly attribute?: string;
  /** Selector matching markers; replaces the attribute-based one entirely. */
  readonly selector?: string;
  /**
   * Candidate islands for this scan. Defaults to every island passed to
   * {@link defineIsland}. A marker's value must name one of these, or (when
   * the value is empty) this set must hold exactly one island.
   */
  readonly islands?: readonly IslandDefinition[];
}

/** What one {@link mountIslands} scan mounted, plus its teardown. */
export interface IslandMountResult {
  /** The elements this scan mounted, in document order. */
  readonly mounted: readonly Element[];
  /**
   * Dispose every island this scan mounted, running each island's teardown
   * and disposing its kernel scope. Idempotent; disposed elements are
   * untracked, so a later scan may mount them again.
   */
  dispose(): void;
}

let sequence = 0;

/** id -> definition, filled by {@link defineIsland}; redefinition replaces. */
const registry = new Map<string, IslandDefinition>();

/** element -> handle disposal, so re-scans never double-mount. */
const handles = new Map<Element, () => void>();

/**
 * Register an island. The mount function receives the marked element and
 * returns its teardown. Registering under a name that already exists
 * replaces the earlier definition (HMR-friendly); names are optional and
 * default to `island-<n>`.
 */
export function defineIsland(
  mount: (el: Element) => () => void,
  name?: string,
): IslandDefinition {
  sequence += 1;
  const definition: IslandDefinition = { id: name ?? `island-${sequence}`, mount };
  registry.set(definition.id, definition);
  return definition;
}

/** Is `el` currently a live island (mounted and not yet disposed)? */
export function isIslandMounted(el: Element): boolean {
  return handles.has(el);
}

/**
 * Dispose a single island by element. Returns false when the element is not
 * a live island. Useful from host-side cleanup that only has the element
 * (React's `useEffect` cleanup, a route teardown) rather than the scan
 * result.
 */
export function unmountIsland(el: Element): boolean {
  const dispose = handles.get(el);
  if (dispose === undefined) return false;
  handles.delete(el);
  dispose();
  return true;
}

/**
 * Scan `root` (defaults to the whole document) for island markers, mount
 * every unmounted one, and return a handle disposing what this scan
 * mounted. See the module docs for discovery rules; re-scans are idempotent
 * because mounted elements are tracked globally.
 */
export function mountIslands(
  root: Element | Document = document,
  options: MountIslandsOptions = {},
): IslandMountResult {
  const attribute = options.attribute ?? ISLAND_ATTR;
  const selector = options.selector ?? `[${attribute}]`;
  const candidates: readonly IslandDefinition[] = options.islands ?? [...registry.values()];
  const mountedNow: Element[] = [];

  const resolveIsland = (el: Element): IslandDefinition => {
    const id = (el.getAttribute(attribute) ?? "").trim();
    if (id === "") {
      if (candidates.length === 1) return candidates[0]!;
      throw new Error(
        `ordito: island marker on <${el.tagName.toLowerCase()}> has no id and ${candidates.length} candidate islands are registered; name the marker or pass options.islands`,
      );
    }
    const found = candidates.find((island) => island.id === id);
    if (found === undefined) {
      throw new Error(
        `ordito: island marker on <${el.tagName.toLowerCase()}> names "${id}", but no island with that id is registered`,
      );
    }
    return found;
  };

  const mountMarker = (el: Element): void => {
    if (handles.has(el)) return;
    const island = resolveIsland(el);
    const scope = effectScope();
    let teardown: (() => void) | null = null;
    try {
      scope.run(() => {
        const returned = island.mount(el) as (() => void) | void;
        teardown = typeof returned === "function" ? returned : null;
      });
    } catch (error) {
      scope.dispose();
      throw error;
    }
    // Teardown first, then the scope's own effects/listeners: whatever the
    // island mounted, the ordito side dies after it.
    scope.onDispose(() => {
      teardown?.();
      teardown = null;
    });
    handles.set(el, () => scope.dispose());
    mountedNow.push(el);
    // Markers the island just rendered live inside this subtree; mount them
    // too. Recursion terminates because already-mounted elements are skipped.
    scan(el);
  };

  function scan(scopeRoot: Element | Document): void {
    // querySelectorAll never includes the element it is called on, so match
    // the root itself first; otherwise a marker sitting on the scan root
    // (the natural host-framework pattern: a container ref carrying the
    // marker) would be silently skipped. Only node type 1 (Element) can
    // carry markers — Document/other roots fall through to the query below.
    // Re-entry via mountMarker's scan(el) terminates because mountMarker
    // skips already-tracked elements. nodeType is checked instead of
    // `instanceof Element` because these tests run under jsdom, whose
    // globals are not exposed on globalThis.
    if (scopeRoot.nodeType === 1 /* Node.ELEMENT_NODE */) {
      const root = scopeRoot as Element;
      if (root.matches(selector)) mountMarker(root);
    }
    for (const node of [...scopeRoot.querySelectorAll(selector)]) {
      mountMarker(node as Element);
    }
  }

  scan(root);

  return {
    mounted: [...mountedNow],
    dispose(): void {
      for (const el of mountedNow) {
        const dispose = handles.get(el);
        handles.delete(el);
        dispose?.();
      }
      mountedNow.length = 0;
    },
  };
}