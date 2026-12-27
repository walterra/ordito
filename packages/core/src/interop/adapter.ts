/**
 * ordito interop — the component adapter: foreign render functions as
 * ordito templates.
 *
 * {@link adapt} wraps an external component's lifecycle — a React component
 * reduced to its essentials — into an ordito component usable inside `html`
 * templates: the external code renders into a host element the adapter owns,
 * prop changes flow through a documented update strategy, and disposal
 * cascades through the kernel scope system. The module imports no
 * third-party code; react never appears in ordito's source.
 *
 * ## External lifecycle contract
 *
 * An external component is one of:
 *
 * - `mount(el, props) => dispose` — a function that renders into `el` and
 *   returns its teardown (`createRoot(el).render(...)`, a third-party
 *   widget's `new Widget(el, props)`, ...).
 * - `{ mount, update? }` — an object adding an in-place update path, called
 *   as `update(el, nextProps, changedKeys)` when a shallow props diff finds
 *   changes.
 *
 * ## Update strategy (documented choice)
 *
 * - **Default: update-in-place.** Props are shallow-compared (`Object.is` per
 *   key, union of old and new keys). When nothing changed, nothing happens.
 *   When something changed, the component's `update` path is invoked with
 *   the changed keys; a mount-only external falls back to remount (teardown
 *   then mount with the new props) so its state stays consistent.
 * - **`remount: true`.** Every change tears the external component down and
 *   mounts it fresh — the strategy for externals whose props are immutable
 *   after construction, or when a clean slate beats patching.
 *
 * ## Scope wiring
 *
 * The adapted component returns a {@link TemplateResult}-compatible object:
 * it nests inside `html` templates and keyed lists like any other result, so
 * parent-template disposal disposes it. When invoked while an
 * `effectScope()` is current, the component additionally registers with that
 * owning scope — disposing the owner (a route, a test) tears the external
 * component down even if the template result was not explicitly disposed.
 * Effects the prop watcher creates live in the component's own scope.
 *
 * ## Pattern: React inside ordito (adapter)
 *
 * ```tsx
 * // The ordito app imports react itself; ordito stays react-free.
 * import { createRoot } from "react-dom/client";
 * import { adapt } from "@orditojs/core/src/interop/adapter.ts";
 *
 * const reactChart = adapt<ChartProps>((el, props) => {
 *   const root = createRoot(el);
 *   root.render(<Chart data={props.data} />);
 *   return () => root.unmount(); // runs on scope/template disposal
 * });
 *
 * const data = signal<User[]>([]);
 * const view = html`<section>${reactChart(data)}</section>`;
 * ```
 *
 * For a React component with an `update` path (or a cheaper remount
 * boundary), pass `{ mount, update }` and keep the default update-in-place
 * strategy; add `remount: true` when the external treats props as immutable.
 *
 * ## Mapping the codemod's debt markers onto these bridges
 *
 * The React → ordito codemod (`tools/codemod/transform.ts`) leaves
 * `// ordito-debt:` markers where a pattern has no mechanical ordito
 * equivalent. Each maps onto an interop seam for the migration window:
 *
 * - **Class components / render props / unrecognized hooks** (left
 *   untouched) → wrap the component in the adapter: its `componentDidMount`
 *   /`componentWillUnmount` pair is exactly the `mount`/dispose contract, and
 *   `componentDidUpdate` maps onto the `update` path.
 * - **`useRef` into third-party components** (manual work) → the island
 *   direction: let the third-party widget mount an ordito island into a
 *   marker element instead of reaching into ordito internals.
 * - **`useContext` debt** ("context bridging is manual") → carry the context
 *   as a signal and pass it through adapter props; the adapter's props diff
 *   is the bridge, no context implementation needed.
 * - **`useEffect` deps debt** → inside an adapted external, deps disappear:
 *   the adapter drives changes through the props diff (or a remount), so the
 *   wrapped effect never needs a deps array of its own.
 *
 * Once a component is migrated, its adapter/island seam is deleted — these
 * bridges are migration crutches, not target architecture.
 */
import { effect } from "../kernel/effect.ts";
import { effectScope, getCurrentScope } from "../kernel/scope.ts";
import type { TemplateResult } from "../dom/template.ts";

