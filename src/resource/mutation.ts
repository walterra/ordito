/**
 * filament mutation — an imperative async action wired into the reactive
 * graph: a tracked `pending` read, and SWR revalidation of resources on
 * success.
 */

import { signal } from "../kernel/signal.ts";
import type { Resource } from "./resource.ts";

let nextId = 0;

/** Options for mutation(). */
export interface MutationOptions<I> {
  /** Resources to revalidate (SWR) after a successful run. */
  invalidates?: Array<Resource<unknown>>;
  /** Called with true when the mutation starts, false when the last concurrent run ends. */
  onPending?: (pending: boolean) => void;
  /** Stable identity (auto-generated when omitted). */
  key?: string;
}

/** A mutation with a tracked pending read. */
export interface Mutation<I, O> {
  /**
   * Await `fn(input)`; on success fire `invalidates` and resolve with the
   * output. On failure the error rethrows and nothing is invalidated.
   * Concurrent runs are allowed.
   */
  run(input: I): Promise<O>;
  /** Tracked read of the pending flag. */
  readonly pending: { (): boolean; peek(): boolean };
  /** Stable identity of this mutation. */
  readonly key: string;
}

/**
 * Create a mutation around `fn`.
 */
export function mutation<I, O = void>(
  fn: (input: I) => Promise<O> | O,
  opts?: MutationOptions<I>,
): Mutation<I, O> {
  const options = opts ?? {};
  const key = options.key ?? `mutation:${++nextId}`;
  const pending = signal(false);
  let active = 0;

  async function run(input: I): Promise<O> {
    if (active === 0) {
      pending.set(true);
      options.onPending?.(true);
    }
    active += 1;
    try {
      const output = await fn(input);
      // SWR revalidation; refresh() resolves (never rejects) with the settled state.
      for (const res of options.invalidates ?? []) void res.refresh();
      return output;
    } finally {
      active -= 1;
      if (active === 0) {
        pending.set(false);
        options.onPending?.(false);
      }
    }
  }

  return { run, pending, key };
}