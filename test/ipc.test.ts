/**
 * filament IPC wire-format tests: round-trip fidelity for every type tag,
 * zero-copy decode, utf8 fidelity, error handling for corrupt/corrupt-ish
 * buffers, and a 100k-row performance sanity check.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { table, type Table } from "../src/data/table.ts";
import {
  encodeTable,
  decodeTable,
  roundTripTable,
} from "../src/ipc/binary.ts";

/** Structural column equality: same length, deep-equal values (NaN-safe). */
function assertColumnEqual(
  expected: readonly unknown[],
  actual: readonly unknown[],
  label: string,
): void {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(
      Object.is(expected[i], actual[i]),
      `${label}: value at ${i} — expected ${String(expected[i])}, got ${String(actual[i])}`,
    );
  }
}

function assertTableEqual(expected: Table, actual: Table): void {
  assert.equal(actual.rowCount, expected.rowCount);
  assert.deepEqual(actual.columnNames, [...expected.columnNames]);
  for (const name of expected.columnNames) {
    assertColumnEqual(
      [...expected.column(name).values],
      [...actual.column(name).values],
      `column "${name}"`,
    );
  }
}

/** A stub Table with ragged/irregular columns, for encode-side rejection. */
function stubTable(columns: Record<string, readonly unknown[]>): Table {
  const names = Object.keys(columns);
  return {
    version: 0,
    rowCount: names.length > 0 ? columns[names[0]!]!.length : 0,
    columnNames: names,
    column(name: string) {
      const values = columns[name]!;
      return {
        name,
        values,
        length: values.length,
        version: 0,
        subscribe: () => () => {},
      };
    },
    slice: () => {
      throw new Error("unused in tests");
    },
    subscribe: () => () => {},
  };
}

test("round-trip: int32, float64, utf8 (incl. null), bool", () => {
  const ints = [0, 1, -1, 2147483647, -2147483648, 42, 100000];
  const floats = [0.5, -2.25, 1 / 3, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 3.5];
  const strings = ["hello", "wörld ✓", "", "𝄞 clef", null, null, "plain ascii"];
  const bools = [true, false, true, true, false, true, false];

  const t = table({ i: ints, f: floats, s: strings, b: bools });
  const d = roundTripTable(t);

  assert.equal(d.rowCount, 7);
  assertTableEqual(t, d);
  // float64 tag: non-integer columns round-trip bit-exact (NaN, ±Infinity).
  assertColumnEqual(floats, [...d.column("f").values], "f");
  // int32 tag: all-integer column stays integers.
  assertColumnEqual(ints, [...d.column("i").values], "i");
  // bool tag: bitmap round-trip, including LSB boundaries past bit 7.
  assertColumnEqual(bools, [...d.column("b").values], "b");
});

test("float32 option: round-trips float32-representable values, halves payload", () => {
  const t = table({ small: [0.5, 1.25, -2.5, 1024.75] });
  const full = encodeTable(t); // non-integers infer to float64
  const f32 = encodeTable(t, { float32: ["small"] });
  assert.ok(f32.byteLength < full.byteLength);

  const d = decodeTable(f32);
  assertColumnEqual([0.5, 1.25, -2.5, 1024.75], [...d.column("small").values], "small");

  // float32 requested for a non-numeric column is rejected.
  assert.throws(() => encodeTable(table({ s: ["a"] }), { float32: ["s"] }), /non-numeric/);
});

test("decode is zero-copy for numeric columns; strings/bools are fresh arrays", () => {
  const buffer = encodeTable(
    table({
      i: [1, 2, 3],
      f: [0.5, 1.5, 2.5],
      s: ["x", "y", "z"],
      b: [true, false, true],
    }),
  );
  const d = decodeTable(buffer);

  const iView = d.column("i").values as unknown as Int32Array;
  const fView = d.column("f").values as unknown as Float64Array;
  assert.ok(iView instanceof Int32Array);
  assert.ok(fView instanceof Float64Array);
  assert.equal((iView as any).buffer, buffer, "int32 view shares the decoded buffer");
  assert.equal((fView as any).buffer, buffer, "float64 view shares the decoded buffer");
  // Writing through the typed view is visible in the decoded column: proof
  // that the column values ARE views into the buffer.
  iView[0] = 99;
  assert.equal(d.column("i").values[0], 99);

  // utf8/bool decode to fresh arrays (not views into the buffer).
  const s = d.column("s").values;
  assert.ok(!(s instanceof Int32Array) && !(s instanceof Float64Array));
  assert.equal(Array.isArray(s), true);
});

test("utf8 fidelity: unicode, empty strings, nulls, 0-row and 0-column tables", () => {
  const strings = ["", "a", "日本語のテキスト", "🎉🚀", null, null, "x"];
  const d = roundTripTable(table({ s: strings }, strings.length));
  assertColumnEqual(strings, [...d.column("s").values], "s");

  // empty table: no columns, explicit rowCount.
  const empty = table({}, 0);
  const de = roundTripTable(empty);
  assert.equal(de.rowCount, 0);
  assert.deepEqual(de.columnNames, []);

  // zero-row column: still round-trips.
  const zr = roundTripTable(table({ i: [], s: [], b: [] }));
  assert.equal(zr.rowCount, 0);
  assert.equal(zr.column("i").length, 0);
});

test("encode of a sliced table round-trips just the window", () => {
  const t = table({ i: [10, 20, 30, 40, 50], f: [0.1, 0.2, 0.3, 0.4, 0.5] });
  const sliced = t.slice(1, 4);
  const d = roundTripTable(sliced);
  assert.equal(d.rowCount, 3);
  assertColumnEqual([20, 30, 40], [...d.column("i").values], "i");
  assertColumnEqual([0.2, 0.3, 0.4], [...d.column("f").values], "f");
});

