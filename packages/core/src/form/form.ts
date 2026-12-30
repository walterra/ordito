/**
 * ordito/form — schema-native forms on the kernel reactive graph.
 *
 * Every scalar field owns a writable {@link Signal} (two-way binding
 * target), a ranked error channel (client > async > server),
 * `touched`/`dirty` bookkeeping, and an optional async validator. Errors
 * live in three independent signals; the public `error` computed ranks
 * them: client beats async beats server, and each resolved channel
 * clears. One kernel effect per scalar leaf runs sync validation and
 * kicks the async validator on every settled value change. `dispose()`
 * tears everything down via a kernel {@link effectScope}.
 *
 * ## Structured fields
 *
 * Shape members are mapped to APIs by value type: scalars stay
 * {@link FieldApi}, arrays become {@link ArrayFieldApi} (`addItem` /
 * `removeAt` plus per-item error channels), and nested objects become
 * {@link ObjectFieldApi} with a recursive `fields` map. Validation errors
 * surface per PATH (`tags.0`, `meta.title`, `notes.2.title`) — exactly
 * one ranked channel per leaf path, with the same precedence rules as
 * flat fields (client > async > server).
 *
 * Dirty tracking is version-stamped, like the rest of the form layer:
 * every scalar compares its value node's version against a snapshot, and
 * an array compares its item-list container's version. Structural edits
 * (`addItem`/`removeAt`) swap in a fresh container, so dirty state
 * survives structural edits and a removed-then-re-added shape never
 * silently clears dirtiness; only `reset()` re-snapshots.
 *
 * ## Initial values and touched state
 *
 * `createForm(schema, { initialValues })` applies a form-instance baseline
 * during construction, including nested objects and arrays. The baseline is
 * clean (`dirty=false`, `touched=false`); validation follows the usual
 * edit/`validateAll` rules rather than treating initialization as a user
 * edit. `reset()` restores the supplied baseline, or the existing empty
 * baseline when it was omitted, and clears every error channel.
 *
 * Scalar value signals carry an internal event-only touch hook. A genuine
 * DOM `input` or `change` through a two-way binding touches that field;
 * programmatic writes, playback, server updates, and initialization do not.
 * Field APIs also expose `touch()` for explicit control wiring.
 *
 * ## Boundary-parser interop
 *
 * `createForm(schema, { parse })` accepts a user-supplied boundary
 * parser — any `(raw: unknown) => { ok: true; value } | { ok: false;
 * errors }` function from pi-schema, zod, or hand-rolled code. It gates
 * {@link FormApi.setValues} (raw external payloads land in the error
 * channel on failure, flow into the field tree on success) and runs as a
 * submit pre-check. No runtime dependency is added. See
 * {@link BoundaryParse}.
 */

import { computed, signal, untrack, type Computed, type Signal } from "../kernel/signal.ts";
import { effect, type Effect } from "../kernel/effect.ts";
import { batch } from "../kernel/scheduler.ts";
import { effectScope } from "../kernel/scope.ts";
import { setDomTouch } from "../kernel/dom-touch.ts";
import { isArraySchema, ITEM_SCHEMA, type ArraySchema, type ObjectSchema, type Schema } from "./schema.ts";

/** The observable surface of a single scalar form field. */
export interface FieldApi<V> {
  /** The field's value — a kernel Signal, safe as a two-way binding target. */
  readonly value: Signal<V | undefined>;
  /** Ranked single error channel: client > async > server. */
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  /** True when the value node's version differs from its snapshot at init/reset. */
  readonly dirty: Computed<boolean>;
  /** True while an async validator is in flight. */
  readonly validating: Computed<boolean>;
  /** Mark this field touched without changing its value. */
  touch(): void;
  setServerError(message: string | undefined): void;
  setAsyncError(message: string | undefined): void;
  /** Run the field's sync validators now; resolves to the client error (if any). */
  validate(): Promise<string | undefined>;
}

/** The observable surface of one scalar item of an array field. */
export interface ScalarItemApi<V> {
  /** The item's value — a kernel Signal, safe as a two-way binding target. */
  readonly value: Signal<V | undefined>;
  /** Ranked single error channel at path `tags.<index>`: client > async > server. */
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  /** True when the value node's version differs from its snapshot at add/reset. */
  readonly dirty: Computed<boolean>;
  /** Mark this array item touched without changing its value. */
  touch(): void;
  setServerError(message: string | undefined): void;
  setAsyncError(message: string | undefined): void;
}

/** The observable surface of one structured (object-shaped) item of an array field. */
export interface ObjectItemApi<T> {
  /** Recursive leaf APIs at paths like `notes.<index>.title`. */
  readonly fields: { [K in keyof T]: FieldApiFor<NonNullable<T[K]>> };
  /** First leaf error in shape order, already ranked. */
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  /** True when any leaf under this item is dirty. */
  readonly dirty: Computed<boolean>;
  /** Mark this item and all of its leaves touched. */
  touch(): void;
}

/** Item handle type: scalar leaves expose `value`; structured items expose `fields`. */
// Tuple-wrapped conditionals suppress distribution over unions: a bare
// `I extends object` would split `boolean` (= `true | false`) into two
// member APIs, and the union's `value.set` intersection takes neither —
// making `array(boolean())` items unwritable (issue #124).
export type ArrayItemApi<I> =
  [I] extends [object] ? ObjectItemApi<I> : ScalarItemApi<Exclude<I, undefined>>;

