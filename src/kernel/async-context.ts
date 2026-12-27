/**
 * ordito kernel — the async-context carrier (OTEL correlation primitive).
 *
 * A context zone in miniature: a module-level stack of context objects,
 * `runWithContext` to make one active, `getAsyncContext` to read it. The
 * carrier is deliberately dependency-free (no AsyncLocalStorage, no zone.js,
 * no OpenTelemetry import): it holds any object you like — typically an
 * OpenTelemetry `Context` or a plain `{ traceId }` correlation carrier.
 *
 * The kernel uses it in two places:
 * - `effect()` captures the context active at CREATION time and restores it
 *   around every later (scheduled) body run, so an effect created inside an
 *   interaction keeps that interaction's correlation even though the body
 *   runs on a later microtask flush;
 * - `html()` event listeners (`onclick` etc.) dispatch wrapped in the
 *   context captured when the binding was created, so "click → effect batch
 *   → fetch" produces one correlated trace.
 *
 * With no context active the carrier is empty and every kernel use
 * early-outs: capture yields `undefined` and no wrapping happens, so an app
 * that never opens a context pays nothing.
 *
 * @example OpenTelemetry browser pattern (context-zone-free)
 *
 * Without `@opentelemetry/context-zone`, hand the active context to ordito
 * yourself. One carrier per interaction; every fetch span started while it
 * is active (or inside an effect it created) inherits it:
 *
 * ```ts
 * import { runWithContext, effect } from "@orditojs/core";
 * import { propagation, context, trace } from "@opentelemetry/api";
 *
 * function onInteraction(event: Event): void {
 *   // Start an interaction span and extract it into an OTEL Context.
 *   const ctx = propagation.extract(context.active(), event);
 *   runWithContext(ctx, () => {
 *     dispatch(event); // ordito listeners + triggered effect runs see `ctx`
 *   });
 * }
 * ```
 *
 * Inside the wrapped body, anything ordito runs later — effect re-runs
 * triggered by the handler, wrapped listener dispatches — restores the same
 * context, so:
 *
 * ```ts
 * const counter = signal(0);
 * effect(() => {
 *   const n = counter();          // re-run keeps the creation-time context
 *   fetch(`/count?n=${n}`);       // OTEL fetch span correlates with it
 * });
 * ```
 *
 * The carrier value is opaque to ordito: tests can pass a fake object
 * (`{ traceId: "click-1" }`) and assert identity via `getAsyncContext()`.
 */

/** The stack of active contexts. Empty (the common case) is the fast path. */
const stack: unknown[] = [];

/**
 * Run `fn` with `ctx` as the active async context. Contexts nest: `fn` runs
 * with `ctx` active, and the previous context (or none) is restored when
 * `fn` returns or throws. Any object works as a context — an OpenTelemetry
 * `Context`, a `{ traceId }` record, a test fake.
 */
export function runWithContext<T>(ctx: unknown, fn: () => T): T {
  stack.push(ctx);
  try {
    return fn();
  } finally {
    stack.pop();
  }
}

/**
 * The innermost active context, or `null` when none is active. Kernel and
 * host code read this to capture a context (effects capture at creation;
 * spans read it at start).
 */
export function getAsyncContext(): unknown {
  return stack.length === 0 ? null : stack[stack.length - 1];
}