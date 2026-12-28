/**
 * @orditojs/core/resource — the keyed-resource entry point (#89).
 *
 * Keyed async state with SWR semantics, cache access, and mutations as
 * transactions — reachable without pulling the dom runtime or forms.
 *
 * The export list mirrors the resource section of the top-level barrel
 * (`src/index.ts`) exactly — the deep-exports guard test pins it.
 */

export {
  resource,
  invalidateResource,
  type Resource,
  type ResourceState,
  type ResourceStatus,
  type ResourceOptions,
  type ResourceKeyPrefix,
} from "./resource.ts";
export {
  updateResource,
  listResourceKeys,
  resourceKey,
  peekResource,
  invalidateResources,
} from "./resource.ts";
export {
  mutation,
  type Mutation,
  type MutationOptions,
  type OptimisticContext,
} from "./mutation.ts";
export { clearResourceCache, evictResource, evictOldestResources } from "./cache.ts";