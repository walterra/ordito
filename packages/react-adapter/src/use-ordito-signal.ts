/**
 * useOrditoSignal — read an ordito Signal in a React component.
 *
 * useSyncExternalStore over the kernel's Versioned surface
 * (subscribe + peek). peek() is untracked: renders NEVER record a
 * dependency, so a render can never trigger a computation or revalidation.
 * The kernel commits a fresh value per write, so the snapshot identity is
 * stable between changes (the README's snapshot-identity pattern) — as long
 * as the signal's values are themselves immutable between writes.
 */

import { useSyncExternalStore } from "react";
import type { Signal } from "@orditojs/core";

/**
 * Subscribe to `sig` and re-render the component whenever it changes.
 * Returns the current value. Unmount unsubscribes.
 */
export function useOrditoSignal<T>(sig: Signal<T>): T {
  return useSyncExternalStore(sig.subscribe, sig.peek, sig.peek);
}