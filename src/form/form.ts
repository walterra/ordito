/**
 * filament/form — schema-native forms on the kernel reactive graph.
 *
 * Every field owns a writable {@link Signal} (two-way binding target), a
 * ranked error channel (client > async > server), `touched`/`dirty`
 * bookkeeping, and an optional async validator. Errors live in three
 * independent signals; the public `error` computed ranks them: client
 * beats async beats server, and each resolved channel clears. One kernel
 * effect per field runs sync validation and kicks the async validator on
 * every settled value change. `dispose()` tears everything down via a
 * kernel {@link effectScope}.
 */

import { computed, signal, untrack, type Computed, type Signal } from "../kernel/signal.ts";
import { effect } from "../kernel/effect.ts";
import { batch } from "../kernel/scheduler.ts";
import { effectScope } from "../kernel/scope.ts";
import type { ObjectSchema } from "./schema.ts";

/** The observable surface of a single form field. */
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
  setServerError(message: string | undefined): void;
  setAsyncError(message: string | undefined): void;
  /** Run the field's sync validators now; resolves to the client error (if any). */
  validate(): Promise<string | undefined>;
}

/** The result of {@link FormApi.submit}. */
export type SubmitResult<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

/** The form's observable surface. */
export interface FormApi<T> {
  readonly fields: { [K in keyof T]: FieldApi<T[K]> };
  readonly values: Computed<Partial<T>>;
  readonly valid: Computed<boolean>;
  readonly dirty: Computed<boolean>;
  readonly touched: Computed<boolean>;
  /** True while a submit is in flight. */
  readonly busy: Computed<boolean>;
  /** Touch-all + sync validate every field + await async validators; true when no errors. */
  validateAll(): Promise<boolean>;
  /** `validateAll`, then fetch `url`; non-2xx JSON `{ errors }` bodies are applied. */
  submit(): Promise<SubmitResult<T>>;
  /** Values back to initial; clears touched, dirty and every error channel. */
  reset(): void;
  applyServerErrors(errors: Record<string, string>): void;
  touchAll(): void;
  /** Dispose the kernel scope: stops every effect and invalidates in-flight async results. */
  dispose(): void;
}

/** Options for {@link createForm}. */
export interface CreateFormOptions<T> {
  url: string;
  method?: string;
  /** Body encoder; defaults to the object of defined values. */
  encode?: (values: T) => unknown;
  /** Injectable fetch (for tests); defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

/** An async field validator: resolves to an error message, or `undefined` when valid. */
export type FieldAsyncValidator<V> = (value: V | undefined) => Promise<string | undefined>;

/** A field's internals: the public API plus channels and hooks it does not expose. */
interface FieldImpl extends FieldApi<unknown> {
  key: string;
  initial: unknown;
  clientError: Signal<string | undefined>;
  asyncError: Signal<string | undefined>;
  serverError: Signal<string | undefined>;
  /** Kick the async validator for the current value; stale runs resolve to `undefined`. */
  kickAsync(): Promise<string | undefined>;
  /** Run the field's own sync checks now; set and return the client error. */
  syncValidate(): string | undefined;
  readonly hasAsyncValidator: boolean;
  /** Re-snapshot the version after a reset. */
  resnapshot(): void;
}

/**
 * `createForm(schema, opts)` — a schema-native form over the kernel graph.
 *
 * Sync validation runs on every settled value change after init (one
 * kernel effect per field, which also clears that field's stale server
 * error); `refine` cross-field rules run in {@link FormApi.validateAll} and
 * are attributed to their field. Presence of required values is checked by
 * `validateAll`'s full parse; the per-change effect skips `undefined`. `dirty` compares the value node's version against a
 * snapshot taken at init and reset, so a changed-then-reverted value stays
 * dirty. All reactive nodes live in a kernel scope; `dispose()` is
 * idempotent and stops every effect.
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
  } = opts;
  type RawValidator = (value: unknown) => Promise<string | undefined>;
  const asyncValidators = (opts.asyncValidators ?? {}) as Record<string, RawValidator | undefined>;

  const scope = effectScope();
  let disposed = false;

  const keys = Object.keys(schema.shape) as Array<keyof T & string>;
  const fields: FieldImpl[] = [];
  const fieldByKey = new Map<string, FieldImpl>();
  const busy = signal(false);
  const fieldApis = {} as { [K in keyof T]: FieldApi<T[K]> };

  /** Snapshot of current values (untracked), for parse/encode. */
  function collect(): T {
    return untrack(() => {
      const out: Record<string, unknown> = {};
      for (const field of fields) out[field.key] = field.value.peek();
      return out as T;
    });
  }

