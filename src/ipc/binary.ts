/**
 * filament IPC — a tiny, versioned, zero-copy binary wire format for
 * columnar {@link Table}s.
 *
 * This is the Arrow-shaped transport from the design plan: fixed-width
 * primitive columns ship as raw typed-array bytes, variable-width columns
 * ship as length-prefixed payloads, and the whole message is a single
 * {@link ArrayBuffer} that can be posted across a worker boundary.
 *
 * ## Format (version 1, all integers little-endian)
 *
 * Header — 12 bytes, tightly packed:
 *
 * | offset | size | field                                |
 * |--------|------|--------------------------------------|
 * | 0      | 4    | magic: `0x46 0x49 0x4C 0x4D` ("FILM")|
 * | 4      | 2    | format version (u16) = 1             |
 * | 6      | 4    | rowCount (u32)                       |
 * | 10     | 2    | columnCount (u16)                    |
 *
 * Then, one record per column, written sequentially (no alignment of the
 * metadata itself — only payloads are aligned):
 *
 * | field                  | size   | notes                                    |
 * |------------------------|--------|------------------------------------------|
 * | nameLength             | u16    | UTF-8 byte length of the column name     |
 * | name                   | bytes  | UTF-8, `nameLength` bytes                 |
 * | typeTag                | u8     | see table below                           |
 * | payloadLength          | u32    | payload byte length (excluding padding)   |
 * | payload                | bytes  | starts at the next multiple of 8          |
 * | padding                | 0..7   | zero-filled; pads payload to an 8-byte boundary |
 *
 * Type tags and payloads (n = rowCount):
 *
 * | tag | type          | payload                                                                 |
 * |-----|---------------|-------------------------------------------------------------------------|
 * | 0   | float64       | n * 8 bytes: native `Float64Array` byte order (little-endian on every platform filament targets) |
 * | 1   | int32         | n * 4 bytes: native `Int32Array` byte order                             |
 * | 2   | float32       | n * 4 bytes: native `Float32Array` byte order                           |
 * | 3   | utf8          | per value: u32 UTF-8 byte length (`0xFFFFFFFF` = null) + that many bytes |
 * | 4   | bool bitmap   | ceil(n/8) bytes: bit i (LSB-first) set = value true — Arrow validity semantics |
 *
 * A future Arrow IPC adapter must produce/consume exactly these payloads:
 * tags 0/1/2 map to Arrow `Float64`/`Int32`/`Float32` (little-endian,
 * 8-byte aligned buffers — note Arrow buffers are 64-byte aligned, so an
 * adapter would add/strip trailing padding), tag 3 maps to Arrow `Utf8`
 * except nulls use the 4-byte length slot with sentinel `0xFFFFFFFF`
 * instead of an offset buffer, and tag 4 maps to Arrow `Boolean` with the
 * validity bitmap as the entire buffer (no data bitmap).
 *
 * ## Type selection at encode
 *
 * Each column has exactly one type, inferred per column:
 * - all values `number`, all safe integers in `[-2^31, 2^31 - 1]` → int32
 *   (override to float32 via {@link EncodeOptions.float32});
 * - all values `number` otherwise → float64 (empty columns too);
 * - all values `string` or `null` → utf8;
 * - all values `boolean` → bool.
 * Mixed columns, or columns containing any other value, throw.
 *
 * ## Zero-copy decode
 *
 * {@link decodeTable} allocates ONE {@link ArrayBuffer}, copies every
 * payload into it, and hands back a Table whose numeric column values are
 * typed-array VIEWS into that same buffer:
 * `(table.column("x").values as any).buffer === buffer`. Strings and
 * booleans cannot be zero-copy in JS and decode to fresh arrays. The
 * decoded Table's {@link Table.slice} is also zero-copy for numeric
 * columns (typed-array subarrays share the buffer).
 */

import type { Table, ColumnView } from "../data/table.ts";

