/**
 * useOrditoMutation — run an ordito Mutation from a React component, with
 * react-query-shaped ergonomics for migration.
 *
 * isPending is a real tracked read: the kernel exposes `pending` as
 * Versioned (subscribe + peek), so the flag re-renders exactly with the
 * pending transitions and unmount unsubscribes.
 *
 * The rest of the surface (settled-result exposure, error, reset()) is a
 * HOOK-LEVEL COMPAT LAYER: core's Mutation exposes only run/pending/key —
 * no settled-result channel — so the last outcome is tracked in local hook
 * state. When core ever exposes settled results (#113/#122 family), this
 * layer can simplify to a pass-through; nothing in the kernel changes.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Mutation } from "@orditojs/core";

/** Lifecycle of the last settled run, react-query-shaped. */
export type MutationStatus = "idle" | "pending" | "success" | "error";

/** What useOrditoMutation() returns. */
export interface UseOrditoMutationResult<I, O> {
  /** True while at least one run is in flight (concurrent runs allowed). */
  isPending: boolean;
  /** Error from the last failed run; undefined after success or reset(). */
  error: unknown;
  /** Output of the last successful run; undefined until one succeeds. */
  data: O | undefined;
  /** "idle" | "pending" | "success" | "error" (last settled outcome). */
  status: MutationStatus;
  /**
   * Run the mutation with `input`. Resolves with the output on success;
   * REJECTS with the run's error on failure (mutateAsync shape — record the
   * failure and rethrow, so both the promise and the `error`/`status` state
   * see it).
   */
  invoke(input: I): Promise<O>;
  /**
   * COMPAT EXTRA: clear the last settled outcome — error, data and status
   * back to the initial "idle" state. react-query's mutation `reset()`.
   */
  reset(): void;
}

/** Last settled outcome, in hook state (core has no settled-result channel). */
type Settled<O> =
  | { kind: "success"; data: O }
  | { kind: "error"; error: unknown };

/**
 * Wrap a mutation for React: tracked `isPending`, plus the last settled
 * result (data/status), `error`, `invoke()` and `reset()`. Unmount
 * unsubscribes; settled state updates after unmount are no-ops.
 */
export function useOrditoMutation<I, O>(mutation: Mutation<I, O>): UseOrditoMutationResult<I, O> {
  // Real kernel read: pending is Versioned — subscribe + untracked peek.
  // Renders never write and never revalidate.
  const isPending = useSyncExternalStore(mutation.pending.subscribe, mutation.pending.peek, mutation.pending.peek);

  // COMPAT LAYER (hook-local): core's Mutation exposes only run/pending/key,
  // so track the last settled outcome here. Replaceable by a core
  // settled-result channel when one lands (#113/#122 family).
  const [settled, setSettled] = useState<Settled<O> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const mutationRef = useRef(mutation);
  mutationRef.current = mutation;

  const invoke = useCallback(async (input: I): Promise<O> => {
    try {
      const output = await mutationRef.current.run(input);
      if (mounted.current) setSettled({ kind: "success", data: output });
      return output;
    } catch (error) {
      if (mounted.current) setSettled({ kind: "error", error });
      throw error;
    }
  }, []);

  const reset = useCallback((): void => {
    setSettled(undefined);
  }, []);

  const status: MutationStatus = isPending
    ? "pending"
    : settled === undefined
      ? "idle"
      : settled.kind === "success"
        ? "success"
        : "error";

  return {
    isPending,
    error: settled?.kind === "error" ? settled.error : undefined,
    data: settled?.kind === "success" ? settled.data : undefined,
    status,
    invoke,
    reset,
  };
}