  /** Errors from the ranked channel of every field, keyed by field name. */
  function collectErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const field of fields) {
      const message = field.error();
      if (message !== undefined) out[field.key] = message;
    }
    return out;
  }

  async function validateAll(): Promise<boolean> {
    touchAll();
    // Sync validation: parse everything once so refine rules attribute to
    // their field; the first issue per field wins its client channel.
    const parsed = schema.parse(collect());
    for (const field of fields) field.clientError.set(undefined);
    if (!parsed.ok) {
      for (const issue of parsed.issues) {
        const field = fieldByKey.get(issue.path[0] ?? "");
        if (field !== undefined && field.clientError.peek() === undefined) {
          field.clientError.set(issue.message);
        }
      }
    }
    // Async validators: kick one per validated field and await all of them.
    const jobs: Promise<string | undefined>[] = [];
    for (const field of fields) {
      if (field.hasAsyncValidator) jobs.push(field.kickAsync());
    }
    await Promise.all(jobs);
    return !fields.some((field) => field.error() !== undefined);
  }

  async function submit(): Promise<SubmitResult<T>> {
    if (disposed) return { ok: false, errors: {} };
    busy.set(true);
    try {
      if (!(await validateAll())) {
        return { ok: false, errors: collectErrors() };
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
        const errors: Record<string, string> = {};
        for (const issue of parsed.issues) {
          const key = issue.path[0] ?? "";
          if (errors[key] === undefined) errors[key] = issue.message;
        }
        return { ok: false, errors };
      }
      return { ok: true, data: parsed.value };
    } finally {
      busy.set(false);
    }
  }

  function applyServerErrors(errors: Record<string, string>): void {
    for (const field of fields) field.setServerError(errors[field.key]);
  }

  function touchAll(): void {
    for (const field of fields) field.touched.set(true);
  }

  function reset(): void {
    batch(() => {
      for (const field of fields) {
        field.value.set(field.initial);
        field.touched.set(false);
        field.clientError.set(undefined);
        field.asyncError.set(undefined);
        field.serverError.set(undefined);
        field.resnapshot();
      }
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    scope.dispose();
  }

  function createField(key: keyof T & string): FieldImpl {
    const value = signal<unknown>(undefined);
    const clientError = signal<string | undefined>(undefined);
    const asyncError = signal<string | undefined>(undefined);
    const serverError = signal<string | undefined>(undefined);
    const touched = signal(false);
    const inflight = signal(0);
    const validator = asyncValidators[key];
    const snapshot = signal(value.version);
    let generation = 0;

    const impl: FieldImpl = {
      key,
      initial: undefined,
      value,
      touched,
      error: computed(() => clientError() ?? asyncError() ?? serverError()),
      // Read `value` to register the dependency, then compare versions.
      dirty: computed(() => {
        value();
        return value.version !== snapshot();
      }),
      validating: computed(() => inflight() > 0),
      clientError,
      asyncError,
      serverError,
      setServerError: (message) => serverError.set(message),
      setAsyncError: (message) => asyncError.set(message),
      validate: async () => impl.syncValidate(),
      hasAsyncValidator: validator !== undefined,
      kickAsync() {
        if (validator === undefined) return Promise.resolve(undefined);
        const run = ++generation;
        inflight.set(inflight.peek() + 1);
        return (async () => {
          try {
            const message = await validator(value.peek());
            if (disposed || run !== generation) return undefined;
            asyncError.set(message);
            return message;
          } catch {
            // A throwing validator is treated as no async error.
            if (disposed || run !== generation) return undefined;
            asyncError.set(undefined);
            return undefined;
          } finally {
            inflight.set(Math.max(0, inflight.peek() - 1));
          }
        })();
      },
      syncValidate() {
        if (value.peek() === undefined) {
          // Presence is validateAll's job; a cleared field carries no error.
          clientError.set(undefined);
          return undefined;
        }
        // Full parse so refine rules attributed to THIS field survive the
        // per-change re-validation instead of being clobbered by it.
        const parsed = schema.parse(collect());
        if (parsed.ok) {
          clientError.set(undefined);
          return undefined;
        }
        let message: string | undefined;
        for (const issue of parsed.issues) {
          if (issue.path[0] === key) {
            message = issue.message;
            break;
          }
        }
        clientError.set(message);
        return message;
      },
      resnapshot() {
        snapshot.set(value.version);
      },
    };
    return impl;
  }

  scope.run(() => {
    for (const key of keys) {
      const field = createField(key);
      fields.push(field);
      fieldByKey.set(key, field);
      (fieldApis as Record<string, FieldApi<unknown>>)[key] = field;

      // One kernel effect per field: on every settled value change after
      // init, run sync validation, clear a stale server error, and kick the
      // async validator.
      let firstRun = true;
      effect(() => {
        field.value(); // track
        if (firstRun) {
          firstRun = false;
          return;
        }
        untrack(() => {
          field.serverError.set(undefined);
          field.clientError.set(field.syncValidate());
          void field.kickAsync();
        });
      });
    }
  });

  const values = computed<Partial<T>>(() => {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
      const current = field.value(); // tracked
      if (current !== undefined) out[field.key] = current;
    }
    return out as Partial<T>;
  });

  return {
    fields: fieldApis,
    values,
    valid: computed(() => !fields.some((field) => field.error() !== undefined)),
    dirty: computed(() => fields.some((field) => field.dirty())),
    touched: computed(() => fields.some((field) => field.touched())),
    busy,
    validateAll,
    submit,
    reset,
    applyServerErrors,
    touchAll,
    dispose,
  };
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