/** Magic bytes: "FILM" (0x46 0x49 0x4C 0x4D). */
const MAGIC = [0x46, 0x49, 0x4c, 0x4d] as const;
/** Format version this module writes and accepts. */
const VERSION = 1;
/** Header size in bytes (magic + version + rowCount + columnCount). */
const HEADER_SIZE = 12;

const TAG_FLOAT64 = 0;
const TAG_INT32 = 1;
const TAG_FLOAT32 = 2;
const TAG_UTF8 = 3;
const TAG_BOOL = 4;

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Options for {@link encodeTable}. */
export interface EncodeOptions {
  /** Column names to encode as float32 instead of the inferred type
   *  (float64). Trades precision for half the bytes; only numeric
   *  columns can use it. */
  readonly float32?: readonly string[];
}

type ColumnKind = "float64" | "int32" | "float32" | "utf8" | "bool";

function fail(message: string): never {
  throw new Error(`filament: ${message}`);
}

function align8(offset: number): number {
  return (offset + 7) & ~7;
}

/** Infer (and validate) the single type of a column of n values. */
function classifyColumn(values: readonly unknown[], n: number, name: string): ColumnKind {
  let allNumber = true;
  let allString = true;
  let allBool = true;
  let intOk = true;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (typeof v === "number") {
      allString = false;
      allBool = false;
      if (!Number.isInteger(v) || v < INT32_MIN || v > INT32_MAX) intOk = false;
    } else if (typeof v === "string") {
      allNumber = false;
      allBool = false;
    } else if (v === null) {
      allNumber = false;
      allBool = false;
    } else if (typeof v === "boolean") {
      allNumber = false;
      allString = false;
    } else {
      allNumber = false;
      allString = false;
      allBool = false;
      fail(
        `column "${name}" has an unsupported value at index ${i} ` +
          `(expected number, string, null or boolean, got ${v === undefined ? "undefined" : typeof v})`,
      );
    }
  }
  if (allNumber) return n > 0 && intOk ? "int32" : "float64";
  if (allString) return "utf8";
  if (allBool) return "bool";
  fail(`column "${name}" is mixed-type: every value in a column must share one type`);
}

/** Payload byte length for a column of the given kind. */
function payloadLength(kind: ColumnKind, n: number, utf8Bytes: number): number {
  switch (kind) {
    case "float64":
      return n * 8;
    case "int32":
    case "float32":
      return n * 4;
    case "utf8":
      return n * 4 + utf8Bytes;
    case "bool":
      return Math.ceil(n / 8);
  }
}

interface ColumnPlan {
  readonly name: string;
  readonly length: number;
  readonly kind: ColumnKind;
  readonly nameBytes: Uint8Array;
  /** For utf8: pre-encoded value payloads, in order (nulls become sentinel only). */
  readonly utf8Parts?: readonly Uint8Array[] | undefined;
  readonly utf8ByteTotal: number;
  readonly metaStart: number;
  readonly payloadStart: number;
  readonly payloadLen: number;
}

/**
 * Serialize a Table to a single "filament IPC" ArrayBuffer.
 * See the module JSDoc for the exact wire format.
 *
 * @throws if any column is mixed-type, holds unsupported values, or its
 *   length disagrees with the table's rowCount.
 */
