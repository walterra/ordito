/**
 * ordito arrow — a minimal, internal FlatBuffers reader (little-endian).
 *
 * Arrow IPC metadata (Schema / Message / RecordBatch) is FlatBuffers
 * serialized. This is the smallest reader ordito needs: a vtable walk per
 * table and typed slot accessors for the field kinds Arrow messages use
 * (scalars, strings, offsets-to-table, vectors — including vectors of
 * fixed-stride structs like `Buffer { offset, length }` and `FieldNode`).
 *
 * Not part of the public API: `src/arrow/ipc.ts` is its only consumer, and
 * it ships only as an implementation detail of {@link arrowTable}.
 *
 * FlatBuffers refresher (all integers little-endian):
 * - a buffer starts with an `uoffset32` (relative) to the root table;
 * - a table starts with an `soffset32`; `vtable = tablePos - soffset`;
 * - a vtable is `u16 vtableSize, u16 tableSize`, then one `i16` voffset per
 *   field slot. A slot is ABSENT (use the field default) when its voffset
 *   lies beyond `vtableSize` or is 0;
 * - an offset field stores `i32 delta` at `tablePos + voffset`; the target
 *   is `(tablePos + voffset) + delta` (vectors and strings work the same).
 */

/** Thrown on FlatBuffers reads that run past the message buffer. */
function boundsError(pos: number, size: number, byteLength: number): Error {
  return new Error(
    `ordito: arrow flatbuffers: read of ${size} byte(s) at offset ${pos} is out of bounds ` +
      `(message is ${byteLength} bytes) — corrupt or truncated FlatBuffers message`,
  );
}

const utf8 = new TextDecoder("utf-8");

/**
 * One FlatBuffers table: slot-indexed accessors over a shared buffer.
 * A "slot" is the field's position in the schema (0-based); absent slots
 * return the field default (0 / 0n / null), matching FlatBuffers semantics.
 */
export class FbTable {
  #dv: DataView;
  #pos: number;

  /** Internal: construct over a DataView at an absolute table position. */
  constructor(dv: DataView, pos: number) {
    this.#dv = dv;
    this.#pos = pos;
  }

  /** Absolute position of this table (diagnostics / nesting). */
  get position(): number {
    return this.#pos;
  }

  #check(pos: number, size: number): void {
    if (pos < 0 || pos + size > this.#dv.byteLength) {
      throw boundsError(pos, size, this.#dv.byteLength);
    }
  }

  #i32At(pos: number): number {
    this.#check(pos, 4);
    return this.#dv.getInt32(pos, true);
  }

  /** The vtable voffset for `slot`, or 0 when the slot is absent. */
  #slot(slot: number): number {
    const vtable = this.#pos - this.#i32At(this.#pos); // tablePos - soffset
    this.#check(vtable, 4);
    const vtableSize = this.#dv.getUint16(vtable, true);
    const o = 4 + 2 * slot;
    if (o + 2 > vtableSize) return 0; // vtable too short: field absent
    this.#check(vtable + o, 2);
    const voffset = this.#dv.getInt16(vtable + o, true);
    return voffset === 0 ? 0 : this.#pos + voffset;
  }

  /** Whether field `slot` is present in this table's vtable. */
  has(slot: number): boolean {
    return this.#slot(slot) !== 0;
  }

  u8(slot: number): number {
    const p = this.#slot(slot);
    if (p === 0) return 0;
    this.#check(p, 1);
    return this.#dv.getUint8(p);
  }

  i16(slot: number): number {
    const p = this.#slot(slot);
    if (p === 0) return 0;
    this.#check(p, 2);
    return this.#dv.getInt16(p, true);
  }

  i32(slot: number): number {
    const p = this.#slot(slot);
    return p === 0 ? 0 : this.#i32At(p);
  }

  i64(slot: number): bigint {
    const p = this.#slot(slot);
    if (p === 0) return 0n;
    this.#check(p, 8);
    return this.#dv.getBigInt64(p, true);
  }

  /** UTF-8 string field, or null when absent. */
  str(slot: number): string | null {
    const p = this.#slot(slot);
    if (p === 0) return null;
    const start = p + this.#i32At(p); // uoffset → { i32 length, bytes }
    const length = this.#i32At(start);
    this.#check(start + 4, length);
    return utf8.decode(new Uint8Array(this.#dv.buffer, this.#dv.byteOffset + start + 4, length));
  }

  /** Offset field resolving to a nested table (also Arrow unions). */
  sub(slot: number): FbTable | null {
    const p = this.#slot(slot);
    if (p === 0) return null;
    return new FbTable(this.#dv, p + this.#i32At(p));
  }

  /** Absolute start of a vector field's header, or -1 when absent. */
  #vector(slot: number): number {
    const p = this.#slot(slot);
    return p === 0 ? -1 : p + this.#i32At(p);
  }

  /** Element count of a vector field (0 when absent). */
  vectorLength(slot: number): number {
    const v = this.#vector(slot);
    return v === -1 ? 0 : this.#i32At(v);
  }

  /** Vector element `index` as a nested table (vector of uoffsets). */
  vectorTable(slot: number, index: number): FbTable {
    const v = this.#vector(slot);
    if (v === -1) throw boundsError(v, 4, this.#dv.byteLength);
    const count = this.#i32At(v);
    if (index < 0 || index >= count) {
      throw new Error(
        `ordito: arrow flatbuffers: vector index ${index} out of range (length ${count})`,
      );
    }
    const p = v + 4 + 4 * index;
    return new FbTable(this.#dv, p + this.#i32At(p));
  }

  /** Vector element `index` as an i32 (vector of scalars). */
  vectorI32(slot: number, index: number): number {
    const v = this.#vector(slot);
    if (v === -1) throw boundsError(v, 4, this.#dv.byteLength);
    const count = this.#i32At(v);
    if (index < 0 || index >= count) {
      throw new Error(
        `ordito: arrow flatbuffers: vector index ${index} out of range (length ${count})`,
      );
    }
    return this.#i32At(v + 4 + 4 * index);
  }

  /**
   * Element `index`, 64-bit word `word` (0 or 1) of a vector of
   * fixed-stride structs (Arrow `Buffer` and `FieldNode` are 2×i64,
   * stride 16).
   */
  vectorStructI64(slot: number, index: number, word: number): bigint {
    const v = this.#vector(slot);
    if (v === -1) throw boundsError(v, 4, this.#dv.byteLength);
    const count = this.#i32At(v);
    if (index < 0 || index >= count) {
      throw new Error(
        `ordito: arrow flatbuffers: vector index ${index} out of range (length ${count})`,
      );
    }
    if (word < 0 || word > 1) {
      throw new Error(`ordito: arrow flatbuffers: struct word ${word} out of range (0..1)`);
    }
    const p = v + 4 + 16 * index + 8 * word;
    this.#check(p, 8);
    return this.#dv.getBigInt64(p, true);
  }
}

/**
 * One FlatBuffers message buffer. Little-endian only — Arrow IPC mandates
 * it (the Schema message separately carries an endianess field).
 */
export class FbBuffer {
  #dv: DataView;

  constructor(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("ordito: arrow flatbuffers: requires a Uint8Array of message bytes");
    }
    this.#dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** The root table (the `uoffset32` at byte 0 resolves it). */
  root(): FbTable {
    return new FbTable(this.#dv, this.#dv.getInt32(0, true));
  }
}