/**
 * The observable surface of an array-valued field (`tags: array(string())`,
 * also `array(string()).optional()`).
 *
 * An empty array field collects as `[]` — never as a missing key — so an
 * empty REQUIRED array validates as an empty array, and an empty optional
 * array collects as `[]` (its schema accepts it).
 */
export interface ArrayFieldApi<I> {
  /** The item handles, in order; recomputes on `addItem`/`removeAt`. */
  readonly items: Computed<readonly ArrayItemApi<I>[]>;
  /**
   * Ranked error for the whole field: the array's own channel (shape-level
   * issues, e.g. `min` violations) wins, then the first item error in index
   * order — each already ranked client > async > server.
   */
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  /** True when the container version differs from its snapshot, or any item is dirty. */
  readonly dirty: Computed<boolean>;
  /** True while any item's async validator is in flight. */
  readonly validating: Computed<boolean>;
  /** Mark this array and all of its current items touched. */
  touch(): void;
  /**
   * Append an item. A seeded `value` becomes the item's clean initial
   * state; either way the form becomes dirty, because a structural edit
   * bumps the container's version stamp.
   */
  addItem(value?: I): ArrayItemApi<I>;
  /**
   * Remove the item at `index`. Remaining items keep their value versions
   * (and dirtiness); index-keyed client errors are re-assigned to the new
   * order and stale positional server errors are cleared.
   */
  removeAt(index: number): void;
  /** Array-level error (path `tags` itself); items keep their own channels. */
  setServerError(message: string | undefined): void;
  setAsyncError(message: string | undefined): void;
  /** Run sync validation over the subtree now; resolves to the ranked error. */
  validate(): Promise<string | undefined>;
}

/** The observable surface of a nested object field (`meta: object({ ... })`). */
export interface ObjectFieldApi<T> {
  /** Recursive leaf APIs at paths like `meta.title`. */
  readonly fields: { [K in keyof T]: FieldApiFor<NonNullable<T[K]>> };
  /** First leaf error in shape order, already ranked. */
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  /** True when any leaf under this object is dirty. */
  readonly dirty: Computed<boolean>;
  /** True while any leaf's async validator is in flight. */
  readonly validating: Computed<boolean>;
  /** Mark this object and all of its leaves touched. */
  touch(): void;
  /** Run sync validation over the subtree now; resolves to the ranked error. */
  validate(): Promise<string | undefined>;
}

/** Maps a field's value type to the API it exposes: scalar, array, or nested object. */
// Tuple-wrapped conditionals suppress distribution over unions: a bare
// `T extends object` would split `boolean` (= `true | false`) into
// `FieldApi<false> | FieldApi<true>`, whose `value.set` intersection takes
// neither boolean — a `boolean()` schema field's value would be
// untypewritable (issue #124). Non-union value types behave identically.
export type FieldApiFor<T> =
  [T] extends [ReadonlyArray<infer I>]
    ? ArrayFieldApi<I>
    : [T] extends [object]
      ? ObjectFieldApi<T>
      : FieldApi<Exclude<T, undefined>>;

/** The result of {@link FormApi.submit}. */
export type SubmitResult<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

/**
 * The result of a boundary parse: the parsed value, or every failure keyed
 * by dotted path (`tags.0`, `meta.title`).
 */
export type BoundaryParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: Record<string, string> };

/**
 * A boundary parser supplied to `createForm` via
 * {@link CreateFormOptions.parse}: turn any external `raw` payload into
 * form values, or a per-path error map. Wire it to pi-schema, zod, or any
 * other parser — ordito never imports one.
 */
export type BoundaryParse<T> = (raw: unknown) => BoundaryParseResult<T>;

/** The form's observable surface. */
export interface FormApi<T> {
  readonly fields: { [K in keyof T]: FieldApiFor<NonNullable<T[K]>> };
  readonly values: Computed<Partial<T>>;
  readonly valid: Computed<boolean>;
  readonly dirty: Computed<boolean>;
  readonly touched: Computed<boolean>;
  /** True while a submit is in flight. */
  readonly busy: Computed<boolean>;
  /** Touch-all + sync validate every field + await async validators; true when no errors. */
  validateAll(): Promise<boolean>;
  /**
   * Parse a raw external payload through the boundary hook (or the
   * internal schema when none was given). On success the values flow into
   * the field tree; on failure the per-path errors land in the client
   * channels. Returns whether the payload parsed.
   */
  setValues(raw: unknown): boolean;
  /** `validateAll` (+ boundary pre-check when a `parse` hook was given), then fetch `url`. */
  submit(): Promise<SubmitResult<T>>;
  /** Values back to the initial baseline (empty when omitted); clears touched, dirty and errors. */
  reset(): void;
  /** Apply server field errors keyed by dotted path (`{ "tags.0": "too short" }`). */
  applyServerErrors(errors: Record<string, string>): void;
  touchAll(): void;
  /** Dispose the kernel scope: stops every effect and invalidates in-flight async results. */
  dispose(): void;
}

/** Options for {@link createForm}. */
export interface CreateFormOptions<T> {
  url: string;
  /**
   * Initial form-instance values and the baseline restored by `reset()`.
   * Values are applied during construction without marking fields dirty or
   * touched. Omitted fields retain the existing empty-value behavior.
   * Construction establishes the baseline; subsequent edits and
   * `validateAll()` use the normal validation rules.
   */
  initialValues?: Partial<T>;
  method?: string;
  /** Body encoder; defaults to the object of defined values. */
  encode?: (values: T) => unknown;
  /** Injectable fetch (for tests); defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
  /**
   * Boundary parser (pi-schema, zod, anything): gates
   * {@link FormApi.setValues} and runs as a submit pre-check. Its per-path
   * errors feed the client channel. Without it, both use the internal
   * schema.
   */
  parse?: BoundaryParse<T>;
}

