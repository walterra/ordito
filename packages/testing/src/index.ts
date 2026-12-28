/**
 * `@orditojs/testing` — `@testing-library/dom` queries bound to ordito's
 * deterministic testing primitives.
 *
 * This package is a COMPOSITION, not a fork: it takes `@testing-library/dom`
 * as the ergonomic query layer (role/text/label queries with the helpful
 * failure messages) and runs it over `@orditojs/core/testing`'s deterministic
 * `render()` and `settle()` — no wall-clock sleeps, no polling races. The
 * one async primitive, the `findBy*` family, polls through core's
 * `waitFor()` (which polls only AFTER a `settle()`, with a bounded
 * watchdog timeout — default 1000ms, same semantics as core's).
 *
 * ## Usage
 *
 * ```ts
 * import { JSDOM } from "jsdom"; // the DOM is yours to install, as with core/testing
 * const dom = new JSDOM("<!doctype html><html><body></body></html>");
 * globalThis.document = dom.window.document;
 * globalThis.DOMParser = dom.window.DOMParser;
 *
 * import { html, signal, type TemplateResult } from "@orditojs/core";
 * import { renderWith, settle, userEvent, waitFor, defineHandles } from "@orditojs/testing";
 *
 * const Counter = (): TemplateResult => {
 *   const count = signal(0);
 *   return html`
 *     <p>Count: ${count}</p>
 *     <button onclick=${() => count.update((n) => n + 1)}>Add</button>
 *   `;
 * };
 *
 * const view = renderWith(Counter);
 * view.getByRole("button", { name: "Add" }); // RTL ergonomics, container-bound
 * userEvent.click(view.getByRole("button"));
 * await settle(); // deterministic flush — the interaction has landed
 * view.getByText("Count: 1");
 * // ...later, when a DOM update arrives from async state:
 * await view.findByText("Count: 2"); // polls via settle(), bounded watchdog
 * view.dispose(); // full teardown: nodes removed, effects disposed
 * ```
 *
 * ## The settle discipline
 *
 * Every interaction this kit performs is deterministic: dispatch events
 * with `userEvent` (synchronous — listeners and signal writes land before
 * it returns), then `await settle()` before querying. The only polling is
 * `findBy*`, which is core's `waitFor` — it never sleeps; it awaits the
 * reactive graph's quiescence between polls, and its timeout is a watchdog
 * to fail a stuck test, not a pace. RTL's own `waitFor`/`asyncWrapper`
 * (timer-based) is deliberately NOT used.
 *
 * ## RTL vs core's userEvent
 *
 * Use core's re-exported `userEvent` for everything deterministic —
 * synchronous handlers, two-way bindings, submit flows (real per-character
 * key events, real bubbling MouseEvents). Reach for `@testing-library/dom`'s
 * own (timer-based) `userEvent` only when the component under test needs
 * real wall-clock timers to advance (debounce/animation code paths), and
 * remember to `await settle()` afterwards either way.
 */

import { queries } from "@testing-library/dom";
import type { BoundFunction, BoundFunctions } from "@testing-library/dom";
import type { TemplateResult } from "@orditojs/core";
import { render, settle, waitFor } from "@orditojs/core/testing";

/**
 * The full RTL query surface, bound to one container: `getBy*`,
 * `getAllBy*`, `queryBy*`, `queryAllBy*`, `findBy*`, `findAllBy*` for every
 * query family RTL exposes (role, text, label, placeholder, display value,
 * alt text, title, test id).
 *
 * The `get*`/`query*`/`all*` members are `@testing-library/dom`'s functions
 * with the container pre-bound. The `find*` members are NOT RTL's
 * timer-polling versions: they poll the matching `query*` through core's
 * `waitFor()` — each poll happens after a deterministic `settle()`, with a
 * bounded watchdog timeout (default 1000ms, same semantics as core's
 * `waitFor`; override with the trailing `waitForOptions` argument, e.g.
 * `findByText("hi", undefined, { timeout: 3000 })`).
 */
export type BoundQueries = BoundFunctions<typeof queries>;

/** What {@link renderWith} returns: RTL queries bound to the view's container. */
export interface TestView extends BoundQueries {
  /**
   * RTL's `within` semantics, scoped to this view: the same bound query set
   * for a subtree. Pass a CSS selector or an element inside the container;
   * omit it to re-scope to the whole container.
   */
  within(scope?: string | HTMLElement): BoundQueries;
  /** The element the view was mounted into. */
  readonly container: HTMLElement;
  /**
   * Log the current container markup (handy when a query fails and you want
   * the DOM as it stands).
   */
  debug(): void;
  /**
   * Full teardown — core `render()`'s `dispose()`: removes the mounted nodes
   * and disposes every effect, listener and nested template the view
   * created. Idempotent. After this, interactions no longer fire.
   */
  dispose(): void;
}

/** Options for {@link renderWith}. */
export interface RenderWithOptions {
  /**
   * Element to mount into (from your test window). Defaults to a detached
   * `<div>` created from `globalThis.document`, so a jsdom (or browser)
   * window must be installed before rendering — same requirement as core's
   * `render()`.
   */
  readonly container?: HTMLElement;
}

