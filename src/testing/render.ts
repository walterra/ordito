/**
 * ordito testing — render(): mount a view into a test container and get
 * typed handles back.
 *
 * ## Environment requirements
 *
 * The `html` template runtime parses skeletons through the global
 * `document` / `DOMParser`, so a DOM must be installed before rendering —
 * in ordito's own tests (and in consumer test setups that want zero
 * configuration) that means creating a jsdom window and assigning
 * `globalThis.document` / `globalThis.DOMParser` from it. `render` needs
 * nothing beyond that: pass `options.container` from the same window, or
 * let `render` create a detached `<div>` for you. jsdom itself is never
 * imported here — it stays a consumer-side devDependency.
 *
 * ## The handle convention (options-collector)
 *
 * ordito has no component instances: a "component" is a plain function
 * returning a {@link TemplateResult}, whose bindings live in a kernel scope
 * created by `html`. There is no props bag to reach into, so handles are
 * attached through an explicit collector. `render` creates a
 * {@link HandleCollector} (or accepts a pre-made one via
 * `options.handles`), hands it to the component before the view runs, and
 * after the component has returned, every collected entry is spread onto
 * the result:
 *
 * ```ts
 * interface Handles { count: Signal<number> }
 *
 * const Counter = (h: HandleCollector<Handles>) => {
 *   const count = signal(0);
 *   h.collect("count", count); // attach the signal to the test surface
 *   return html`<button onclick=${() => count.update((n) => n + 1)}>${count}</button>`;
 * };
 *
 * const { container, count } = render<Handles>(Counter);
 * await userEvent.click(container.querySelector("button")!);
 * await settle();
 * assert.equal(container.querySelector("button")!.textContent, "1");
 * assert.equal(count.peek(), 1);
 * ```
 *
 * Attaching is done with `collect(name, value)` (or plain property
 * assignment — both write the same bag). The spread is a snapshot taken
 * right after the component ran; re-collecting later is visible through
 * `result.handles` (the live collector) and `result.handles.collected()`.
 * Handle names must not collide with the result's reserved keys
 * (`container`, `dispose`, `unmount`, `handles`) — a collision throws.
 */

import { mount } from "../dom/mount.ts";
import type { TemplateResult } from "../dom/template.ts";

/**
 * The collector handed to a rendered component: the component attaches the
 * signals/resources/views-under-test to it (`collect("count", count)` or a
 * plain assignment to a declared key). `render` spreads everything
 * collected onto its result, so tests read typed handles straight off the
 * return value.
 */
export type HandleCollector<T extends object> = T & {
  /** Attach one handle. Call during the component body, before render returns. */
  collect<K extends Extract<keyof T, string>>(name: K, value: T[K]): void;
  /** The names collected so far, in collection order. */
  collected(): Array<Extract<keyof T, string>>;
};

/**
 * Create an empty {@link HandleCollector} of shape `T`. `render` makes one
 * for you; use this when you want to pre-create the collector (e.g. to
 * inspect it after the render without the result spread) or build reusable
 * handle-typed component factories.
 */
export function defineHandles<T extends object>(): HandleCollector<T> {
  const bag: Record<string, unknown> = {};
  const collect = (name: string, value: unknown): void => {
    bag[name] = value;
  };
  const collected = (): string[] => Object.keys(bag);
  // The helper methods live on the bag but are hidden from enumeration, so
  // spreading the bag onto the render result copies ONLY the collected
  // handles — never the helpers.
  Object.defineProperty(bag, "collect", { value: collect, enumerable: false });
  Object.defineProperty(bag, "collected", { value: collected, enumerable: false });
  return bag as HandleCollector<T>;
}

/** Result keys a collected handle must not shadow. */
const RESERVED = ["container", "dispose", "unmount", "handles"] as const;

/** Options for {@link render}. */
export interface RenderOptions<T extends object = Record<never, never>> {
  /**
   * Element to mount into. Defaults to a detached `<div>` created from the
   * global `document` (so a jsdom window must be installed first). Pass a
   * container from your own test window when you keep one around.
   */
  readonly container?: Element;
  /**
   * Pre-made handle collector. When omitted, `render` creates one of shape
   * `T` and passes it to the component.
   */
  readonly handles?: HandleCollector<T>;
}

/**
 * What `render` returns: the mount point, teardown, the live collector, and
 * — spread onto the object — every handle the component collected.
 */
export type RenderResult<T extends object = Record<never, never>> = {
  /** The container the view was mounted into. */
  readonly container: Element;
  /**
   * Tear everything down: remove the mounted nodes from the container and
   * dispose every effect, listener and nested template the view created.
   * Idempotent.
   */
  dispose(): void;
  /**
   * Remove the mounted nodes from the container WITHOUT disposing the
   * view's effects (the nodes stay live if re-attached). Use {@link
   * RenderResult.dispose} for full teardown.
   */
  unmount(): void;
  /** The live collector the component attached handles to. */
  readonly handles: HandleCollector<T>;
} & T;

/** Create the default container, with a helpful error when there is no DOM. */
function createContainer(): Element {
  if (typeof document === "undefined") {
    throw new Error(
      "ordito testing: render() needs a DOM. Install one before rendering — e.g. create a jsdom window and assign globalThis.document / globalThis.DOMParser from it — then pass options.container from the same window, or let render create it.",
    );
  }
  return document.createElement("div");
}

/**
 * Mount `component`'s view and return `{ container, dispose, unmount,
 * handles, ...collectedHandles }`.
 *
 * The component runs exactly once; its returned {@link TemplateResult} is
 * adopted into the container with {@link mount} semantics (fine-grained
 * bindings keep updating; `dispose` is the only teardown path). Handles the
 * component collected through its {@link HandleCollector} are spread onto
 * the result so tests can assert on the view's internals directly:
 * `const { container, form } = render<Handles>(Signup)`.
 */
export function render<T extends object = Record<never, never>>(
  component: (handles: HandleCollector<T>) => TemplateResult,
  options: RenderOptions<T> = {},
): RenderResult<T> {
  const handles = options.handles ?? defineHandles<T>();
  const container = options.container ?? createContainer();
  const template = component(handles);

  // Reserved-key guard: a collected handle named like a result key would
  // silently shadow teardown; refuse instead.
  const collisions = Object.keys(handles).filter((name) =>
    (RESERVED as readonly string[]).includes(name),
  );
  if (collisions.length > 0) {
    template.dispose();
    throw new Error(
      `ordito testing: handle name(s) {${collisions.join(", ")}} collide with render() result keys (container, dispose, unmount, handles); rename them`,
    );
  }

  const added: readonly Node[] = [...template.fragment.childNodes];
  const disposeTemplate = mount(template, container);

  const unmount = (): void => {
    for (const node of added) {
      if (node.parentNode === container) container.removeChild(node);
    }
  };

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unmount();
    disposeTemplate();
  };

  // Spread first, reserved keys last: teardown always wins over a stray
  // handle (the guard above already rejects those).
  const result: RenderResult<T> = Object.assign(
    {},
    { ...(handles as unknown as Record<string, unknown>) },
    { container, dispose, unmount, handles },
  ) as RenderResult<T>;
  return result;
}