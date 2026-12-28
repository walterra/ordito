/**
 * ordito dom — keyed list rendering with true reconciliation.
 *
 * {@link keyed} renders a list whose items have stable identities. On every
 * change, the list is diffed by key: surviving items keep the exact same DOM
 * nodes (only moved), new items are created via the render callback, and
 * evicted items' templates are disposed. Item identity, DOM state (focus,
 * input values) and live bindings survive reorder/insert/delete.
 *
 * The result's fragment ends with an empty anchor text node that marks the
 * insertion point; items are always positioned before it.
 *
 * Stable identity marker (SSR adoption): every item whose template renders
 * exactly one top-level ELEMENT gets that element stamped with
 * `data-okey="<key>"` (KEY_ATTR, src/dom/template.ts). `renderToString`
 * serializes the marker, and during `hydrate()` the keyed-list slot adopts
 * the server's marked nodes by key instead of re-rendering (see the
 * `adoptKeyed` hook on TemplateResult): items the server didn't render are
 * created normally, server nodes for keys no longer in the source are
 * discarded. Item templates with multiple top-level nodes (or a non-element
 * root) can't carry the marker and are always client-rendered.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope } from "../kernel/scope.ts";
import type { Computed, Signal } from "../kernel/signal.ts";
import {
  KEY_ATTR,
  pauseAdoption,
  renderForAdoptionOn,
  type TemplateResult,
} from "./template.ts";

/** Node kinds used here (DOM constants, spelled locally). */
const ELEMENT = 1;

/** Stable identity per item for a keyed list. */
export interface KeyOptions<T> {
  /**
   * Stable identity per item. Duplicate keys within one render must throw.
   */
  key: (item: T) => string | number;
}

/** A live item: its adopted nodes plus the template that created them. */
interface Entry {
  /** Adopted top-level nodes, moved (never recreated) across reconciles. */
  readonly nodes: readonly Node[];
  readonly template: TemplateResult;
}

/** A Signal/Computed: a zero-arg function carrying an untracked `peek`. */
interface ReactiveSource<T> {
  (): T;
  peek(): T;
}

function isReactiveSource(
  source: Signal<readonly unknown[]> | Computed<readonly unknown[]> | readonly unknown[],
): source is Signal<readonly unknown[]> | Computed<readonly unknown[]> {
  return (
    typeof source === "function" &&
    typeof (source as { peek?: unknown }).peek === "function"
  );
}

/**
 * Reactive keyed list. `source` is a Signal/Computed of `T[]` (re-reconciled
 * on change, batched by the kernel scheduler) or a plain array (rendered
 * once). `render(item)` is called once per item per appearance; its
 * TemplateResult's nodes are adopted and then MOVED (not recreated) as the
 * list changes — item identity, DOM state (focus, input values), and live
 * bindings survive reorder/insert/delete. Removed items' TemplateResults are
 * disposed. Duplicate keys in one list throw `Error("ordito: duplicate
 * key ...")`. Returns a TemplateResult usable anywhere `html` accepts one
 * (text slot); disposing it stops the source effect and disposes every
 * surviving item template.
 *
 * ### Nested lists
 *
 * A reactive source updates **its own list only**. An entry whose key
 * survives a reconcile is reused without `render(item)` running again —
 * that is the identity guarantee above, applied per level. So when a
 * `keyed()` render callback creates a nested `keyed()`, two rules follow:
 *
 * 1. **The nested source must be reactive end-to-end.** A plain array read
 *    off the item (`column.groups`) is captured once, when the item first
 *    appears. If the upstream data later changes under an unchanged outer
 *    key, `render` never runs again and the inner list keeps the old items
 *    forever. Re-derive the nested source from the top-level reactive
 *    source by key:
 *
 *    ```ts
 *    // STALE: column.groups is captured at render time.
 *    keyed(columns, { key: (c) => c.name }, (column) =>
 *      html`<section>${keyed(column.groups, keyByDate, renderGroup)}</section>`,
 *    );
 *
 *    // FIX: the inner source is a computed re-derived by key.
 *    keyed(columns, { key: (c) => c.name }, (column) => {
 *      const groups = computed(() => columns().find((c) => c.name === column.name)?.groups ?? []);
 *      return html`<section>${keyed(groups, keyByDate, renderGroup)}</section>`;
 *    });
 *    ```
 *
 * 2. **Content that must update for an unchanged key goes through bindings
 *    or the key itself.** Re-deriving the source propagates *structure*
 *    (inserts and evictions flow into the inner list), but a mutated field
 *    under an existing key does not re-render the inner item either. Render
 *    such fields through a `computed` interpolated in the item template, or
 *    include the mutable field in the key (which recreates the item —
 *    losing its DOM state — whenever the field changes):
 *
 *    ```ts
 *    keyed(groups, { key: (g) => g.date }, (group) => {
 *      // title stays live under an unchanged date key:
 *      const title = computed(() =>
 *        columns().find((c) => c.name === column.name)?.groups
 *          .find((x) => x.date === group.date)?.title ?? "",
 *      );
 *      return html`<p>${title}</p>`;
 *    });
 *    ```
 *
 * A worked two-level example lives in `examples/nested-keyed.ts`;
 * `test/keyed-nested.test.ts` pins each of the behaviors above.
 */
