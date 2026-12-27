/**
 * filament data — lazy query plans over tables, executed by a first-party
 * columnar engine.
 *
 * Plans compose lazily: every combinator returns a NEW immutable Query and
 * nothing executes until {@link Query.run} or {@link Query.window}. The
 * engine runs a columnar pipeline over the source table's borrowed arrays:
 * filter -> select -> sort -> limit -> aggregate, applied in the order the
 * combinators were chained (a predicate chained after `select` sees the
 * projected row; before `select`, the source row).
 *
 * Short-circuit semantics (v0.2): for plans without a sort or an aggregate
 * — the where/select/limit case — {@link Query.window} iterates row-wise
 * and stops as soon as the window's end has been reached (rows before the
 * start are skipped without being kept), so a predicate is never called
 * past the window. Sort and aggregate must see every upstream row, so a
 * window over those materializes first and slices the result; that is
 * inherent, not lazy. `run()` always materializes the full result.
 *
 * Kernel-free by design: results compose with reactive state by swapping
 * whole tables through signals (see test/query.test.ts).
 */
import { table, type Table } from "./table.ts";

/** A materialized row: field name -> value. */
type Row = Record<string, unknown>;

/** One aggregation step. */
type AggregateOp = "count" | "sum" | "avg" | "min" | "max";

/** A pipeline step, applied in chain order. */
type Step =
  | { readonly kind: "filter"; readonly predicate: (row: Row) => boolean }
  | { readonly kind: "select"; readonly names: readonly string[] }
  | { readonly kind: "sort"; readonly key: string; readonly direction: "asc" | "desc" }
  | { readonly kind: "limit"; readonly n: number }
  | { readonly kind: "aggregate"; readonly op: AggregateOp; readonly column: string; readonly as: string };

/** Row-wise steps the engine can stream without materializing. */
function isRowwise(
  step: Step,
): step is Extract<Step, { kind: "filter" } | { kind: "select" } | { kind: "limit" }> {
  return step.kind === "filter" || step.kind === "select" || step.kind === "limit";
}

/** The engine's structural view of a plan; `query()` casts this to Query<T>. */
interface PlanImpl {
  where(predicate: (row: Row) => boolean): PlanImpl;
  select(...names: string[]): PlanImpl;
  orderBy(key: string, direction?: "asc" | "desc"): PlanImpl;
  limit(n: number): PlanImpl;
  aggregate(op: AggregateOp, column: string, as?: string): PlanImpl;
  run(): Table;
  window(start: number, end?: number): Table;
}

/** A lazy query plan over a Table. See module docs for evaluation rules. */
export interface Query<T = Record<string, unknown>> {
  /** Keep only rows the predicate accepts. Runs before later `select`s see
   *  their projection; a predicate chained after `select` sees the
   *  projected row. */
  where(predicate: (row: T) => boolean): Query<T>;
  /** Project the row to the named columns (empty or duplicate names throw). */
  select<K extends keyof T & string>(...names: K[]): Query<Pick<T, K>>;
  /** Order rows by a column. `undefined` values sort last; `<`/`>` decide
   *  the rest (numbers numeric, strings lexicographic). Default "asc". */
  orderBy(key: keyof T & string, direction?: "asc" | "desc"): Query<T>;
  /** Keep at most `n` rows (counted after everything chained before it). */
  limit(n: number): Query<T>;
  /** Reduce the stream to a single row: `count` counts rows (the column is
   *  only validated); the others fold a numeric column (`sum` of an empty
   *  set is 0; `avg`/`min`/`max` of an empty set are NaN). The result is
   *  attributed to `as` (default: the op name). */
  aggregate(
    op: "count" | "sum" | "avg" | "min" | "max",
    column: keyof T & string,
    as?: string,
  ): Query<Record<string, number>>;
  /** Execute now, returning a columnar Table (rows as columns). */
  run(): Table;
  /** Execute over a row window WITHOUT materializing the rest: slice the
   *  plan's rows. Short-circuits row-wise plans (see module docs). */
  window(start: number, end?: number): Table;
}

