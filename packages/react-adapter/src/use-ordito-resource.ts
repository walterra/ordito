/**
 * useOrditoResource — read a keyed ordito Resource in a React component.
 *
 * Wired straight onto the Versioned surface (Resource extends Versioned):
 * useSyncExternalStore(resource.subscribe, resource.peek). The hook itself
 * NEVER fetches: peek() is untracked, so rendering cannot revalidate — the
 * snapshot-identity pattern (README). Fetching is triggered explicitly via
 * the returned refresh(), or by any tracked read elsewhere in the graph
 * (an effect, a computed) — see the README's swr-window guidance for when
 * those reads revalidate.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Resource, ResourceState, ResourceStatus } from "@orditojs/core";

/** What useOrditoResource() returns. */
export interface UseOrditoResourceResult<T> {
  /** Last settled data; kept across errors (stale-while-revalidate). */
  data: T | undefined;
  /** Lifecycle of the cached data: "pending" | "fresh" | "stale" | "errored". */
  status: ResourceStatus;
  /** Last error; undefined when not errored. */
  error: unknown;
  /**
   * INTERNAL WORKAROUND — react-query-style convenience until ordito core
   * grows a first-class fetching flag (issue #122). Approximate by design:
   * true while the resource has never settled ("pending") or while a
   * refresh() this hook started is in flight. Background revalidations
   * started by tracked reads OUTSIDE this hook are invisible here. When
   * #122 lands, drop this and expose core's flag; do not build logic on
   * the approximation.
   */
  isFetching: boolean;
  /**
   * Force revalidation (aborts an inflight fetch; concurrent calls share
   * one promise). Keeps the previous data visible. Resolves with the
   * settled state; never rejects.
   */
  refresh(): Promise<ResourceState<T>>;
}

/**
 * Render a resource's current state and re-render when it settles.
 * The hook does not fetch: call `refresh()` to load (or rely on tracked
 * reads elsewhere in the graph). Unmount unsubscribes.
 */
export function useOrditoResource<T>(resource: Resource<T>): UseOrditoResourceResult<T> {
  // Untracked peek() snapshots: identity is stable between commits, and
  // rendering never records a dependency — renders never fetch.
  const state = useSyncExternalStore(resource.subscribe, resource.peek, resource.peek);

  // INTERNAL WORKAROUND (#122): count refreshes this hook started so
  // isFetching can approximate "a fetch is in flight". Core's fetching
  // flag replaces all of this when it lands; keep it hook-local and
  // approximate, never load-bearing.
  const [inflightRefreshes, setInflightRefreshes] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const resourceRef = useRef(resource);
  resourceRef.current = resource;

  const refresh = useCallback((): Promise<ResourceState<T>> => {
    setInflightRefreshes((n) => n + 1);
    return resourceRef.current.refresh().finally(() => {
      if (mounted.current) setInflightRefreshes((n) => n - 1);
    });
  }, []);

  const isFetching = state.status === "pending" || inflightRefreshes > 0;

  return useMemo(
    () => ({ data: state.data, status: state.status, error: state.error, isFetching, refresh }),
    [state, isFetching, refresh],
  );
}