/** An async field validator: resolves to an error message, or `undefined` when valid. */
export type FieldAsyncValidator<V> = (value: V | undefined) => Promise<string | undefined>;

/** Which of a node's three independent error channels to write. */
type ChannelKind = "client" | "async" | "server";

/**
 * One node of the form's field tree: a scalar leaf (channels + value), an
 * object group (children by key), or an array group (dynamic items).
 * Paths are segment arrays internally and join into dotted paths (`tags.0.title`)
 * at the API boundary; array items are renumbered on `removeAt`.
 */
interface FormNode {
  /** Mutable so array items can be renumbered when items are removed. */
  readonly path: string[];
  /** Whether this node owns ranked client/async/server channels. */
  readonly hasOwnChannel: boolean;
  readonly error: Computed<string | undefined>;
  readonly touched: Signal<boolean>;
  readonly dirty: Computed<boolean>;
  /** Read the current value with tracking (drives `values` and `collect`). */
  readValue(): unknown;
  /** Write this node's own channel (only arrays and scalars own channels). */
  setError(kind: ChannelKind, message: string | undefined): void;
  /** True once this node's own client channel is populated. */
  hasClientError(): boolean;
  touch(): void;
  /** Back to initial state: values, touched, channels, version snapshots. */
  reset(): void;
  /** Re-take this node's clean baseline after initialization or reset. */
  captureBaseline(): void;
  /** Restore a supplied baseline without replacing stable object/array nodes. */
  restoreBaseline(value: unknown): void;
  /** Kick every async validator in this subtree; stale runs resolve to nothing. */
  kickAsync(): Promise<void>;
  validate(): Promise<string | undefined>;
  /** True while any async validator in this subtree is in flight (tracked read). */
  anyValidating(): boolean;
  /** Stop this subtree's value-change watchers (array items on remove/reset/dispose). */
  disposeWatchers(): void;
}

/** Shared services handed to every node: re-validation, value application, lifecycles. */
interface FormCtx {
  /** Snapshot of current values (untracked), for parse/encode. */
  collect(): Record<string, unknown>;
  /** Parse a full value snapshot against the root schema (paths are absolute). */
  parseAll(value: unknown): { ok: true; value: unknown } | { ok: false; issues: Array<{ path: string[]; message: string }> };
  /**
   * Re-assign the client channels under `node` from a fresh full parse.
   * With `includePresence` false (structural edits), issues that only say a
   * slot is still EMPTY are skipped — presence is `validateAll`'s job, like
   * the flat-field rule that a cleared field carries no error.
   */
  revalidateSubtree(node: FormNode, includePresence?: boolean): void;
  /** Write `value` into the subtree under `node` (used by `setValues` and item seeding). */
  applyValue(node: FormNode, value: unknown): void;
  isDisposed(): boolean;
  /** The async validator declared for a top-level field name, if any. */
  asyncValidatorFor(topKey: string): ((value: unknown) => Promise<string | undefined>) | undefined;
  /** Track a watcher effect so `dispose()` and `removeAt()` can stop it. */
  registerWatcher(eff: Effect): void;
  unregisterWatcher(eff: Effect): void;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i]);
}

/**
 * Build a writable `touched` flag that also reflects and touches descendants.
 * The computed view tracks dynamic array parents through `track`; writes use
 * an untracked snapshot so they cannot accidentally become dependencies.
 */
function propagatingTouched(
  nodes: () => readonly FormNode[],
  track: () => void = () => undefined,
): Signal<boolean> {
  const inner = signal(false);
  const visible = computed(() => {
    inner();
    track();
    if (inner.peek()) return true;
    for (const n of nodes()) if (n.touched()) return true;
    return false;
  });
  const node = (() => visible()) as Signal<boolean>;
  node.peek = () => visible.peek();
  node.set = (next: boolean): void => {
    if (next) {
      if (!inner.peek()) inner.set(true);
      for (const n of nodes()) n.touch();
    } else {
      if (inner.peek()) inner.set(false);
      for (const n of nodes()) n.touched.set(false);
    }
  };
  node.update = (fn: (previous: boolean) => boolean): void => node.set(fn(node.peek()));
  Object.defineProperty(node, "version", { get: () => visible.version, enumerable: true });
  node.subscribe = (listener: () => void): (() => void) => {
    // Initialize the computed before subscribing so a descendant write also
    // notifies listeners that subscribed before their first tracked read.
    visible.peek();
    return visible.subscribe(listener);
  };
  return node;
}

/**
 * A scalar leaf: value signal, three channels, version-stamped dirty,
 * optional async validator, and one value-change watcher effect.
 */
class ScalarNode implements FormNode {
  readonly path: string[];
  readonly schema: Schema<unknown>;
  readonly value: Signal<unknown>;
  readonly clientError = signal<string | undefined>(undefined);
  readonly asyncError = signal<string | undefined>(undefined);
  readonly serverError = signal<string | undefined>(undefined);
  readonly touched = signal(false);
  readonly hasOwnChannel = true;
  readonly error = computed(
    () => this.clientError() ?? this.asyncError() ?? this.serverError(),
  );
  // Read `value` to register the dependency, then compare versions.
  readonly dirty = computed(() => {
    this.value();
    return this.value.version !== this.snapshot();
  });
  readonly validating = computed(() => this.inflight() > 0);
  private readonly inflight = signal(0);
  private readonly activeValidators = new Set<symbol>();
  private readonly snapshot = signal(0);
  private readonly validator: ((value: unknown) => Promise<string | undefined>) | undefined;
  private readonly ctx: FormCtx;
  private generation = 0;
  /** Value version produced by initialization/reset; its watcher run is silent. */
  private baselineVersion = -1;
  private watcher: Effect | undefined;