/** Duck-type check: is this the result of the user's render fn an Element? */
function isElement(value: unknown): value is HTMLElement {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { nodeType?: unknown }).nodeType === 1
  );
}

/** One RTL query function, untyped for the generic binder. */
type RtlQueryFn = (container: HTMLElement, ...args: unknown[]) => unknown;

/**
 * Bind every RTL query in the `queries` namespace to `container`.
 *
 * `get*`/`query*`/`getAll*`/`queryAll*` pass straight through (throwing
 * helpful RTL messages on a miss for `get*`, `null` for `query*`).
 * `findAll*` and `find*` become settle-polling wrappers around the matching
 * `query*`: predicate = "did the match appear", polled by core's `waitFor`
 * (settle-then-poll, bounded watchdog), so no test ever sleeps on a timer.
 */
function bindQueries(container: HTMLElement): Record<string, unknown> {
  const bound: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(
    queries as unknown as Record<string, RtlQueryFn>,
  )) {
    if (name.startsWith("findAll")) {
      // The non-throwing plural variant: queryAllBy*.
      const query = queries[
        ("query" + name.slice("find".length)) as keyof typeof queries
      ] as unknown as RtlQueryFn;
      bound[name] = async (
        matcher: unknown,
        options?: unknown,
        waitOptions?: { readonly timeout?: number },
      ): Promise<unknown> =>
        waitFor(
          () => {
            const all = query(container, matcher, options) as unknown[];
            return all.length > 0 ? all : undefined;
          },
          waitOptions?.timeout !== undefined ? { timeout: waitOptions.timeout } : {},
        );
    } else if (name.startsWith("find")) {
      // The non-throwing singular variant: queryBy*.
      const query = queries[
        ("query" + name.slice("find".length)) as keyof typeof queries
      ] as unknown as RtlQueryFn;
      bound[name] = async (
        matcher: unknown,
        options?: unknown,
        waitOptions?: { readonly timeout?: number },
      ): Promise<unknown> =>
        waitFor(
          () => {
            const found = query(container, matcher, options);
            return found === null ? undefined : found;
          },
          waitOptions?.timeout !== undefined ? { timeout: waitOptions.timeout } : {},
        );
    } else {
      bound[name] = (...args: unknown[]): unknown => fn(container, ...args);
    }
  }
  return bound;
}

/** The queries a {@link TestView} exposes, cast to the typed surface. */
type TypedBoundQueries = { -readonly [K in keyof BoundQueries]: BoundQueries[K] };

/**
 * Mount `renderFn`'s view and return the container bound to RTL queries.
 *
 * The view renders through `@orditojs/core/testing`'s `render()`: the
 * component runs once, its {@link TemplateResult} is adopted into the
 * container with fine-grained bindings kept live, and `dispose()` is the
 * only teardown path. Rendering a plain `HTMLElement` is also accepted — it
 * is appended to the container as-is (fine for static markup; reactive
 * views should return an `html` template).
 *
 * ```ts
 * const view = renderWith(() => html`<button>Cancel</button>`);
 * view.getByRole("button", { name: "Cancel" });
 * ```
 */
export function renderWith(
  renderFn: () => TemplateResult | HTMLElement,
  options: RenderWithOptions = {},
): TestView {
  const produced = renderFn();
  let container: HTMLElement;
  let disposeCore: () => void;

  if (isElement(produced)) {
    container = options.container ?? document.createElement("div");
    container.append(produced);
    disposeCore = () => {
      produced.remove();
    };
  } else {
    const result = render(
      () => produced,
      options.container !== undefined ? { container: options.container } : {},
    );
    container = result.container as HTMLElement;
    disposeCore = result.dispose;
  }

  const within = (scope?: string | HTMLElement): BoundQueries => {
    const el =
      scope === undefined
        ? container
        : typeof scope === "string"
          ? container.querySelector<HTMLElement>(scope)
          : scope;
    if (el === null || el === undefined) {
      throw new Error(
        `@orditojs/testing: within() found no element matching ${typeof scope === "string" ? JSON.stringify(scope) : "the given element"} inside the container`,
      );
    }
    return bindQueries(el) as unknown as TypedBoundQueries;
  };

  const view = {
    ...bindQueries(container),
    within,
    container,
    debug(): void {
      // eslint-disable-next-line no-console -- this is a test helper
      console.log(container.outerHTML);
    },
    dispose: disposeCore,
  };
  return view as unknown as TestView;
}

// Convenience re-exports, so the common path needs only one import: the
// deterministic settle/waitFor, real-event userEvent, and the handle
// collector — all function-identical to @orditojs/core/testing's.
export {
  settle,
  waitFor,
  userEvent,
  defineHandles,
  type WaitForOptions,
  type UserEvent,
  type HandleCollector,
} from "@orditojs/core/testing";

/** Re-exported for consumers who want RTL's types on their own helpers. */
export type { BoundFunction };