/** Compare two rows by `key`; undefined sorts last, ties compare equal. */
function comparator(key: string, direction: "asc" | "desc") {
  const sign = direction === "desc" ? -1 : 1;
  return (a: Row, b: Row): number => {
    const x = a[key];
    const y = b[key];
    if (x === y) return 0;
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    return (x as number) < (y as number) ? -sign : sign;
  };
}

/** Reduce an iterable of rows to the single aggregate row, streamed. */
function aggregateRow(
  op: AggregateOp,
  column: string,
  as: string,
  rows: Iterable<Row>,
): Row {
  let n = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  if (op !== "count") {
    for (const row of rows) {
      const raw = row[column];
      const value = typeof raw === "number" ? raw : Number(raw);
      sum += value;
      if (value < min) min = value;
      if (value > max) max = value;
      n += 1;
    }
  } else {
    for (const _row of rows) n += 1;
  }
  const value =
    op === "count"
      ? n
      : op === "sum"
        ? sum
        : op === "avg"
          ? n === 0
            ? Number.NaN
            : sum / n
          : n === 0
            ? Number.NaN
            : op === "min"
              ? min
              : max;
  return { [as]: value };
}

/** Transpose materialized rows into the column record a Table wants. */
function tableFromRows(rows: Row[], columns: readonly string[]): Table {
  const record: Record<string, unknown[]> = {};
  for (const name of columns) record[name] = [];
  for (const row of rows) {
    for (const name of columns) record[name]!.push(row[name]);
  }
  return table(record, rows.length);
}

/** Apply the trailing row-wise steps to an already-materialized segment. */
function applyRowwise(rows: Row[], steps: readonly Step[]): Row[] {
  let result = rows;
  for (const step of steps) {
    if (step.kind === "filter") {
      result = result.filter(step.predicate);
    } else if (step.kind === "select") {
      const names = step.names;
      result = result.map((row) => {
        const projected: Row = {};
        for (const name of names) projected[name] = row[name];
        return projected;
      });
    } else if (step.kind === "limit") {
      result = result.slice(0, step.n);
    }
  }
  return result;
}

/**
 * Create a lazy query plan over `source`. Nothing executes until `run()`
 * or `window()`; combinators return new plans.
 */