  constructor(ctx: FormCtx, path: string[], schema: Schema<unknown>) {
    this.ctx = ctx;
    this.path = path;
    this.schema = schema;
    this.validator = ctx.asyncValidatorFor(path[0] ?? "");
    this.value = signal(undefined);
    setDomTouch(this.value, () => this.touch());
    this.snapshot.set(this.value.version);
    // One kernel effect per scalar leaf: on every settled value change after
    // initialization, clear the stale server error, re-run sync validation,
    // and kick the async validator. Baseline writes are explicitly silent.
    let firstRun = true;
    this.watcher = effect(() => {
      this.value(); // track
      if (firstRun) {
        firstRun = false;
        return;
      }
      if (ctx.isDisposed()) return;
      // Initialization and reset establish a clean baseline. Their value
      // writes must not look like edits to validation or async validators.
      // If the application writes again before the queued effect flushes,
      // the version differs and that real edit is validated normally.
      if (this.baselineVersion === this.value.version) {
        this.baselineVersion = -1;
        return;
      }
      this.baselineVersion = -1;
      untrack(() => {
        this.serverError.set(undefined);
        this.clientError.set(this.syncValidateSelf());
        void this.kickOwnAsync();
      });
    });
    ctx.registerWatcher(this.watcher);
  }

  readValue(): unknown {
    return this.value();
  }

  setError(kind: ChannelKind, message: string | undefined): void {
    if (kind === "client") this.clientError.set(message);
    else if (kind === "async") this.asyncError.set(message);
    else this.serverError.set(message);
  }

  hasClientError(): boolean {
    return this.clientError.peek() !== undefined;
  }

  /** Re-check this leaf against a full parse; issues at other paths are ignored. */
  syncValidateSelf(): string | undefined {
    if (this.value.peek() === undefined) {
      // Presence is validateAll's job; a cleared field carries no error.
      this.clientError.set(undefined);
      return undefined;
    }
    const parsed = this.ctx.parseAll(this.ctx.collect());
    if (parsed.ok) {
      this.clientError.set(undefined);
      return undefined;
    }
    let message: string | undefined;
    for (const issue of parsed.issues) {
      if (samePath(issue.path, this.path)) {
        message = issue.message;
        break;
      }
    }
    this.clientError.set(message);
    return message;
  }

  touch(): void {
    this.touched.set(true);
  }

  reset(): void {
    this.value.set(undefined);
    this.touched.set(false);
    this.clientError.set(undefined);
    this.asyncError.set(undefined);
    this.serverError.set(undefined);
    this.snapshot.set(this.value.version);
  }

  /** Re-take the version snapshot without touching values or channels. */
  resnapshot(): void {
    this.snapshot.set(this.value.version);
  }

  /** Establish the clean initialization/reset baseline for this leaf. */
  captureBaseline(): void {
    this.snapshot.set(this.value.version);
    this.baselineVersion = this.value.version;
    // Invalidate any validator that was running before the baseline was
    // restored, so a stale result cannot repopulate a cleared error channel.
    this.generation += 1;
    this.activeValidators.clear();
    this.inflight.set(0);
  }

  restoreBaseline(value: unknown): void {
    this.value.set(value);
    this.touched.set(false);
    this.clientError.set(undefined);
    this.asyncError.set(undefined);
    this.serverError.set(undefined);
    this.captureBaseline();
  }

  /** Run the leaf's sync check now; resolves to the client error (if any). */
  validate(): Promise<string | undefined> {
    return Promise.resolve(this.syncValidateSelf());
  }

  kickAsync(): Promise<void> {
    return this.kickOwnAsync().then(() => undefined);
  }

  private kickOwnAsync(): Promise<string | undefined> {
    const validator = this.validator;
    if (validator === undefined) return Promise.resolve(undefined);
    const run = ++this.generation;
    const token = Symbol("ordito.async-validator");
    this.activeValidators.add(token);
    this.inflight.set(this.activeValidators.size);
    return (async () => {
      try {
        const message = await validator(this.value.peek());
        if (this.ctx.isDisposed() || run !== this.generation) return undefined;
        this.asyncError.set(message);
        return message;
      } catch {
        // A throwing validator is treated as no async error.
        if (this.ctx.isDisposed() || run !== this.generation) return undefined;
        this.asyncError.set(undefined);
        return undefined;
      } finally {
        // A reset may have cleared this run from the active set. Deleting
        // our own token keeps a newer run's validating count accurate.
        this.activeValidators.delete(token);
        this.inflight.set(this.activeValidators.size);
      }
    })();
  }

  anyValidating(): boolean {
    return this.inflight() > 0;
  }

  disposeWatchers(): void {
    if (this.watcher !== undefined) {
      this.watcher.dispose();
      this.ctx.unregisterWatcher(this.watcher);
      this.watcher = undefined;
    }
  }
}