export function encodeTable(t: Table, options?: EncodeOptions): ArrayBuffer {
  if (t === null || typeof t !== "object") {
    throw new TypeError("filament: encodeTable() requires a Table");
  }
  const float32Names = new Set(options?.float32 ?? []);
  const names = t.columnNames;

  // ---- pass 1: classify + size ------------------------------------------------
  const plans: ColumnPlan[] = [];
  let offset = HEADER_SIZE;
  for (const name of names) {
    const col = t.column(name);
    const n = col.length;
    if (n !== t.rowCount) {
      fail(
        `ragged table — column "${name}" has ${n} rows, expected ${t.rowCount}`,
      );
    }
    const values = col.values;
    let kind = classifyColumn(values, n, name);
    if (float32Names.has(name)) {
      if (kind !== "int32" && kind !== "float64") {
        fail(`float32 encoding requested for non-numeric column "${name}"`);
      }
      kind = "float32";
    }
    const nameBytes = textEncoder.encode(name);
    if (nameBytes.length > 0xffff) {
      fail(`column name exceeds the 65535-byte limit: "${name}"`);
    }
    let utf8Parts: Uint8Array[] | undefined;
    let utf8ByteTotal = 0;
    if (kind === "utf8") {
      utf8Parts = [];
      for (let i = 0; i < n; i++) {
        const v = values[i];
        if (v === null) continue; // sentinel only, no bytes
        const bytes = textEncoder.encode(v as string);
        utf8Parts.push(bytes);
        utf8ByteTotal += bytes.length;
      }
    }
    const metaStart = offset;
    const payloadStart = align8(metaStart + 2 + nameBytes.length + 1 + 4);
    const payloadLen = payloadLength(kind, n, utf8ByteTotal);
    offset = payloadStart + payloadLen;
    plans.push({
      name,
      length: n,
      kind,
      nameBytes,
      utf8Parts,
      utf8ByteTotal,
      metaStart,
      payloadStart,
      payloadLen,
    });
  }

  // ---- pass 2: write ----------------------------------------------------------
  const out = new ArrayBuffer(offset);
  const bytes = new Uint8Array(out);
  const view = new DataView(out);
  bytes.set(MAGIC);
  view.setUint16(4, VERSION, true);
  view.setUint32(6, t.rowCount, true);
  view.setUint16(10, names.length, true);

  for (const plan of plans) {
    view.setUint16(plan.metaStart, plan.nameBytes.length, true);
    new Uint8Array(out, plan.metaStart + 2, plan.nameBytes.length).set(plan.nameBytes);
    view.setUint8(plan.metaStart + 2 + plan.nameBytes.length, tagOf(plan.kind));
    view.setUint32(plan.metaStart + 2 + plan.nameBytes.length + 1, plan.payloadLen, true);
    // Padding is left as the buffer's zero initialization (deterministic).

    const { payloadStart, payloadLen, kind, length } = plan;
    if (kind === "float64") {
      const arr = new Float64Array(out, payloadStart, length);
      const values = t.column(plan.name).values;
      for (let i = 0; i < length; i++) arr[i] = values[i] as number;
    } else if (kind === "int32" || kind === "float32") {
      const arr =
        kind === "int32"
          ? new Int32Array(out, payloadStart, length)
          : new Float32Array(out, payloadStart, length);
      const values = t.column(plan.name).values;
      for (let i = 0; i < length; i++) arr[i] = values[i] as number;
    } else if (kind === "utf8") {
      let pos = payloadStart;
      const parts = plan.utf8Parts!;
      let partIndex = 0;
      for (let i = 0; i < length; i++) {
        const v = t.column(plan.name).values[i];
        if (v === null) {
          view.setUint32(pos, 0xffffffff, true);
          pos += 4;
        } else {
          const bytes = parts[partIndex++]!;
          view.setUint32(pos, bytes.length, true);
          pos += 4;
          new Uint8Array(out, pos, bytes.length).set(bytes);
          pos += bytes.length;
        }
      }
      if (pos !== payloadStart + payloadLen) fail("internal: utf8 payload size mismatch");
    } else {
      // bool bitmap, LSB-first; out is zero-initialized so false bits stay 0.
      const values = t.column(plan.name).values;
      for (let i = 0; i < length; i++) {
        if (values[i]) bytes[payloadStart + (i >> 3)]! |= 1 << (i & 7);
      }
    }
  }
  return out;
}