export function keyed<T>(
  source: Signal<T[]> | Computed<T[]> | readonly T[],
  options: KeyOptions<T>,
  render: (item: T) => TemplateResult,
): TemplateResult {
  const scope = effectScope();
  let fragment: DocumentFragment;
  /** Assigned inside scope.run; the hydration hook (TemplateResult.adoptKeyed). */
  let adoptKeyed: (nodes: readonly Node[]) => void = () => {};
  try {
    fragment = scope.run(() => {
      // Anchor: empty text node marking where items are inserted. It lives
      // in the fragment and travels with it wherever the result is mounted.
      const anchor = document.createTextNode("");
      const frag = document.createDocumentFragment();
      frag.appendChild(anchor);

      /** Live items by key, from the last reconcile. */
      const entries = new Map<string | number, Entry>();
      /** The list value of the last reconcile (hydration re-reconciles it). */
      let lastList: readonly T[] | null = null;
      /**
       * Hydration seed (set only inside adoptKeyed): server item nodes by
       * `String(key)`; reconcile adopts them instead of calling render().
       */
      let adoptSeed: Map<string, Node> | null = null;
      let adopted = false;
      // Disposing the result disposes templates that are still alive.
      scope.onDispose(() => {
        for (const { template } of entries.values()) template.dispose();
        entries.clear();
      });

      /**
       * Create one entry. Seeded (hydration) items adopt their server node:
       * render(item) runs in target-adopt mode so the template's bindings
       * are wired onto the existing node. Fresh items are rendered normally
       * (with adoption suspended, so a plain render never consumes the
       * hydration state) and stamped with the key marker.
       */
      const createEntry = (item: T, k: string | number): Entry => {
        const seed = adoptSeed?.get(String(k));
        if (seed !== undefined) {
          adoptSeed?.delete(String(k));
          const template = renderForAdoptionOn(seed as Element, () => render(item));
          return { nodes: [...template.fragment.childNodes], template };
        }
        const template = pauseAdoption(() => render(item));
        const kids = template.fragment.childNodes;
        const root0 = kids.length === 1 ? kids[0] : undefined;
        if (root0 !== undefined && root0.nodeType === ELEMENT) {
          (root0 as Element).setAttribute(KEY_ATTR, String(k));
        }
        return { nodes: [...template.fragment.childNodes], template };
      };

      /**
       * Hydration hook (TemplateResult.adoptKeyed): seed entries from the
       * server's marked item nodes and re-reconcile the last list value.
       * Keys present in both adopt the server nodes (same Node objects,
       * bindings wired onto them); keys only in the source are rendered;
       * server nodes whose key is gone from the source are discarded.
       */
      const adoptKeyedHook = (nodes: readonly Node[]): void => {
        if (adopted) return; // one-shot: a slot hands its nodes over once
        adopted = true;
        // The initial client render never reaches the live DOM: detach its
        // nodes and dispose its effects/listeners so nothing leaks.
        for (const { nodes: itemNodes, template } of entries.values()) {
          for (const node of itemNodes) {
            if (node.parentNode !== null) node.parentNode.removeChild(node);
          }
          template.dispose();
        }
        entries.clear();
        adoptSeed = new Map();
        for (const node of nodes) {
          if (node.nodeType !== ELEMENT) continue;
          const k = (node as Element).getAttribute(KEY_ATTR);
          if (k !== null) adoptSeed.set(k, node);
        }
        try {
          if (lastList !== null) reconcile(lastList);
        } catch (error) {
          adoptSeed = null;
          scope.dispose();
          throw error;
        }
        adoptSeed = null;
      };
      adoptKeyed = adoptKeyedHook;

      const reconcile = (list: readonly T[]): void => {
        // Validate keys first: duplicates within one list are a bug.
        const keys = new Set<string | number>();
        for (const item of list) {
          const k = options.key(item);
          if (keys.has(k)) {
            throw new Error(`ordito: duplicate key ${String(k)} in keyed list`);
          }
          keys.add(k);
        }
        lastList = list;

        // Resolve each item: reuse its entry, or create and adopt nodes.
        const next = new Map<string | number, Entry>();
        for (const item of list) {
          const k = options.key(item);
          let entry = entries.get(k);
          if (entry === undefined) {
            entry = createEntry(item, k);
            entries.set(k, entry);
          }
          next.set(k, entry);
        }

        // Move every surviving item's nodes into list order, before the
        // anchor. Re-inserting nodes already in place keeps the same Node
        // objects; nothing is re-rendered.
        const parent = anchor.parentNode;
        if (parent !== null) {
          for (const { nodes } of next.values()) {
            for (const node of nodes) parent.insertBefore(node, anchor);
          }
        }

        // Evict items that left the list: detach their nodes, dispose them.
        for (const [k, entry] of entries) {
          if (next.has(k)) continue;
          entries.delete(k);
          for (const node of entry.nodes) node.parentNode?.removeChild(node);
          entry.template.dispose();
        }
      };

      if (isReactiveSource(source)) {
        effect(() => {
          const value = source();
          try {
            if (Array.isArray(value)) reconcile(value);
          } catch (error) {
            // A failed reconcile (e.g. duplicate keys) must not leave a
            // half-disposed list watching a source that will never recover.
            scope.dispose();
            throw error;
          }
        });
      } else {
        reconcile(source);
      }
      return frag;
    });
  } catch (error) {
    scope.dispose();
    throw error;
  }
  return { fragment, dispose: () => scope.dispose(), adoptKeyed };
}