/** A nested object group: children by key; no channels of its own. */
class ObjectNode implements FormNode {
  readonly path: string[];
  readonly children: Map<string, FormNode>;
  readonly hasOwnChannel = false;
  readonly touched: Signal<boolean>;
  readonly error = computed<string | undefined>(() => {
    for (const child of this.children.values()) {
      const message = child.error();
      if (message !== undefined) return message;
    }
    return undefined;
  });
  readonly dirty = computed(() => {
    for (const child of this.children.values()) {
      if (child.dirty()) return true;
    }
    return false;
  });
  private readonly ctx: FormCtx;

  constructor(ctx: FormCtx, path: string[], shape: { [key: string]: Schema<unknown> }) {
    this.ctx = ctx;
    this.path = path;
    this.children = new Map();
    for (const key of Object.keys(shape)) {
      this.children.set(key, buildNode(ctx, [...path, key], shape[key] as Schema<unknown>));
    }
    this.touched = propagatingTouched(() => [...this.children.values()]);
  }

  readValue(): unknown {
    const out: Record<string, unknown> = {};
    for (const [key, child] of this.children) {
      const value = child.readValue();
      if (value !== undefined) out[key] = value;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  setError(): void {
    // Object groups never own a channel; issues route to their leaf nodes.
  }

  hasClientError(): boolean {
    return false;
  }

  touch(): void {
    this.touched.set(true);
  }

  reset(): void {
    this.touched.set(false);
    for (const child of this.children.values()) child.reset();
  }

  captureBaseline(): void {
    for (const child of this.children.values()) child.captureBaseline();
  }

  restoreBaseline(value: unknown): void {
    const record =
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)
        : {};
    this.touched.set(false);
    for (const [key, child] of this.children) child.restoreBaseline(record[key]);
  }

  kickAsync(): Promise<void> {
    return Promise.all([...this.children.values()].map((child) => child.kickAsync())).then(
      () => undefined,
    );
  }

  validate(): Promise<string | undefined> {
    this.ctx.revalidateSubtree(this);
    return Promise.resolve(this.error.peek());
  }

  anyValidating(): boolean {
    for (const child of this.children.values()) {
      if (child.anyValidating()) return true;
    }
    return false;
  }

  disposeWatchers(): void {
    for (const child of this.children.values()) child.disposeWatchers();
  }
}

/**
 * An array group: a container signal of item nodes. The container's
 * version is the structural stamp — `addItem`/`removeAt` swap in a fresh
 * array, so `dirty` survives structural edits; per-item value versions
 * carry dirtiness across index shifts.
 */
class ArrayNode implements FormNode {
  readonly path: string[];
  readonly hasOwnChannel = true;
  readonly clientError = signal<string | undefined>(undefined);
  readonly asyncError = signal<string | undefined>(undefined);
  readonly serverError = signal<string | undefined>(undefined);
  readonly touched: Signal<boolean>;
  readonly items = computed(() => this.container());
  readonly error = computed<string | undefined>(() => {
    const own = this.clientError() ?? this.asyncError() ?? this.serverError();
    if (own !== undefined) return own;
    for (const item of this.items()) {
      const message = item.error();
      if (message !== undefined) return message;
    }
    return undefined;
  });
  readonly dirty = computed(() => {
    const items = this.items(); // track the container
    return this.container.version !== this.snapshot() || items.some((item) => item.dirty());
  });
  readonly validating = computed(() => this.items().some((item) => item.anyValidating()));
  private readonly container = signal<readonly FormNode[]>([]);
  private readonly snapshot = signal(0);
  private readonly ctx: FormCtx;
  private readonly itemSchema: Schema<unknown>;

  constructor(ctx: FormCtx, path: string[], itemSchema: Schema<unknown>) {
    this.ctx = ctx;
    this.path = path;
    this.itemSchema = itemSchema;
    this.touched = propagatingTouched(
      () => this.container.peek(),
      () => {
        this.container();
      },
    );
    this.snapshot.set(this.container.version);
  }

  /**
   * Always an array — `[]` when the field has no items (issue #73). An
   * empty array must survive `collect()` as `[]`, not vanish: an empty
   * REQUIRED array then validates as an empty array instead of failing
   * with "Expected an array", and an empty optional array collects as
   * `[]` (which its schema accepts).
   */
  readValue(): unknown {
    return this.items().map((item) => item.readValue());
  }

  setError(kind: ChannelKind, message: string | undefined): void {
    if (kind === "client") this.clientError.set(message);
    else if (kind === "async") this.asyncError.set(message);
    else this.serverError.set(message);
  }

  hasClientError(): boolean {
    return this.clientError.peek() !== undefined;
  }

  /** Append an item; a seeded value becomes the item's clean initial state. */
  addItem(value?: unknown): FormNode {
    const items = this.container.peek();
    const item = buildNode(this.ctx, [...this.path, String(items.length)], this.itemSchema);
    if (value !== undefined) {
      this.ctx.applyValue(item, value);
      resnapshotSubtree(item); // the seed is the item's initial state
    }
    this.container.set([...items, item]);
    this.ctx.revalidateSubtree(this, false);
    return item;
  }

  /** Remove the item at `index`; renumber paths and drop stale positional server errors. */
  removeAt(index: number): void {
    const items = this.container.peek();
    if (!Number.isInteger(index) || index < 0 || index >= items.length) return;
    items[index]?.disposeWatchers();
    const next = items.filter((_, i) => i !== index) as FormNode[];
    for (let i = 0; i < next.length; i += 1) {
      const item = next[i];
      if (item) item.path[item.path.length - 1] = String(i); // renumber the index segment
    }
    for (const item of next) item.setError("server", undefined); // positional server errors are stale
    this.container.set(next);
    this.ctx.revalidateSubtree(this, false); // index-keyed client errors follow the new order
  }

