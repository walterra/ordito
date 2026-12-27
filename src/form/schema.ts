/**
 * filament/form — a minimal, typed schema builder (no zod).
 *
 * Schemas are immutable: every builder method (`min`, `email`, `refine`, …)
 * returns a fresh instance, so derived schemas never share mutable state
 * with their base. `parse` is non-fail-fast: it reports ALL issues.
 */

/** A single validation failure, with the path to the offending value. */
export interface Issue {
  path: string[];
  message: string;
}

/** The result of parsing: every issue, or the parsed (and coerced-as-is) value. */
export type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

/** Parses `unknown` into `T`, collecting every issue instead of failing fast. */
export interface Schema<T> {
  parse(value: unknown): Result<T>;
}

/** A string schema with `min`/`max` length and `email` rules. */
export interface StringSchema extends Schema<string> {
  min(n: number): StringSchema;
  max(n: number): StringSchema;
  email(): StringSchema;
  optional(): Schema<string | undefined>;
}

/** A number schema with `min`/`max` rules. */
export interface NumberSchema extends Schema<number> {
  min(n: number): NumberSchema;
  max(n: number): NumberSchema;
  optional(): Schema<number | undefined>;
}

/** A boolean schema. */
export interface BooleanSchema extends Schema<boolean> {
  optional(): Schema<boolean | undefined>;
}

/** An object schema over a fixed shape, with cross-field `refine` rules. */
export interface ObjectSchema<T> extends Schema<T> {
  shape: { [K in keyof T]: Schema<T[K]> };
  /** Add a cross-field rule, attributed to the field named by `name`. */
  refine(name: keyof T & string, fn: (values: T) => string | undefined): ObjectSchema<T>;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Rule = (value: unknown, path: string[]) => Issue[];

function issue(path: string[], message: string): Issue {
  return { path, message };
}

/** Assemble a {@link Schema} from an immutable list of rules. */
function makeSchema<T>(rules: readonly Rule[]): Schema<T> {
  const parse = (value: unknown): Result<T> => {
    const issues: Issue[] = [];
    for (const rule of rules) issues.push(...rule(value, []));
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value: value as T };
  };
  return { parse };
}

/** Allow `undefined` through untouched; otherwise delegate to `inner`. */
function optionalOf<T>(inner: Schema<T>): Schema<T | undefined> {
  return {
    parse: (value) => (value === undefined ? { ok: true, value: undefined } : inner.parse(value)),
  };
}

interface StringChecks {
  min: number | undefined;
  max: number | undefined;
  email: boolean;
}

/**
 * `string()` — a required string, refined immutably with
 * {@link StringSchema.min}, {@link StringSchema.max} and {@link StringSchema.email}.
 */
export function string(): StringSchema {
  const build = (checks: StringChecks): StringSchema => {
    const rules: Rule[] = [
      (value, path) => (typeof value === "string" ? [] : [issue(path, "Expected a string")]),
      (value, path) => {
        if (typeof value !== "string") return [];
        const issues: Issue[] = [];
        if (checks.min !== undefined && value.length < checks.min) {
          issues.push(issue(path, `Must be at least ${checks.min} characters`));
        }
        if (checks.max !== undefined && value.length > checks.max) {
          issues.push(issue(path, `Must be at most ${checks.max} characters`));
        }
        if (checks.email && !EMAIL.test(value)) {
          issues.push(issue(path, "Must be a valid email"));
        }
        return issues;
      },
    ];
    const base = makeSchema<string>(rules);
    const derive = (next: StringChecks): StringSchema => build(next);
    return {
      ...base,
      min: (n) => derive({ ...checks, min: n }),
      max: (n) => derive({ ...checks, max: n }),
      email: () => derive({ ...checks, email: true }),
      optional: () => optionalOf(base),
    };
  };
  return build({ min: undefined, max: undefined, email: false });
}

/**
 * `number()` — a required, finite number, refined immutably with
 * {@link NumberSchema.min} and {@link NumberSchema.max}.
 */
export function number(): NumberSchema {
  const build = (min: number | undefined, max: number | undefined): NumberSchema => {
    const rules: Rule[] = [
      (value, path) =>
        typeof value === "number" && Number.isFinite(value)
          ? []
          : [issue(path, "Expected a number")],
      (value, path) => {
        if (typeof value !== "number" || !Number.isFinite(value)) return [];
        const issues: Issue[] = [];
        if (min !== undefined && value < min) issues.push(issue(path, `Must be at least ${min}`));
        if (max !== undefined && value > max) issues.push(issue(path, `Must be at most ${max}`));
        return issues;
      },
    ];
    const base = makeSchema<number>(rules);
    return {
      ...base,
      min: (n) => build(n, max),
      max: (n) => build(min, n),
      optional: () => optionalOf(base),
    };
  };
  return build(undefined, undefined);
}

/** `boolean()` — a required boolean. */
export function boolean(): BooleanSchema {
  const base = makeSchema<boolean>([
    (value, path) => (typeof value === "boolean" ? [] : [issue(path, "Expected a boolean")]),
  ]);
  return { ...base, optional: () => optionalOf(base) };
}

interface Refine<T> {
  name: keyof T & string;
  fn: (values: T) => string | undefined;
}

function objectSchema<T>(
  shape: { [K in keyof T]: Schema<T[K]> },
  refines: readonly Refine<T>[],
): ObjectSchema<T> {
  const keys = Object.keys(shape) as Array<keyof T & string>;

  const parse = (value: unknown): Result<T> => {
    const issues: Issue[] = [];
    const record: Record<string, unknown> =
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    const parsed: Record<string, unknown> = {};
    let fieldsOk = true;
    for (const key of keys) {
      const result = shape[key].parse(record[key]);
      if (result.ok) {
        parsed[key] = result.value;
      } else {
        fieldsOk = false;
        for (const fieldIssue of result.issues) {
          issues.push({ path: [key, ...fieldIssue.path], message: fieldIssue.message });
        }
      }
    }
    // Refines need valid values, so they only run when every field parsed.
    if (fieldsOk) {
      for (const refine of refines) {
        const message = refine.fn(parsed as T);
        if (message !== undefined) issues.push(issue([refine.name], message));
      }
    }
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value: parsed as T };
  };

  const api = { parse } as ObjectSchema<T>;
  Object.defineProperty(api, "shape", { value: shape, enumerable: true });
  api.refine = (name, fn) => objectSchema(shape, [...refines, { name, fn }]);
  return api;
}

/** `object(shape)` — an object schema over a fixed shape, with immutable `refine`. */
export function object<T>(shape: { [K in keyof T]: Schema<T[K]> }): ObjectSchema<T> {
  return objectSchema(shape, []);
}