function tagOf(kind: ColumnKind): number {
  switch (kind) {
    case "float64":
      return TAG_FLOAT64;
    case "int32":
      return TAG_INT32;
    case "float32":
      return TAG_FLOAT32;
    case "utf8":
      return TAG_UTF8;
    case "bool":
      return TAG_BOOL;
  }
}

interface DecodedColumn {
  readonly name: string;
  /** Plain array (utf8/bool) or typed-array view into the decoded buffer. */
  readonly values: unknown;
  readonly length: number;
}

/** Build a Table over decoded columns (numeric values are typed-array views
 *  into the decoded buffer; slices of numeric columns stay zero-copy). */
function makeDecodedTable(
  columns: readonly DecodedColumn[],
  rowCount: number,
): Table {
  const byName = new Map<string, DecodedColumn>();
  for (const col of columns) byName.set(col.name, col);
  const views = new Map<string, ColumnView>();
  const listeners = new Set<() => void>();

  const build = (
    pick: (col: DecodedColumn) => DecodedColumn,
    rowCountInner: number,
  ): Table => {
    const self: Table = {
      version: 0,
      rowCount: rowCountInner,
      columnNames: columns.map((c) => c.name),
      column(name: string): ColumnView {
        const col = byName.get(name);
        if (col === undefined) {
          throw new Error(
            `filament: unknown column "${name}" (table has: ${
              columns.map((c) => c.name).join(", ") || "none"
            })`,
          );
        }
        let view = views.get(name);
        if (view === undefined) {
          const chosen = pick(col);
          view = {
            name,
            values: chosen.values as readonly unknown[],
            length: chosen.length,
            version: 0,
            subscribe(listener: () => void): () => void {
              // Immutable tables in v0.2: never fires; wired for the adapter.
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
          };
          views.set(name, view);
        }
        return view;
      },
      slice(start: number, end?: number): Table {
        const stop = end === undefined ? rowCountInner : end;
        if (!Number.isInteger(start) || start < 0) {
          throw new RangeError(
            `filament: slice start must be a non-negative integer (got ${start})`,
          );
        }
        if (!Number.isInteger(stop) || stop < 0 || stop > rowCountInner) {
          throw new RangeError(
            `filament: slice end must be an integer in 0..${rowCountInner} (got ${stop})`,
          );
        }
        if (start > stop) {
          throw new RangeError(`filament: slice start (${start}) must not exceed end (${stop})`);
        }
        if (start === 0 && stop === rowCountInner) return self;
        return build(
          (col) => {
            const v = col.values;
            return ArrayBuffer.isView(v)
              ? {
                  name: col.name,
                  // Zero-copy window: subarray shares the decoded buffer.
                  values: (v as unknown as Int32Array).subarray(start, stop) as unknown,
                  length: stop - start,
                }
              : {
                  name: col.name,
                  values: (v as unknown[]).slice(start, stop),
                  length: stop - start,
                };
          },
          stop - start,
        );
      },
      subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    return self;
  };

  return build((col) => col, rowCount);
}

/**
 * Decode a "filament IPC" buffer WITHOUT copying numeric columns: the
 * returned Table's float64/int32/float32 column values are typed-array
 * views into the given `buffer` (their `.buffer` IS the buffer). utf8 and
 * bool columns decode to fresh JS arrays (strings/booleans are not
 * zero-copy in JS).
 *
 * @throws if the magic, version, type tags or lengths are invalid, or the
 *   buffer is truncated.
 */
export function decodeTable(buffer: ArrayBuffer): Table {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new TypeError("filament: decodeTable() requires an ArrayBuffer");
  }
  const byteLength = buffer.byteLength;
  const view = new DataView(buffer);
  const bytes2 = new Uint8Array(buffer);

  if (byteLength < HEADER_SIZE) {
    fail("truncated: buffer is smaller than the 12-byte IPC header");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes2[i] !== MAGIC[i]) {
      fail("bad magic: not a filament IPC buffer (expected \"FILM\")");
    }
  }
  const version = view.getUint16(4, true);
  if (version !== VERSION) {
    fail(`unsupported format version ${version} (this build writes version ${VERSION})`);
  }
  const rowCount = view.getUint32(6, true);
  const columnCount = view.getUint16(10, true);

  let pos = HEADER_SIZE;
  const read = (count: number, what: string): void => {
    if (pos + count > byteLength) {
      fail(`truncated: buffer ended while reading ${what} (need ${count} more bytes at ${pos})`);
    }
  };

  const columns: DecodedColumn[] = [];
  const seen = new Set<string>();
  for (let c = 0; c < columnCount; c++) {
    read(2, "column name length");
    const nameLen = view.getUint16(pos, true);
    pos += 2;
    read(nameLen, `column name ("${c}")`);
    const name = textDecoder.decode(new Uint8Array(buffer, pos, nameLen));
    pos += nameLen;
    if (seen.has(name)) fail(`duplicate column name "${name}" in IPC buffer`);
    seen.add(name);

    read(1, "type tag");
    const tag = bytes2[pos];
    pos += 1;
    if (tag === undefined || tag > TAG_BOOL) {
      fail(`unknown column type tag ${tag ?? "(missing)"} for column "${name}"`);
    }
    read(4, "payload length");
    const payloadLen = view.getUint32(pos, true);
    pos += 4;
    // Payloads start 8-byte aligned (padding between is zero-filled).
    pos = align8(pos);
    const payloadStart = pos;
    read(payloadLen, `payload of column "${name}"`);
    pos += payloadLen;

    const expectedMin =
      tag === TAG_FLOAT64
        ? rowCount * 8
        : tag === TAG_INT32 || tag === TAG_FLOAT32
          ? rowCount * 4
          : tag === TAG_BOOL
            ? Math.ceil(rowCount / 8)
            : rowCount * 4;
    if (payloadLen < expectedMin) {
      fail(
        `corrupt: payload of column "${name}" is ${payloadLen} bytes, ` +
          `needs at least ${expectedMin} for ${rowCount} rows`,
      );
    }

    let values: unknown;
    if (tag === TAG_FLOAT64) {
      values = new Float64Array(buffer, payloadStart, rowCount);
    } else if (tag === TAG_INT32) {
      values = new Int32Array(buffer, payloadStart, rowCount);
    } else if (tag === TAG_FLOAT32) {
      values = new Float32Array(buffer, payloadStart, rowCount);
    } else if (tag === TAG_BOOL) {
      const out = new Array<boolean>(rowCount);
      for (let i = 0; i < rowCount; i++) {
        out[i] = ((bytes2[payloadStart + (i >> 3)] as number) & (1 << (i & 7))) !== 0;
      }
      values = out;
    } else {
      const out = new Array<string | null>(rowCount);
      let p = payloadStart;
      for (let i = 0; i < rowCount; i++) {
        if (p + 4 > payloadStart + payloadLen) {
          fail(`truncated: utf8 payload of column "${name}" ended at value ${i}`);
        }
        const len = view.getUint32(p, true);
        p += 4;
        if (len === 0xffffffff) {
          out[i] = null;
        } else {
          if (p + len > payloadStart + payloadLen) {
            fail(`truncated: utf8 value ${i} of column "${name}" runs past the payload`);
          }
          out[i] = textDecoder.decode(new Uint8Array(buffer, p, len));
          p += len;
        }
      }
      values = out;
    }
    columns.push({ name, values, length: rowCount });
  }
  return makeDecodedTable(columns, rowCount);
}

/**
 * Round-trip helper: encode a Table to bytes and decode it back. Useful in
 * tests and adapter checks; equality of round-tripped columns is structural
 * (same length, deep-equal values), never identity.
 */
export function roundTripTable(t: Table, options?: EncodeOptions): Table {
  return decodeTable(encodeTable(t, options));
}