  touch(): void {
    this.touched.set(true);
  }

  reset(): void {
    // Clear descendants before dropping them, including handles retained by
    // callers, then restore the existing empty-array baseline.
    this.touched.set(false);
    for (const item of this.container.peek()) item.disposeWatchers();
    this.container.set([]);
    this.snapshot.set(this.container.version);
    this.clientError.set(undefined);
    this.asyncError.set(undefined);
    this.serverError.set(undefined);
  }

  captureBaseline(): void {
    this.snapshot.set(this.container.version);
    for (const item of this.container.peek()) item.captureBaseline();
  }

  restoreBaseline(value: unknown): void {
    const initial = Array.isArray(value) ? value : [];
    // Clear removed items too, not only the items retained by reconciliation.
    this.touched.set(false);
    // Reconcile rather than clear: an input bound to an existing item keeps
    // its signal (and therefore its DOM binding) across reset. Extra items
    // are disposed; missing baseline items are created and then restored.
    while (this.container.peek().length > initial.length) {
      this.removeAt(this.container.peek().length - 1);
    }
    while (this.container.peek().length < initial.length) this.addItem();
    const items = this.container.peek();
    for (let i = 0; i < initial.length; i += 1) items[i]?.restoreBaseline(initial[i]);
    this.clientError.set(undefined);
    this.asyncError.set(undefined);
    this.serverError.set(undefined);
    this.touched.set(false);
    this.snapshot.set(this.container.version);
  }

  kickAsync(): Promise<void> {
    return Promise.all(this.items().map((item) => item.kickAsync())).then(() => undefined);
  }

  validate(): Promise<string | undefined> {
    this.ctx.revalidateSubtree(this);
    return Promise.resolve(this.error.peek());
  }

  anyValidating(): boolean {
    return this.items().some((item) => item.anyValidating());
  }

  disposeWatchers(): void {
    for (const item of this.container.peek()) item.disposeWatchers();
  }
}

/** Re-take every scalar version snapshot under `node` (after seeding a new item). */
function resnapshotSubtree(node: FormNode): void {
  if (node instanceof ScalarNode) node.resnapshot();
  else if (node instanceof ObjectNode) for (const child of node.children.values()) resnapshotSubtree(child);
  else if (node instanceof ArrayNode) for (const item of node.items.peek()) resnapshotSubtree(item);
}

/** Build the node for one schema member: array group, object group, or scalar leaf. */
function buildNode(ctx: FormCtx, path: string[], schema: Schema<unknown>): FormNode {
  if (isArraySchema(schema)) {
    // Items are built from the array's item schema, not the array schema.
    return new ArrayNode(ctx, path, (schema as ArraySchema<unknown>)[ITEM_SCHEMA]);
  }
  if (typeof (schema as ObjectSchema<unknown>).shape === "object") {
    return new ObjectNode(ctx, path, (schema as ObjectSchema<unknown>).shape);
  }
  return new ScalarNode(ctx, path, schema);
}

/** Extract `{ errors }` from a non-2xx response body; `{}` when absent or not JSON. */
async function errorBody(response: Response): Promise<Record<string, string>> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      typeof (body as { errors?: unknown }).errors === "object" &&
      (body as { errors: unknown }).errors !== null
    ) {
      const out: Record<string, string> = {};
      for (const [key, message] of Object.entries((body as { errors: Record<string, unknown> }).errors)) {
        if (typeof message === "string") out[key] = message;
      }
      return out;
    }
  } catch {
    // Non-JSON body: fall through with no errors.
  }
  return {};
}

/** Map internal issues to the first message per dotted path. */
function issuesByPath(issues: readonly { path: string[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.join(".");
    if (out[key] === undefined) out[key] = issue.message;
  }
  return out;
}

/** Keep the caller's initial object from becoming a mutable reset baseline. */
function cloneFormValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneFormValue);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneFormValue(child);
    return out;
  }
  return value;
}

/**
 * `createForm(schema, opts)` — a schema-native form over the kernel graph.
 *
 * Flat scalar fields behave exactly as before: sync validation runs on
 * every settled value change after init (one kernel effect per leaf,
 * which also clears that field's stale server error); `refine` cross-field
 * rules run in {@link FormApi.validateAll} and are attributed to their
 * field. Presence of required values is checked by `validateAll`'s full
 * parse; the per-change effect skips `undefined`.
 *
 * Array and nested-object shape members become {@link ArrayFieldApi} and
 * {@link ObjectFieldApi}: errors surface per dotted path, `applyServerErrors`
 * accepts path keys (`{ "tags.0": "too short" }`), and dirty state is
 * version-stamped across structural edits. When `opts.parse` is given, it
 * gates {@link FormApi.setValues} and runs as a submit pre-check — the
 * hook's per-path errors feed the client channels.
 *
 * ```ts
 * const form = createForm(
 *   object({ title: string().min(1), tags: array(string().min(2)) }),
 *   { url: "/todos" },
 * );
 * form.fields.tags.addItem("urgent"); // dirty immediately
 * form.applyServerErrors({ "tags.0": "reserved word" });
 * ```
 */
