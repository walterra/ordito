/**
 * filament dom — keyed list rendering with true reconciliation.
 *
 * {@link keyed} renders a list whose items have stable identities. On every
 * change, the list is diffed by key: surviving items keep the exact same DOM
 * nodes (only moved), new items are created via the render callback, and
 * evicted items' templates are disposed. Item identity, DOM state (focus,
 * input values) and live bindings survive reorder/insert/delete.
 *
 * The result's fragment ends with an empty anchor text node that marks the
 * insertion point; items are always positioned before it.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope } from "../kernel/scope.ts";
import type { Computed, Signal } from "../kernel/signal.ts";
import type { TemplateResult } from "./template.ts";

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
 * disposed. Duplicate keys in one list throw `Error("filament: duplicate
 * key ...")`. Returns a TemplateResult usable anywhere `html` accepts one
 * (text slot); disposing it stops the source effect and disposes every
 * surviving item template.
 */
export function keyed<T>(
  source: Signal<T[]> | Computed<T[]> | readonly T[],
  options: KeyOptions<T>,
  render: (item: T) => TemplateResult,
): TemplateResult {
  const scope = effectScope();
  let fragment: DocumentFragment;
  try {
    fragment = scope.run(() => {
      // Anchor: empty text node marking where items are inserted. It lives
      // in the fragment and travels with it wherever the result is mounted.
      const anchor = document.createTextNode("");
      const frag = document.createDocumentFragment();
      frag.appendChild(anchor);

      /** Live items by key, from the last reconcile. */
      const entries = new Map<string | number, Entry>();
      // Disposing the result disposes templates that are still alive.
      scope.onDispose(() => {
        for (const { template } of entries.values()) template.dispose();
        entries.clear();
      });

      const reconcile = (list: readonly T[]): void => {
        // Validate keys first: duplicates within one list are a bug.
        const keys = new Set<string | number>();
        for (const item of list) {
          const k = options.key(item);
          if (keys.has(k)) {
            throw new Error(`filament: duplicate key ${String(k)} in keyed list`);
          }
          keys.add(k);
        }

        // Resolve each item: reuse its entry, or create and adopt nodes.
        const next = new Map<string | number, Entry>();
        for (const item of list) {
          const k = options.key(item);
          let entry = entries.get(k);
          if (entry === undefined) {
            const template = render(item);
            entry = { nodes: [...template.fragment.childNodes], template };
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
  return { fragment, dispose: () => scope.dispose() };
}