/**
 * A foreign component's lifecycle, reduced to its essentials: `mount`
 * renders into `el` and returns its teardown; `update` (optional) applies a
 * props change in place.
 */
export interface ExternalComponent<P> {
  /** Render into `el` with `props`; return the teardown (idempotent-safe). */
  mount(el: Element, props: P): (() => void) | void;
  /**
   * Apply a props change to the already-mounted `el`. Called only when the
   * shallow props diff found at least one changed key; `changed` lists them.
   */
  update?(el: Element, props: P, changed: readonly string[]): void;
}

/** A mount-only external component: `(el, props) => dispose`. */
export type ExternalRenderer<P> =
  | ((el: Element, props: P) => (() => void) | void)
  | ExternalComponent<P>;

/** Options for {@link adapt}. */
export interface AdapterOptions {
  /**
   * Remount on every props change instead of updating in place. Defaults to
   * false (update-in-place; mount-only externals fall back to remount).
   */
  readonly remount?: boolean;
  /** Tag of the host element the external renders into. Defaults to `"div"`. */
  readonly hostTag?: string;
}

/** A reactive props holder: a Signal/Computed, shaped like html's bindings. */
interface PropsSource<P> {
  (): P;
  peek(): P;
}

/**
 * The adapted component: call it with props (a plain object rendered once,
 * or a signal/computed watched for changes) to get a template result.
 */
export interface AdaptedComponent<P> {
  (props: P | PropsSource<P>): TemplateResult;
}

function isPropsSource<P>(value: unknown): value is PropsSource<P> {
  return (
    typeof value === "function" &&
    typeof (value as { peek?: unknown }).peek === "function"
  );
}

/** Shallow diff: keys of either side whose values are not `Object.is`-equal. */
function changedKeys(a: object, b: object): string[] {
  const changed: string[] = [];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    const left = (a as Record<string, unknown>)[key];
    const right = (b as Record<string, unknown>)[key];
    if (!Object.is(left, right)) changed.push(key);
  }
  return changed;
}

/**
 * Adapt an external render function into an ordito component. The returned
 * component renders a host element owned by the adapter; see the module docs
 * for the lifecycle contract, the update strategies, and the scope wiring.
 */
export function adapt<P extends object>(
  external: ExternalRenderer<P>,
  options: AdapterOptions = {},
): AdaptedComponent<P> {
  const mountFn =
    typeof external === "function" ? external : (el: Element, props: P) => external.mount(el, props);
  const updateFn = typeof external === "function" ? undefined : external.update;

  return (props) => {
    const scope = effectScope();
    // Owning-scope wiring: when a scope is current (a route, a test, or the
    // caller of scope.run(() => view())), disposing it disposes this too.
    getCurrentScope()?.onDispose(() => {
      scope.dispose();
    });
    return scope.run((): TemplateResult => {
      const host = document.createElement(options.hostTag ?? "div");
      const fragment = document.createDocumentFragment();
      fragment.appendChild(host);
      let current = isPropsSource<P>(props) ? props.peek() : props;
      let teardown: (() => void) | null = null;

      const runMount = (next: P): void => {
        // The host's children belong to the adapter: clear them so a
        // remount never leaves the previous render behind.
        host.replaceChildren();
        const returned = mountFn(host, next);
        teardown = typeof returned === "function" ? returned : null;
      };
      const runTeardown = (): void => {
        teardown?.();
        teardown = null;
      };
      runMount(current);

      if (isPropsSource<P>(props)) {
        let first = true;
        effect(() => {
          const next = props();
          if (first) {
            // The effect's first run just observes the value mount already used.
            first = false;
            return;
          }
          const previous = current;
          current = next;
          if (options.remount === true) {
            runTeardown();
            runMount(next);
            return;
          }
          const changed = changedKeys(previous, next);
          if (changed.length === 0) return;
          if (updateFn !== undefined) updateFn(host, next, changed);
          else {
            // No update path: remount is the documented fallback so the
            // external never renders against stale props.
            runTeardown();
            runMount(next);
          }
        });
      }

      scope.onDispose(() => {
        runTeardown();
      });
      return { fragment, dispose: () => scope.dispose() };
    });
  };
}