export function createForm<T extends Record<string, unknown>>(
  schema: ObjectSchema<T>,
  opts: CreateFormOptions<T> & {
    asyncValidators?: { [K in keyof T]?: FieldAsyncValidator<NonNullable<T[K]>> };
  },
): FormApi<T> {
  const {
    url,
    method = "POST",
    encode = (values: T) => values,
    fetchImpl = globalThis.fetch,
    parse: parseHook,
  } = opts;
  const asyncValidators = (opts.asyncValidators ?? {}) as Record<string, ((value: unknown) => Promise<string | undefined>) | undefined>;
  const initialValues = opts.initialValues === undefined
    ? undefined
    : (cloneFormValue(opts.initialValues) as Partial<T>);

  const scope = effectScope();
  const busy = signal(false);
  let disposed = false;
  const watchers = new Set<Effect>();

  const ctx: FormCtx = {
    collect: () => collect() as Record<string, unknown>,
    parseAll: (value: unknown) => schema.parse(value),
    revalidateSubtree,
    applyValue,
    isDisposed: () => disposed,
    asyncValidatorFor: (topKey: string) => asyncValidators[topKey],
    registerWatcher: (eff: Effect) => void watchers.add(eff),
    unregisterWatcher: (eff: Effect) => void watchers.delete(eff),
  };

  // The implicit root: an object group over the top-level shape. Built inside
  // the kernel scope so every effect created during construction belongs to it.
  let root!: ObjectNode;
  const rootFields = {} as { [K in keyof T]: FieldApiFor<NonNullable<T[K]>> };
  scope.run(() => {
    root = new ObjectNode(ctx, [], schema.shape as { [key: string]: Schema<unknown> });
    for (const key of Object.keys(schema.shape) as Array<keyof T & string>) {
      const node = root.children.get(key);
      if (node !== undefined) {
        (rootFields as Record<string, unknown>)[key] = publicApi(node);
      }
    }
    if (initialValues !== undefined) {
      root.restoreBaseline(initialValues);
      clearBaselineState(root);
    }
  });

  /** Snapshot of current values (untracked), for parse/encode. */
  function collect(): T {
    return untrack(() => (root.readValue() ?? {}) as T);
  }

  /** Walk a dotted path down the tree; undefined when it does not resolve. */
  function resolvePath(path: readonly string[]): FormNode | undefined {
    let current: FormNode | undefined = root;
    for (const segment of path) {
      if (current === undefined) return undefined;
      if (current instanceof ArrayNode) {
        const index = Number(segment);
        if (!Number.isInteger(index) || index < 0) return undefined;
        current = current.items.peek()[index];
      } else if (current instanceof ObjectNode) {
        current = current.children.get(segment);
      } else {
        return undefined; // nothing lives below a scalar leaf
      }
    }
    return current;
  }

  /** Visit every node in the tree (parents before children). */
  function walk(node: FormNode, visit: (node: FormNode) => void): void {
    visit(node);
    if (node instanceof ObjectNode) {
      for (const child of node.children.values()) walk(child, visit);
    } else if (node instanceof ArrayNode) {
      for (const item of node.items.peek()) walk(item, visit);
    }
  }

  /** Clear channels and touched flags after establishing a clean baseline. */
  function clearBaselineState(node: FormNode): void {
    walk(node, (target) => {
      if (target.hasOwnChannel) {
        target.setError("client", undefined);
        target.setError("async", undefined);
        target.setError("server", undefined);
      }
      target.touched.set(false);
    });
  }

  /** Errors from the ranked channel of every channel-owning node, keyed by dotted path. */
  function collectErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    walk(root, (node) => {
      if (!node.hasOwnChannel) return;
      const message = node.error.peek();
      if (message !== undefined) out[node.path.join(".")] = message;
    });
    return out;
  }

  /**
   * Re-assign the client channels under `node`: clear them all, then let
   * the first issue per path (of one fresh full parse) win its channel.
   * Without presence, "this slot is empty" issues are skipped.
   */
  function revalidateSubtree(node: FormNode, includePresence = true): void {
    const parsed = schema.parse(collect());
    walk(node, (target) => {
      if (target.hasOwnChannel) target.setError("client", undefined);
    });
    if (parsed.ok) return;
    for (const issue of parsed.issues) {
      const target = resolvePath(issue.path);
      if (target === undefined || !target.hasOwnChannel || target.hasClientError()) continue;
      if (!includePresence && isEmptySlot(target)) continue;
      target.setError("client", issue.message);
    }
  }

  /** True for a scalar leaf with no value or an array with no items. */
  function isEmptySlot(node: FormNode): boolean {
    if (node instanceof ScalarNode) return node.value.peek() === undefined;
    if (node instanceof ArrayNode) return node.items.peek().length === 0;
    return false;
  }

  /** Write a parsed value into the subtree under `node`, keys present in `value` only. */
  function applyValue(node: FormNode, value: unknown): void {
    if (node instanceof ScalarNode) {
      node.value.set(value);
      return;
    }
    if (node instanceof ArrayNode) {
      if (!Array.isArray(value)) return;
      while (node.items.peek().length > value.length) {
        node.removeAt(node.items.peek().length - 1);
      }
      while (node.items.peek().length < value.length) {
        node.addItem();
      }
      const next = node.items.peek();
      for (let i = 0; i < value.length; i += 1) {
        const item = next[i];
        if (item) applyValue(item, value[i]);
      }
      return;
    }
    if (node instanceof ObjectNode) {
      if (typeof value !== "object" || value === null) return;
      const record = value as Record<string, unknown>;
      for (const [key, childValue] of Object.entries(record)) {
        const child = node.children.get(key);
        if (child !== undefined && childValue !== undefined) applyValue(child, childValue);
      }
    }
  }

  /** Feed a per-path error map into the client channels. */
  function applyClientErrors(errors: Record<string, string>): void {
    for (const [key, message] of Object.entries(errors)) {
      const node = resolvePath(key.split("."));
      if (node !== undefined && node.hasOwnChannel) node.setError("client", message);
    }
  }

  async function validateAll(): Promise<boolean> {
    touchAll();
    // Sync validation: parse everything once so refine rules attribute to
    // their path; the first issue per path wins its client channel.
    revalidateSubtree(root);
    // Async validators: kick one per scalar leaf and await all of them.
    await root.kickAsync();
    return !anyErrors();
  }

  function anyErrors(): boolean {
    let found = false;
    walk(root, (node) => {
      // Tracked read: `valid` is a computed and must invalidate on changes.
      if (!found && node.hasOwnChannel && node.error() !== undefined) found = true;
    });
    return found;
  }

  async function submit(): Promise<SubmitResult<T>> {
    if (disposed) return { ok: false, errors: {} };
    busy.set(true);
    try {
      if (!(await validateAll())) {
        return { ok: false, errors: collectErrors() };
      }
      // Boundary pre-check: when a parse hook was supplied, the values must
      // also satisfy the external parser before the request goes out.
      if (parseHook !== undefined) {
        const check = parseHook(collect());
        if (!check.ok) {
          applyClientErrors(check.errors);
          return { ok: false, errors: check.errors };
        }
      }
      const data = collect();
      const response = await fetchImpl(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(encode(data)),
      });
      if (!response.ok) {
        const errors = await errorBody(response);
        applyServerErrors(errors);
        return { ok: false, errors };
      }
      const parsed = schema.parse(data);
      if (!parsed.ok) {
        // Defensive: validateAll just passed, so this cannot normally happen.
        return { ok: false, errors: issuesByPath(parsed.issues) };
      }
      return { ok: true, data: parsed.value };
    } finally {
      busy.set(false);
    }
  }

  function setValues(raw: unknown): boolean {
    if (disposed) return false;
    if (parseHook !== undefined) {
      // Boundary hook: an external parser decides whether the payload flows.
      const result = parseHook(raw);
      if (result.ok) {
        applyValue(root, result.value);
        return true;
      }
      applyClientErrors(result.errors);
      return false;
    }
    // No hook: the internal schema gates the payload.
    const result = schema.parse(raw);
    if (result.ok) {
      applyValue(root, result.value);
      return true;
    }
    applyClientErrors(issuesByPath(result.issues));
    return false;
  }

  function applyServerErrors(errors: Record<string, string>): void {
    // Clear every server channel first: unmentioned paths resolve to none.
    walk(root, (node) => {
      if (node.hasOwnChannel) node.setError("server", undefined);
    });
    for (const [key, message] of Object.entries(errors)) {
      const node = resolvePath(key.split("."));
      if (node !== undefined && node.hasOwnChannel) node.setError("server", message);
    }
  }

  function touchAll(): void {
    root.touch();
  }

  function reset(): void {
    batch(() => {
      if (initialValues === undefined) {
        root.reset();
        // Reset is a clean baseline even without initialValues: do not let
        // the resulting value writes kick validators and recreate errors.
        root.captureBaseline();
        clearBaselineState(root);
      } else {
        root.restoreBaseline(initialValues);
        clearBaselineState(root);
      }
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const eff of [...watchers]) eff.dispose();
    watchers.clear();
    scope.dispose();
  }

  /** Public handle for one node; the concrete API shape is per node class. */
  function publicApi(node: FormNode): object {
    if (node instanceof ArrayNode) {
      return {
        items: computed(() => node.items().map((item) => publicApi(item))),
        error: node.error,
        touched: node.touched,
        dirty: node.dirty,
        validating: node.validating,
        touch: () => node.touch(),
        addItem: (value?: unknown) => publicApi(node.addItem(value)),
        removeAt: (index: number) => node.removeAt(index),
        setServerError: (message: string | undefined) => node.setError("server", message),
        setAsyncError: (message: string | undefined) => node.setError("async", message),
        validate: () => node.validate(),
      };
    }
    if (node instanceof ObjectNode) {
      const fields: Record<string, object> = {};
      for (const [key, child] of node.children) fields[key] = publicApi(child);
      return {
        fields,
        error: node.error,
        touched: node.touched,
        dirty: node.dirty,
        validating: computed(() => node.anyValidating()),
        touch: () => node.touch(),
        validate: () => node.validate(),
      };
    }
    const scalar = node as ScalarNode;
    return {
      value: scalar.value,
      error: scalar.error,
      touched: scalar.touched,
      dirty: scalar.dirty,
      validating: scalar.validating,
      touch: () => scalar.touch(),
      setServerError: (message: string | undefined) => scalar.setError("server", message),
      setAsyncError: (message: string | undefined) => scalar.setError("async", message),
      validate: () => scalar.validate(),
    };
  }

  const values = computed<Partial<T>>(() => (root.readValue() ?? {}) as Partial<T>);

  return {
    fields: rootFields,
    values,
    valid: computed(() => !anyErrors()),
    dirty: computed(() => {
      for (const child of root.children.values()) {
        if (child.dirty()) return true;
      }
      return false;
    }),
    touched: computed(() => root.touched()),
    busy,
    validateAll,
    setValues,
    submit,
    reset,
    applyServerErrors,
    touchAll,
    dispose,
  };
}