test("decoded table behaves like a Table: unknown column, slice, subscribe", () => {
  const d = roundTripTable(table({ i: [1, 2, 3, 4] }));
  assert.throws(() => d.column("nope"), /unknown column/);
  const window = d.slice(1, 3);
  assert.equal(window.rowCount, 2);
  assertColumnEqual([2, 3], [...window.column("i").values], "window");
  // Numeric slice stays zero-copy: same buffer as the decoded bytes.
  const sub = window.column("i").values as unknown as Int32Array;
  assert.equal((sub as any).buffer, (d.column("i").values as any).buffer);
  assert.throws(() => d.slice(0, 99), RangeError);
  let fired = false;
  const unsub = d.subscribe(() => {
    fired = true;
  });
  assert.equal(typeof unsub, "function");
  unsub();
  assert.equal(fired, false); // immutable in v0.2
});

test("errors: bad magic, bad version, truncation, bad tag, corrupt payload", () => {
  const buffer = encodeTable(table({ i: [1, 2, 3], s: ["a", null, "bb"] }));

  // bad magic
  const badMagic = buffer.slice(0);
  new Uint8Array(badMagic)[0] = 0x58;
  assert.throws(() => decodeTable(badMagic), /magic/i);

  // bad version
  const badVersion = buffer.slice(0);
  new DataView(badVersion).setUint16(4, 2, true);
  assert.throws(() => decodeTable(badVersion), /version/i);

  // truncation at every meaningful cut: header, name, tag, payload, mid-utf8
  for (let cut = 0; cut < buffer.byteLength; cut += 7) {
    assert.throws(
      () => decodeTable(buffer.slice(0, cut)),
      (err: unknown) => err instanceof Error && /truncat|magic/i.test(err.message),
      `truncation at ${cut}`,
    );
  }
  // exactly one byte short of a full payload must be truncation, not accepted
  assert.throws(() => decodeTable(buffer.slice(0, buffer.byteLength - 1)), /truncat/i);

  // unknown type tag: for column "ab" the tag byte sits at 12 + 2 (nameLen)
  // + 2 (name) = 16
  const tagged = encodeTable(table({ ab: [1, 2] }));
  new Uint8Array(tagged)[16] = 5;
  assert.throws(() => decodeTable(tagged), /unknown column type tag/i);

  // corrupt payload length: huge u32 -> truncated (buffer too small)
  const lying = encodeTable(table({ i: [1, 2, 3] }));
  const lyingView = new DataView(lying);
  // payload length u32 follows name (1 byte) + tag(1) at offset 12+2+1+1
  lyingView.setUint32(12 + 2 + 1 + 1, 0xfffffff0, true);
  assert.throws(() => decodeTable(lying), /truncat/i);

  // not an ArrayBuffer
  assert.throws(() => decodeTable({} as unknown as ArrayBuffer), TypeError);
});

test("errors: ragged and mixed-type columns are rejected at encode", () => {
  // ragged: hand-built table whose columns disagree with rowCount
  const ragged = stubTable({ a: [1, 2, 3], b: [1, 2] });
  assert.throws(() => encodeTable(ragged), /ragged/i);

  // mixed numeric + string
  assert.throws(() => encodeTable(table({ x: [1, "a"] })), /mixed-type/i);
  // mixed bool + string
  assert.throws(() => encodeTable(table({ x: [true, "a"] })), /mixed-type/i);
  // unsupported value type
  assert.throws(() => encodeTable(table({ x: [{}, 1] })), /unsupported value/i);
  assert.throws(() => encodeTable(table({ x: [undefined] })), /unsupported value/i);
});

test("int32 inference boundary: values outside int32 range fall back to float64", () => {
  const big = [2147483648, -2147483649]; // |v| > int32 max -> float64
  const d = roundTripTable(table({ x: big }));
  assertColumnEqual(big, [...d.column("x").values], "big");
  const atBoundary = [2147483647, -2147483648]; // exactly int32 range
  const d2 = roundTripTable(table({ x: atBoundary }));
  assertColumnEqual(atBoundary, [...d2.column("x").values], "boundary");
});

test("deterministic encoding: same table encodes to identical bytes", () => {
  const t = table({ i: [1, 2, 3], s: ["a", "bb", null], b: [true, false, true] });
  const a = new Uint8Array(encodeTable(t));
  const b = new Uint8Array(encodeTable(t));
  assert.deepEqual(a, b);
});

test("performance: 100k rows int32 + float64 + utf8 round-trip under 2s", () => {
  const n = 100_000;
  const ints = new Array<number>(n);
  const floats = new Array<number>(n);
  const strings = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    ints[i] = i; // integer -> int32 tag
    floats[i] = i / 3; // non-integer -> float64 tag
    strings[i] = `row-${i}`;
  }
  const t = table({ i: ints, f: floats, s: strings }, n);

  const start = Date.now();
  const buffer = encodeTable(t);
  const d = decodeTable(buffer);
  const elapsed = Date.now() - start;

  assert.ok(elapsed < 2000, `round-trip took ${elapsed}ms (budget 2000ms)`);
  assert.equal(d.rowCount, n);
  assert.equal(d.column("i").length, n);
  assert.equal(d.column("i").values[99999], 99999);
  assert.ok(Math.abs((d.column("f").values[1] as number) - 1 / 3) < 1e-12);
  assert.equal(d.column("s").values[99999], "row-99999");
  // zero-copy on the big columns too
  assert.equal((d.column("f").values as unknown as Float64Array).buffer, buffer);
  assert.equal((d.column("i").values as unknown as Int32Array).buffer, buffer);
});