export function query<T extends Record<string, unknown>>(source: Table): Query<T> {
  if (source === null || typeof source !== "object") {
    throw new TypeError("filament: query() requires a Table");
  }
  /** Borrowed columns, resolved once from the source handle. */
  const columns = source.columnNames;
  const columnArrays = new Map<string, readonly unknown[]>(
    columns.map((name) => [name, source.column(name).values]),
  );
  const rowCount = source.rowCount;

  /** Build the plan implementation for a step list and output shape. */
  function createPlan(
    steps: readonly Step[],
    shape: readonly string[],
  ): PlanImpl {
    // A plan with sort/aggregate must see every upstream row; only pure
    // row-wise plans can short-circuit a window.
    const streamable = steps.every(isRowwise);

    /**
     * Iterate source rows, applying the row-wise steps `steps[from..to)` in
     * order. Of the rows the plan emits, `skip` leading ones are dropped
     * and at most `cap` are yielded — iteration stops the moment `cap` rows
     * have been emitted, which is what makes window() short-circuit.
     */
    function* iterate(
      from: number,
      to: number,
      skip: number,
      cap: number,
    ): Generator<Row> {
      let emitted = 0;
      let kept = 0;
      outer: for (let i = 0; i < rowCount; i += 1) {
        // Check the cap BEFORE touching the row: a windowed plan must not
        // run a single predicate past its end.
        if (kept >= cap) break;
        let row: Row = {};
        for (const name of columns) {
          row[name] = columnArrays.get(name)![i];
        }
        for (let s = from; s < to; s += 1) {
          const step = steps[s]!;
          if (step.kind === "filter") {
            if (!step.predicate(row)) continue outer;
          } else if (step.kind === "select") {
            const projected: Row = {};
            for (const name of step.names) projected[name] = row[name];
            row = projected;
          } else if (step.kind === "limit") {
            if (emitted >= step.n) break outer;
          }
        }
        if (kept < skip) {
          kept += 1;
          emitted += 1;
          continue;
        }
        yield row;
        kept += 1;
        emitted += 1;
      }
    }

    /** Execute the plan. `window` bounds the final rows; streamable plans
     *  apply it inside iteration (short-circuit), materialized ones after. */
    function execute(window: { start: number; end: number } | null): Row[] {
      const skip = window !== null ? window.start : 0;
      const cap = window !== null && streamable ? window.end : Number.POSITIVE_INFINITY;
      let materialized: Row[] | null = null;
      let boundary = 0;

      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i]!;
        if (isRowwise(step)) continue;
        if (step.kind === "sort") {
          const rows: Row[] =
            materialized ?? [...iterate(boundary, i, 0, Number.POSITIVE_INFINITY)];
          rows.sort(comparator(step.key, step.direction));
          materialized = rows;
        } else {
          // Aggregate streams: rows are never materialized when no sort
          // precedes it.
          const rows: Iterable<Row> =
            materialized ?? iterate(boundary, i, 0, Number.POSITIVE_INFINITY);
          materialized = [aggregateRow(step.op, step.column, step.as, rows)];
        }
        boundary = i + 1;
      }

      if (materialized !== null) {
        const result = applyRowwise(materialized, steps.slice(boundary));
        return window !== null ? result.slice(window.start, window.end) : result;
      }
      return [...iterate(0, steps.length, skip, cap)];
    }

    /** Validate a column name against the current plan shape. */
    const check = (name: string, what: string): void => {
      if (!shape.includes(name)) {
        throw new Error(
          `filament: ${what} — unknown column "${name}" (plan has: ${shape.join(", ") || "none"})`,
        );
      }
    };

    /** Copy-on-write combinator: a new plan, never a mutation. */
    const derive = (
      step: Step,
      nextShape: readonly string[],
    ): PlanImpl => createPlan(steps.concat(step), nextShape);

    const plan: PlanImpl = {
      where(predicate: (row: Row) => boolean) {
        return derive(
          { kind: "filter", predicate: predicate as (row: Row) => boolean },
          shape,
        );
      },
      select(...names: string[]) {
        if (names.length === 0) {
          throw new Error("filament: select() requires at least one column name");
        }
        for (const name of names) check(name, `select("${name}")`);
        if (new Set(names).size !== names.length) {
          throw new Error("filament: select() received duplicate column names");
        }
        return derive({ kind: "select", names: [...names] }, [...names]);
      },
      orderBy(key: string, direction: "asc" | "desc" = "asc") {
        check(key, `orderBy("${key}")`);
        if (direction !== "asc" && direction !== "desc") {
          throw new Error(
            `filament: orderBy direction must be "asc" or "desc" (got ${String(direction)})`,
          );
        }
        return derive({ kind: "sort", key, direction }, shape);
      },
      limit(n: number) {
        if (!Number.isInteger(n) || n < 0) {
          throw new RangeError(
            `filament: limit() requires a non-negative integer (got ${String(n)})`,
          );
        }
        return derive({ kind: "limit", n }, shape);
      },
      aggregate(op: AggregateOp, column: string, as?: string) {
        check(column, `aggregate("${op}")`);
        const asName = as ?? op;
        return derive({ kind: "aggregate", op, column, as: asName }, [asName]);
      },
      run(): Table {
        return tableFromRows(execute(null), shape);
      },
      window(start: number, end?: number): Table {
        if (!Number.isInteger(start) || start < 0) {
          throw new RangeError(
            `filament: window start must be a non-negative integer (got ${String(start)})`,
          );
        }
        if (end !== undefined && (!Number.isInteger(end) || end < start)) {
          throw new RangeError(
            `filament: window end must be an integer > start (got ${String(end)})`,
          );
        }
        return tableFromRows(
          execute({ start, end: end === undefined ? Number.POSITIVE_INFINITY : end }),
          shape,
        );
      },
    };
    return plan;
  }

  return createPlan([], columns) as unknown as Query<T>;
}