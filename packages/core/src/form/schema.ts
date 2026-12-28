/**
 * ordito/form — a minimal, typed schema builder (no zod).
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

/** Brand that marks an array schema at runtime; internal to ordito. */
export const ARRAY_BRAND = Symbol.for("ordito.array") as unknown as "ordito.array";

/** Carries an array schema's item schema; internal to ordito. */
export const ITEM_SCHEMA = Symbol.for("ordito.item") as unknown as "ordito.item";

/**
 * An array schema: validates every item against the item schema, with
 * issues reported at `"0"`, `"1"`, … (relative index segments), refined
 * immutably with {@link ArraySchema.min}/{@link ArraySchema.max}.
 *
 * Array schemas nest inside `object` shapes (`tags: array(string())`) and
 * inside each other's items (`matrix: array(array(number()))`); item issues
 * are prefixed with their parent's keys, so nested paths read like
 * `tags.0` or `notes.2.title`.
 */
export interface ArraySchema<T> extends Schema<T[]> {
  readonly [ARRAY_BRAND]: true;
  /** The schema every item is validated against; internal to ordito. */
  readonly [ITEM_SCHEMA]: Schema<T>;
  /** Require at least `n` items. */
  min(n: number): ArraySchema<T>;
  /** Require at most `n` items. */
  max(n: number): ArraySchema<T>;
  /**
   * Allow `undefined` through untouched; otherwise delegate to this schema.
   *
   * The result keeps the array brand and item schema internally, so
   * `createForm` still builds a real array field (`addItem`/`removeAt`)
   * for `tags: array(...).optional()` — only `parse` differs.
   */
  optional(): Schema<T[] | undefined>;
}

/** True when `schema` was built by {@link array}. */
export function isArraySchema<T>(schema: Schema<unknown>): schema is ArraySchema<T> {
  return typeof schema === "object" && schema !== null && ARRAY_BRAND in schema;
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

/**
 * `array(item)` — an array-valued schema that validates every item against
 * `item`.
 *
 * Issues are non-fail-fast like the rest of the builder: every bad item is
 * reported, keyed by its index segment (`["0"]`, `["1"]`, …). Within an
 * `object` shape these segments join into dotted paths (`tags.0`, and
 * `notes.2.title` for `array(object({ title: string() }))`).
 *
 * ```ts
 * const schema = object({
 *   title: string().min(1),
 *   tags: array(string().min(2)).min(1),
 *   notes: array(object({ title: string().min(1) })),
 * });
 * schema.parse({ title: "hi", tags: ["ok", "x"], notes: [{ title: "a" }] });
 * // { ok: false, issues: [{ path: ["tags", "1"], message: "Must be at least 2 characters" }] }
 * ```
 */
export function array<T>(item: Schema<T>): ArraySchema<T> {
  const build = (min: number | undefined, max: number | undefined): ArraySchema<T> => {
    const parse = (value: unknown): Result<T[]> => {
      const issues: Issue[] = [];
      if (!Array.isArray(value)) {
        return { ok: false, issues: [issue([], "Expected an array")] };
      }
      if (min !== undefined && value.length < min) {
        issues.push(issue([], `Must have at least ${min} items`));
      }
      if (max !== undefined && value.length > max) {
        issues.push(issue([], `Must have at most ${max} items`));
      }
      for (let i = 0; i < value.length; i += 1) {
        const result = item.parse(value[i]);
        if (!result.ok) {
          for (const itemIssue of result.issues) {
            issues.push({ path: [String(i), ...itemIssue.path], message: itemIssue.message });
          }
        }
      }
      return issues.length > 0 ? { ok: false, issues } : { ok: true, value: [...value] as T[] };
    };

    const api = { parse } as ArraySchema<T>;
    Object.defineProperty(api, ARRAY_BRAND, { value: true, enumerable: false });
    Object.defineProperty(api, ITEM_SCHEMA, { value: item, enumerable: false });
    api.min = (n) => build(n, max);
    api.max = (n) => build(min, n);
    api.optional = () => {
      // Keep the array brand and item schema on the optional wrapper, so
      // `createForm`'s `isArraySchema` check still builds an ArrayNode for
      // `array(...).optional()` members (issue #73); only `parse` changes.
      const wrapped = optionalOf(api);
      Object.defineProperty(wrapped, ARRAY_BRAND, { value: true, enumerable: false });
      Object.defineProperty(wrapped, ITEM_SCHEMA, { value: item, enumerable: false });
      return wrapped;
    };
    return api;
  };
  return build(undefined, undefined);
}