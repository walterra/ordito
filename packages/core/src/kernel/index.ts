/**
 * @orditojs/core/kernel — the reactive kernel entry point (#89).
 *
 * The smallest public surface of the package: versioned signals,
 * pull-based computed, batched effects, scopes, and the async-context
 * carrier. This is the entry a non-bundler consumer reaches for when the
 * framework's dom layer would be dead weight (workers, CLI scripts,
 * server-side state).
 *
 * The export list mirrors the kernel section of the top-level barrel
 * (`src/index.ts`) exactly — the deep-exports guard test pins it. The
 * modules behind this barrel are the same ones the top-level barrel
 * emits; nothing is re-implemented or wrapped.
 */

export {
  signal,
  computed,
  untrack,
  withCollector,
  type Signal,
  type Computed,
  type Versioned,
  type Collector,
} from "./signal.ts";
export { effect, type Effect } from "./effect.ts";
export { batch, schedule } from "./scheduler.ts";
export { effectScope, getCurrentScope, type Scope } from "./scope.ts";
export { runWithContext, getAsyncContext } from "./async-context.ts";