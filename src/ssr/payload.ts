/**
 * filament ssr — resource-cache dehydration/rehydration (state resumability).
 *
 * This is STATE resumability only: {@link dehydrate} snapshots the resource
 * cache to a JSON string on the server, and {@link rehydrate} restores it on
 * the client. There is no DOM-adopt hydration yet — the server-rendered HTML
 * is still parsed from scratch; only the async data is resumed, so a resource
 * the client builds with the same key sees its data immediately instead of
 * flashing "pending" and refetching.
 *
 * The payload format is plain JSON, so resource data must be JSON-serializable.
 *
 * How restore integrates with resource(): resource() looks its entry up via
 * getEntry(), which returns an existing entry untouched. rehydrate() therefore
 * seeds cache-level state through cache.ts's restoreEntry() (the SSR exception
 * there); resource.ts itself is unmodified, and a resource() call for a
 * restored key joins the restored entry — its first read sees the restored
 * data with no pending flash. Afterwards, normal SWR rules apply: a read past
 * the client resource's `swr` window marks the data stale and revalidates in
 * the background.
 */

import { restoreEntry, snapshotEntries } from "../resource/cache.ts";
import type { ResourceStatus } from "../resource/resource.ts";

/** Wire format tag, so foreign JSON is rejected with a clear error. */
const FORMAT = "filament-ssr";
/** Payload schema version. */
const VERSION = 1;

/** Statuses that can appear in a payload; "pending" entries are never snapshotted. */
const PAYLOAD_STATUSES: readonly ResourceStatus[] = ["fresh", "stale", "errored"];

/** One dehydrated cache entry. */
interface PayloadEntry {
  key: string;
  status: ResourceStatus;
  /** Present only when defined (JSON omits undefined). */
  data?: unknown;
  /** Present only when the entry errored; may be a plain JSON value. */
  error?: unknown;
  updatedAt: number;
}

/** The whole payload document. */
interface Payload {
  format: string;
  version: number;
  entries: PayloadEntry[];
}

/**
 * Error values are not JSON-safe in general (Errors stringify to `{}`,
 * BigInt/cyclic values throw). Errors that are plain JSON-serializable values
 * pass through; everything else — Error instances included — becomes
 * `{ message: String(error) }`.
 */
function toSerializableError(error: unknown): unknown {
  if (error instanceof Error) return { message: String(error) };
  try {
    const json = JSON.stringify(error);
    return json === undefined ? { message: String(error) } : error;
  } catch {
    return { message: String(error) };
  }
}

/**
 * Snapshot every settled resource cache entry (status other than "pending")
 * to a JSON string. Only JSON-safe state is captured: status, data,
 * updatedAt, and the error (non-JSON error values become
 * `{ message: String(error) }`). Throws if resource data is not
 * JSON-serializable.
 */
export function dehydrate(): string {
  const entries: PayloadEntry[] = [];
  for (const { key, state } of snapshotEntries()) {
    if (state.status === "pending") continue;
    const entry: PayloadEntry = {
      key,
      status: state.status,
      updatedAt: state.updatedAt,
    };
    if (state.data !== undefined) entry.data = state.data;
    if (state.status === "errored" && state.error !== undefined) {
      entry.error = toSerializableError(state.error);
    }
    entries.push(entry);
  }
  const payload: Payload = { format: FORMAT, version: VERSION, entries };
  try {
    return JSON.stringify(payload);
  } catch {
    throw new Error(
      "filament: cannot dehydrate resource cache — a resource holds non-JSON-serializable data",
    );
  }
}

function malformed(reason: string): Error {
  return new Error(`filament: malformed SSR payload — ${reason}`);
}

/**
 * Restore a payload from {@link dehydrate} into the resource cache. Entries
 * land as "fresh" with their data and updatedAt, so the first read of a
 * resource() built for a restored key sees the data with no pending flash —
 * provided the client resource's `swr` window still covers updatedAt; after
 * that, normal stale-while-revalidate rules take over. All entries are
 * validated before any are applied: a malformed payload throws a clear error
 * and leaves the cache untouched.
 */
export function rehydrate(payload: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw malformed("not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw malformed("top-level value is not an object");
  }
  const { format, version, entries } = parsed as Partial<Payload>;
  if (format !== FORMAT) throw malformed(`expected format "${FORMAT}"`);
  if (version !== VERSION) throw malformed(`unsupported version ${String(version)}`);
  if (!Array.isArray(entries)) throw malformed("entries is missing or not an array");

  // Validate every entry first so a bad payload never half-restores.
  const validated: PayloadEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "object" || entry === null) {
      throw malformed(`entry ${index} is not an object`);
    }
    if (typeof entry.key !== "string" || entry.key === "") {
      throw malformed(`entry ${index} has no non-empty string key`);
    }
    if (!PAYLOAD_STATUSES.includes(entry.status)) {
      throw malformed(`entry ${index} has invalid status "${String(entry.status)}"`);
    }
    if (!Number.isFinite(entry.updatedAt)) {
      throw malformed(`entry ${index} has non-finite updatedAt`);
    }
    validated.push(entry);
  }

  for (const { key, status, data, error, updatedAt } of validated) {
    restoreEntry(key, { status, data, error, updatedAt });
  }
}