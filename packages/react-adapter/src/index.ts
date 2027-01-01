/**
 * @orditojs/react-adapter — first-party React interop for ordito.
 *
 * Zero runtime dependencies: @orditojs/core and react are peer
 * dependencies. ONE shared kernel instance: the peer-dep (not dev-dep)
 * arrangement exists so your app and this package resolve to the SAME
 * @orditojs/core — a duplicate kernel instance fails silently (subscriptions
 * never retrigger). Verify with `pnpm why @orditojs/core` (README).
 */

export { OrditoView, type OrditoViewProps } from "./ordito-view.ts";
export { subscribeViaEffect } from "./subscribe.ts";
export { useOrditoSignal } from "./use-ordito-signal.ts";
export { useOrditoResource, type UseOrditoResourceResult } from "./use-ordito-resource.ts";
export {
  useOrditoMutation,
  type UseOrditoMutationResult,
  type MutationStatus,
} from "./use-ordito-mutation.ts";