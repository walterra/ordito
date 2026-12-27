/**
 * ordito arrow — first-party Arrow IPC **stream** reader.
 *
 * Decode an Arrow IPC **stream** (little-endian; the format arrow writers
 * produce with stream/batch framing) into an ordito {@link Table}.
 * Zero-copy where possible: numeric column values are typed-array views
 * into the input buffer. Supported types: bool (validity bitmaps),
 * int8/16/32/64, uint8/16/32/64, float32/64, utf8 (offsets+data → fresh
 * string arrays). Multiple record batches append rows into one table.
 * Nulls: validity bitmap honored — null slots become undefined (numeric)
 * / null (utf8, bool).
 *
 * ## Dictionaries
 *
 * Dictionary-encoded fields (utf8 or numeric values, int8/16/32 indices)
 * are decoded into MATERIALIZED columns: every record batch's codes are
 * resolved through the current dictionary batch into fresh JS arrays. JS
 * has no zero-copy representation for decoded strings, and index lookups
 * cannot alias the dictionary buffer for numerics either, so dictionary
 * columns are never typed-array views — they materialize, by design.
 * Arrow IPC streams repeat dictionary batch messages (one per record
 * batch); each is applied as it arrives (replacing the column's current
 * dictionary, or appending on delta batches), so codes always resolve
 * against the dictionary in force when their record batch is read. The
 * `isOrdered` flag is accepted (ordered and unordered dictionaries both
 * decode identically — order is not ordito's business).
 *
 * ## Framing
 *
 * The stream begins with the 8-byte magic `ARROW1\0\0`, then a series of
 * framed messages: `0xFFFFFFFF` continuation marker + `i32` metadata
 * length + FlatBuffers metadata, padded to an 8-byte boundary, followed by
 * `bodyLength` bytes of column data. A continuation marker with length 0
 * ends the stream (Arrow end-of-stream). Only little-endian streams are
 * accepted — the Schema message carries an endianess field, and Big is
 * rejected.
 *
 * ## Zero-copy
 *
 * A single-batch numeric column with no nulls is a typed-array view whose
 * `.buffer` IS the input's buffer (`column("x").values.buffer ===
 * input.buffer`); misaligned buffers are copied as a defensive fallback.
 * Columns with nulls materialize fresh arrays (a typed array cannot hold
 * `undefined`), and multi-batch streams must merge pieces, so their
 * columns are fresh arrays. utf8 and bool always decode to fresh arrays.
 * int64/uint64 values surface as `bigint` (BigInt64Array/BigUint64Array).
 *
 * ## Buffer layout heuristic
 *
 * Per field, buffers are consumed in order: a leading ZERO-LENGTH buffer
 * is skipped (arrow writers emit an empty validity placeholder for
 * nullable columns with no nulls), then — when the field's null count is
 * greater than zero — a validity bitmap, then the values (utf8: offsets +
 * data). Writers that omit validity bitmaps entirely (legal per spec when
 * there are no nulls) work via the zero-length skip; a writer that omits
 * a bitmap it declares nulls for would misparse (not supported).
 */

import { rawTable, type Table } from "../data/table.ts";
import { FbBuffer, type FbTable } from "./flatbuffers.ts";

/** Stream magic: "ARROW1" + two zero bytes. */
const MAGIC = [0x41, 0x52, 0x52, 0x4f, 0x57, 0x31, 0x00, 0x00] as const;
/** Message framing continuation marker. */
const CONTINUATION = 0xffffffff;
/** Message header types we understand. */
const HEADER_SCHEMA = 1;
const HEADER_DICTIONARY_BATCH = 2;
const HEADER_RECORD_BATCH = 3;
/** Arrow `Type` union tags we decode. */
const TYPE_INT = 2;
const TYPE_FLOATING_POINT = 3;
const TYPE_UTF8 = 5;
const TYPE_BOOL = 6;

/** Message field slots (see Arrow's Message.fbs / Schema.fbs). */
const MSG_HEADER = 2;
const MSG_BODY_LENGTH = 3;
const MSG_HEADER_TYPE = 1;
const SCHEMA_ENDIANNESS = 0;
const SCHEMA_FIELDS = 1;
const FIELD_NAME = 0;
const FIELD_TYPE_TAG = 2;
const FIELD_TYPE = 3;
const FIELD_DICTIONARY = 4;
const BATCH_LENGTH = 0;
const BATCH_NODES = 1;
const BATCH_BUFFERS = 2;
/** DictionaryBatch header slots (Message.fbs). */
const DICT_BATCH_ID = 0;
const DICT_BATCH_DATA = 1;
const DICT_BATCH_IS_DELTA = 2;
/** DictionaryEncoding table slots (Schema.fbs). */
const DE_ID = 0;
const DE_INDEX_TYPE = 1;
/** DE slot 2 is `isOrdered`: accepted, deliberately ignored. */
const DE_KIND = 3;
/** The only dictionary kind we know: a dense array of values. */
const KIND_DENSE_ARRAY = 0;

type NumericCtor =
  | Int8ArrayConstructor
  | Int16ArrayConstructor
  | Int32ArrayConstructor
  | BigInt64ArrayConstructor
  | Uint8ArrayConstructor
  | Uint16ArrayConstructor
  | Uint32ArrayConstructor
  | BigUint64ArrayConstructor
  | Float32ArrayConstructor
  | Float64ArrayConstructor;

/** A dictionary-encoded field's encoding metadata (Schema.fbs). */
interface ArrowDictionary {
  /** Dictionary id, linking record batches to DictionaryBatch messages. */
  readonly id: number;
  /** Typed-array constructor for the physical index buffer. */
  readonly indexCtor: NumericCtor;
}

/** A decoded Arrow field: column kind + physical width for numerics. */
interface ArrowField {
  readonly name: string;
  readonly kind: "bool" | "int" | "float" | "utf8";
  readonly bitWidth: 8 | 16 | 32 | 64;
  readonly signed: boolean;
  /** Present when the field is dictionary-encoded; `kind` describes the
   *  decoded VALUE type, while the record batch carries index codes. */
  readonly dictionary: ArrowDictionary | null;
}

/** One column accumulating per-batch storage pieces until the stream ends. */
interface ColumnAcc {
  readonly name: string;
  readonly pieces: ArrayLike<unknown>[];
  /** For dictionary columns: the decoded dictionary values in force
   *  (null until a DictionaryBatch message for this column arrives). */
  dictionary: unknown[] | null;
}

function arrowError(message: string): Error {
  return new Error(`ordito: arrowTable: ${message}`);
}

/** Typed-array constructor for a physical numeric type. */
function numericCtor(field: ArrowField): NumericCtor {
  const { bitWidth, signed } = field;
  if (field.kind === "int") {
    if (signed) {
      return bitWidth === 8
        ? Int8Array
        : bitWidth === 16
          ? Int16Array
          : bitWidth === 32
            ? Int32Array
            : BigInt64Array;
    }
    // signedness bit absent means unsigned (FlatBuffers default false).
    return bitWidth === 8
      ? Uint8Array
      : bitWidth === 16
        ? Uint16Array
        : bitWidth === 32
          ? Uint32Array
          : BigUint64Array;
  }
  return bitWidth === 32 ? Float32Array : Float64Array;
}

/**
 * A typed-array view over `bytes[byteOffset .. +length elements]`, or a
 * fresh copy when the position is not aligned to the element width
 * (Arrow buffers are normally 64-byte aligned; unaligned input is
 * rejected by nothing, so we degrade to a copy instead of throwing).
 */
function numericView(
  bytes: Uint8Array,
  byteOffset: number,
  length: number,
  Ctor: NumericCtor,
): InstanceType<NumericCtor> {
  const width = (Ctor as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT;
  if (byteOffset + length * width > bytes.byteLength) {
    throw arrowError(
      `numeric buffer overruns the message body (need ${length * width} bytes at ${byteOffset}, ` +
        `body is ${bytes.byteLength} bytes) — truncated or corrupt stream`,
    );
  }
  // Absolute position in the underlying ArrayBuffer, for alignment and
  // for the zero-copy view (whose .buffer is the caller's input buffer).
  const abs = bytes.byteOffset + byteOffset;
  if ((abs & (width - 1)) === 0) {
    return new Ctor(bytes.buffer as ArrayBuffer, abs, length) as InstanceType<NumericCtor>;
  }
  const UncheckedCtor = Ctor as unknown as new (input: Uint8Array) => InstanceType<NumericCtor>;
  return new UncheckedCtor(bytes.subarray(byteOffset, byteOffset + length * width));
}

/** Typed-array constructor for a dictionary index type (int8/16/32). */
function indexCtor(bitWidth: number, signed: boolean): NumericCtor {
  if (bitWidth === 8) return signed ? Int8Array : Uint8Array;
  if (bitWidth === 16) return signed ? Int16Array : Uint16Array;
  return signed ? Int32Array : Uint32Array;
}

/** Parse a DictionaryEncoding table into its metadata, or throw clearly. */
function parseDictionaryEncoding(enc: FbTable, name: string): ArrowDictionary {
  const kind = enc.i16(DE_KIND);
  if (kind !== KIND_DENSE_ARRAY) {
    throw arrowError(
      `unknown dictionary kind ${kind} for column "${name}" (only kind ${KIND_DENSE_ARRAY} — dense arrays — is supported)`,
    );
  }
  const indexType = enc.sub(DE_INDEX_TYPE);
  if (indexType === null) {
    throw arrowError(`dictionary-encoded column "${name}" declares no index type`);
  }
  const bitWidth = indexType.i32(0);
  if (bitWidth !== 8 && bitWidth !== 16 && bitWidth !== 32) {
    throw arrowError(
      `dictionary index type int${bitWidth} unsupported for column "${name}" (indices must be int8/int16/int32)`,
    );
  }
  return { id: Number(enc.i64(DE_ID)), indexCtor: indexCtor(bitWidth, indexType.u8(1) === 1) };
}

/** Parse the Schema message: endianness + decodable fields, in order. */
function parseSchema(msg: ReturnType<FbBuffer["root"]>): ArrowField[] {
  const schema = msg.sub(MSG_HEADER);
  if (schema === null) {
    throw arrowError("Schema message carries no schema");
  }
  if (schema.i16(SCHEMA_ENDIANNESS) === 1) {
    throw arrowError("big-endian streams are not supported (little-endian only)");
  }
  const count = schema.vectorLength(SCHEMA_FIELDS);
  const fields: ArrowField[] = [];
  for (let i = 0; i < count; i++) {
    const field = schema.vectorTable(SCHEMA_FIELDS, i);
    const name = field.str(FIELD_NAME) ?? "";
    const dictionary = field.has(FIELD_DICTIONARY)
      ? parseDictionaryEncoding(field.sub(FIELD_DICTIONARY)!, name)
      : null;
    const tag = field.u8(FIELD_TYPE_TAG);
    if (tag === TYPE_INT) {
      const int = field.sub(FIELD_TYPE);
      const bitWidth = int?.i32(0) ?? 0;
      if (bitWidth !== 8 && bitWidth !== 16 && bitWidth !== 32 && bitWidth !== 64) {
        throw arrowError(`column "${name}": unsupported int bit width ${bitWidth}`);
      }
      fields.push({
        name,
        kind: "int",
        bitWidth: bitWidth as 8 | 16 | 32 | 64,
        signed: int?.u8(1) === 1,
        dictionary,
      });
    } else if (tag === TYPE_FLOATING_POINT) {
      // The FloatingPoint.precision field is the Precision enum
      // (HALF=0, SINGLE=1, DOUBLE=2), not a bit width.
      const precision = field.sub(FIELD_TYPE)?.i16(0) ?? 0;
      if (precision !== 1 && precision !== 2) {
        throw arrowError(`column "${name}": unsupported float precision tag ${precision} (only 32/64-bit)`);
      }
      fields.push({
        name,
        kind: "float",
        bitWidth: precision === 1 ? 32 : 64,
        signed: true,
        dictionary,
      });
    } else if (tag === TYPE_UTF8) {
      fields.push({ name, kind: "utf8", bitWidth: 32, signed: true, dictionary });
    } else if (tag === TYPE_BOOL) {
      if (dictionary !== null) {
        throw arrowError(`dictionary encoding over bool column "${name}" is unsupported`);
      }
      fields.push({ name, kind: "bool", bitWidth: 8, signed: true, dictionary: null });
    } else {
      throw arrowError(`unsupported field type ${tag} for column "${name}" (v0.4 decodes bool/int/uint/float/utf8 only)`);
    }
  }
  if (fields.length === 0) {
    throw arrowError("Schema message declares no fields");
  }
  return fields;
}

/**
 * Decode one Arrow IPC **stream** (little-endian) into a Table.
 *
 * Accepts the raw bytes of a stream — the 8-byte `ARROW1\0\0` magic
 * followed by continuation-framed messages (as produced by arrow writers
 * with stream framing) — as either a {@link Uint8Array} or an
 * {@link ArrayBuffer}. Single-batch, null-free numeric columns come back
 * as typed-array views into the input buffer (zero-copy); see the module
 * docs for the full fidelity model. Dictionary-encoded columns decode
 * into materialized (fresh) columns; see "Dictionaries" above.
 *
 * @throws Error on bad magic, truncation, unknown/big-endian streams, or
 *   unsupported dictionary encodings (unknown kind, index type other than
 *   int8/16/32, truncated dictionary batches).
 */
export function arrowTable(ipcBytes: ArrayBuffer | Uint8Array): Table {
  let bytes: Uint8Array;
  if (ipcBytes instanceof Uint8Array) {
    bytes = ipcBytes;
  } else if (ipcBytes instanceof ArrayBuffer) {
    bytes = new Uint8Array(ipcBytes);
  } else {
    throw new TypeError(
      "ordito: arrowTable requires an ArrayBuffer or Uint8Array of Arrow IPC stream bytes",
    );
  }
  if (bytes.byteLength < MAGIC.length) {
    throw arrowError("input is shorter than the 8-byte ARROW1 magic — bad magic");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) {
      throw arrowError("bad magic: not an Arrow stream (expected leading \"ARROW1\\0\\0\")");
    }
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fields: ArrowField[] | null = null;
  const columns: ColumnAcc[] = [];
  let rowCount = 0;
  let pos = MAGIC.length;

  while (pos < bytes.byteLength) {
    if (bytes.byteLength - pos < 8) {
      throw arrowError(`truncated stream: ${bytes.byteLength - pos} trailing byte(s), expected an 8-byte frame header`);
    }
    if (dv.getUint32(pos, true) !== CONTINUATION) {
      throw arrowError(`bad framing at byte ${pos}: expected the 0xFFFFFFFF continuation marker`);
    }
    const metaLength = dv.getInt32(pos + 4, true);
    if (metaLength === 0) break; // end-of-stream marker
    if (metaLength < 0) {
      throw arrowError(`corrupt frame at byte ${pos}: negative metadata length ${metaLength}`);
    }
    if (pos + 8 + metaLength > bytes.byteLength) {
      throw arrowError(`truncated stream: metadata of ${metaLength} bytes at ${pos + 8} runs past the end`);
    }
    const msg = new FbBuffer(bytes.subarray(pos + 8, pos + 8 + metaLength)).root();
    const bodyLengthBig = msg.i64(MSG_BODY_LENGTH);
    if (bodyLengthBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw arrowError(`corrupt message: implausible body length ${bodyLengthBig}`);
    }
    const bodyLength = Number(bodyLengthBig);
    const bodyStart = pos + 8 + metaLength + ((8 - (metaLength % 8)) % 8);
    if (bodyStart + bodyLength > bytes.byteLength) {
      throw arrowError(`truncated stream: body of ${bodyLength} bytes at ${bodyStart} runs past the end`);
    }
    const body = bytes.subarray(bodyStart, bodyStart + bodyLength);

    const headerType = msg.u8(MSG_HEADER_TYPE);
    if (headerType === HEADER_SCHEMA) {
      if (fields !== null) {
        throw arrowError("stream carries more than one Schema message");
      }
      fields = parseSchema(msg);
      columns.push(...fields.map((f) => ({ name: f.name, pieces: [], dictionary: null })));
    } else if (headerType === HEADER_DICTIONARY_BATCH) {
      if (fields === null) {
        throw arrowError("DictionaryBatch arrived before the Schema message");
      }
      applyDictionaryBatch(msg, body, fields, columns);
    } else if (headerType === HEADER_RECORD_BATCH) {
      if (fields === null) {
        throw arrowError("RecordBatch arrived before the Schema message");
      }
      const rowsDecoded = decodeRecordBatch(msg, body, fields, columns);
      rowCount += rowsDecoded;
    } else {
      throw arrowError(`unsupported message header type ${headerType}`);
    }
    pos = bodyStart + bodyLength;
  }

  if (fields === null) {
    throw arrowError("stream contains no Schema message");
  }
  if (columns.length === 0) {
    throw arrowError("stream contains no record batches");
  }
  return rawTable(
    columns.map((c) => ({ name: c.name, values: merge(c.pieces) })),
    rowCount,
  );
}

/**
 * Apply one DictionaryBatch message: decode its values against the
 * message body and install them on the column it addresses. Replacement
 * batches (`isDelta` false — the common per-record-batch repeat in
 * streams) overwrite the column's dictionary; delta batches append to it.
 */
function applyDictionaryBatch(
  msg: ReturnType<FbBuffer["root"]>,
  body: Uint8Array,
  fields: readonly ArrowField[],
  columns: readonly ColumnAcc[],
): void {
  const dictBatch = msg.sub(MSG_HEADER);
  if (dictBatch === null) {
    throw arrowError("DictionaryBatch message carries no dictionary batch");
  }
  const id = Number(dictBatch.i64(DICT_BATCH_ID));
  const colIdx = fields.findIndex((f) => f.dictionary?.id === id);
  if (colIdx === -1) {
    const known = fields
      .map((f) => (f.dictionary ? `${f.dictionary.id} ("${f.name}")` : null))
      .filter((s): s is string => s !== null);
    throw arrowError(
      `DictionaryBatch for unknown dictionary id ${id} (schema declares dictionaries: ${known.join(", ") || "none"})`,
    );
  }
  const field = fields[colIdx]!;
  const isDelta = dictBatch.u8(DICT_BATCH_IS_DELTA) === 1;
  const data = dictBatch.sub(DICT_BATCH_DATA);
  if (data === null) {
    throw arrowError(`DictionaryBatch for column "${field.name}" carries no data`);
  }
  const dictLen = Number(data.i64(BATCH_LENGTH));
  if (!Number.isInteger(dictLen) || dictLen < 0) {
    throw arrowError(
      `truncated dictionary batch for column "${field.name}": implausible length ${dictLen}`,
    );
  }
  if (data.vectorLength(BATCH_NODES) !== 1) {
    throw arrowError(
      `dictionary batch for column "${field.name}": expected 1 node, got ${data.vectorLength(BATCH_NODES)}`,
    );
  }
  const nodeLength = Number(data.vectorStructI64(BATCH_NODES, 0, 0));
  if (nodeLength !== dictLen) {
    throw arrowError(
      `truncated dictionary batch for column "${field.name}": data declares ${dictLen} rows but its node declares ${nodeLength}`,
    );
  }
  const bufferCount = data.vectorLength(BATCH_BUFFERS);
  let bufIdx = 0;
  const takeBuffer = (): { offset: number; length: number } => {
    if (bufIdx >= bufferCount) {
      throw arrowError(
        `truncated dictionary batch for column "${field.name}": buffer list exhausted at buffer ${bufIdx}`,
      );
    }
    const buf = {
      offset: Number(data.vectorStructI64(BATCH_BUFFERS, bufIdx, 0)),
      length: Number(data.vectorStructI64(BATCH_BUFFERS, bufIdx, 1)),
    };
    bufIdx++;
    // Every declared buffer must fit the message body: a length past the
    // end means the dictionary batch was truncated or is corrupt.
    if (buf.offset + buf.length > body.byteLength) {
      throw arrowError(
        `truncated dictionary batch for column "${field.name}": buffer of ${buf.length} bytes at ${buf.offset} ` +
          `runs past the ${body.byteLength}-byte message body`,
      );
    }
    return buf;
  };

  // Same layout heuristic as record batches: skip a zero-length leading
  // validity placeholder, then the bitmap when the dictionary has nulls.
  if (dictLen > 0 && bufIdx < bufferCount && data.vectorStructI64(BATCH_BUFFERS, bufIdx, 1) === 0n) {
    takeBuffer();
  }
  const nullCount = Number(data.vectorStructI64(BATCH_NODES, 0, 1));
  const validity = nullCount > 0 ? takeBuffer() : null;
  const isNull =
    validity === null
      ? null
      : (row: number): boolean => {
          const byte = body[validity.offset + (row >> 3)] ?? 0;
          return ((byte >> (row & 7)) & 1) === 0;
        };

  const values = decodeDictionaryValues(field, dictLen, takeBuffer, body, isNull);
  const column = columns[colIdx]!;
  if (isDelta && column.dictionary !== null) {
    column.dictionary.push(...values);
  } else {
    column.dictionary = values;
  }
}

/** Decode one dictionary batch's values (utf8 offsets+data, or numerics). */
function decodeDictionaryValues(
  field: ArrowField,
  dictLen: number,
  takeBuffer: () => { offset: number; length: number },
  body: Uint8Array,
  isNull: ((row: number) => boolean) | null,
): unknown[] {
  const values: unknown[] = new Array(dictLen);
  if (field.kind === "utf8") {
    const offsets = numericView(body, takeBuffer().offset, dictLen + 1, Int32Array);
    const data = takeBuffer();
    const lastOffset = offsets[dictLen] as number;
    if (data.offset + lastOffset > body.byteLength) {
      throw arrowError(
        `truncated dictionary batch for column "${field.name}": utf8 offsets overrun the data buffer — truncated or corrupt dictionary`,
      );
    }
    for (let i = 0; i < dictLen; i++) {
      values[i] = isNull?.(i)
        ? null
        : new TextDecoder().decode(
            body.subarray(data.offset + (offsets[i] as number), data.offset + (offsets[i + 1] as number)),
          );
    }
    return values;
  }

  // Numeric dictionary values: materialize through a typed view (or a
  // fresh array when the dictionary itself carries nulls).
  const Ctor = numericCtor(field);
  const view = numericView(body, takeBuffer().offset, dictLen, Ctor);
  for (let i = 0; i < dictLen; i++) {
    values[i] = isNull?.(i) ? undefined : view[i];
  }
  return values;
}

/** One decoded record batch: append each column's storage into the table.
 * Returns the batch's row count. */
function decodeRecordBatch(
  msg: ReturnType<FbBuffer["root"]>,
  body: Uint8Array,
  fields: readonly ArrowField[],
  columns: ColumnAcc[],
): number {
  const batch = msg.sub(MSG_HEADER);
  if (batch === null) {
    throw arrowError("RecordBatch message carries no batch");
  }
  const rows = Number(batch.i64(BATCH_LENGTH));
  if (!Number.isInteger(rows) || rows < 0) {
    throw arrowError(`corrupt RecordBatch: implausible row count ${rows}`);
  }
  if (batch.vectorLength(BATCH_NODES) !== fields.length) {
    throw arrowError(
      `RecordBatch has ${batch.vectorLength(BATCH_NODES)} nodes but the schema declares ${fields.length} fields`,
    );
  }
  const bufferCount = batch.vectorLength(BATCH_BUFFERS);
  let bufIdx = 0;
  const takeBuffer = (): { offset: number; length: number } => {
    if (bufIdx >= bufferCount) {
      throw arrowError(`RecordBatch buffer list exhausted at field buffer ${bufIdx} — corrupt stream`);
    }
    const buf = {
      offset: Number(batch.vectorStructI64(BATCH_BUFFERS, bufIdx, 0)),
      length: Number(batch.vectorStructI64(BATCH_BUFFERS, bufIdx, 1)),
    };
    bufIdx++;
    return buf;
  };

  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    const nodeLength = Number(batch.vectorStructI64(BATCH_NODES, i, 0));
    const nullCount = Number(batch.vectorStructI64(BATCH_NODES, i, 1));
    if (nodeLength !== rows) {
      throw arrowError(
        `column "${field.name}" declares ${nodeLength} rows but the batch has ${rows} — nested/batched layout is unsupported`,
      );
    }
    // Skip a zero-length leading buffer: arrow writers emit an empty
    // validity placeholder for nullable columns with no nulls.
    if (rows > 0 && bufIdx < bufferCount) {
      const peek = batch.vectorStructI64(BATCH_BUFFERS, bufIdx, 1);
      if (peek === 0n) takeBuffer();
    }
    const hasValidity = nullCount > 0;
    const validity = hasValidity ? takeBuffer() : null;
    if (validity !== null && (validity.offset + validity.length > body.byteLength)) {
      throw arrowError(`column "${field.name}": validity buffer runs past the message body — truncated stream`);
    }

    const isNull = (row: number): boolean => {
      const byte = body[validity!.offset + (row >> 3)] ?? 0;
      return ((byte >> (row & 7)) & 1) === 0;
    };

    let piece: ArrayLike<unknown>;
    if (field.dictionary !== null) {
      const dict = columns[i]!.dictionary;
      if (dict === null) {
        throw arrowError(
          `RecordBatch column "${field.name}" is dictionary-encoded (dictionary id ${field.dictionary.id}) ` +
            `but no DictionaryBatch message for it arrived before this batch`,
        );
      }
      piece = decodeDictionaryColumn(field, dict, rows, takeBuffer, body, hasValidity ? isNull : null);
    } else {
      piece = decodeColumn(field, rows, takeBuffer, body, hasValidity ? isNull : null);
    }
    columns[i]!.pieces.push(piece);
  }
  return rows;
}

/**
 * Decode one dictionary column of one record batch: resolve each index
 * code through the current dictionary into a FRESH array (materialized —
 * index lookups cannot alias the dictionary buffer, and decoded strings
 * have no zero-copy JS representation). Index nulls stay null (utf8) or
 * undefined (numerics), per the column null contract.
 */
function decodeDictionaryColumn(
  field: ArrowField,
  dict: readonly unknown[],
  rows: number,
  takeBuffer: () => { offset: number; length: number },
  body: Uint8Array,
  isNull: ((row: number) => boolean) | null,
): ArrayLike<unknown> {
  const values: unknown[] = new Array(rows);
  const Ctor = field.dictionary!.indexCtor;
  const width = (Ctor as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT;
  const indexBuf = takeBuffer();
  if (indexBuf.offset + rows * width > body.byteLength) {
    throw arrowError(
      `truncated stream: dictionary indices for column "${field.name}" need ${rows * width} bytes at ` +
        `${indexBuf.offset}, but the message body is ${body.byteLength} bytes`,
    );
  }
  const indices = numericView(body, indexBuf.offset, rows, Ctor);
  for (let r = 0; r < rows; r++) {
    if (isNull?.(r)) {
      values[r] = field.kind === "utf8" ? null : undefined;
      continue;
    }
    const code = indices[r] as number;
    if (code < 0 || code >= dict.length) {
      throw arrowError(
        `dictionary index ${code} out of range for column "${field.name}" (dictionary has ${dict.length} ` +
          `values) — truncated or corrupt dictionary batch`,
      );
    }
    values[r] = dict[code];
  }
  return values;
}

/** Decode one column of one batch into storage (typed view or fresh array). */
function decodeColumn(
  field: ArrowField,
  rows: number,
  takeBuffer: () => { offset: number; length: number },
  body: Uint8Array,
  isNull: ((row: number) => boolean) | null,
): ArrayLike<unknown> {
  if (field.kind === "utf8") {
    const offsets = numericView(body, takeBuffer().offset, rows + 1, Int32Array);
    const data = takeBuffer();
    const lastOffset = offsets[rows] as number;
    if (lastOffset > data.length) {
      throw arrowError(
        `column "${field.name}": utf8 offsets overrun the data buffer — truncated or corrupt stream`,
      );
    }
    const values: (string | null)[] = new Array(rows);
    for (let r = 0; r < rows; r++) {
      if (isNull?.(r)) {
        values[r] = null;
      } else {
        values[r] = new TextDecoder().decode(
          body.subarray(
            data.offset + (offsets[r] as number),
            data.offset + (offsets[r + 1] as number),
          ),
        );
      }
    }
    return values;
  }

  if (field.kind === "bool") {
    const bits = takeBuffer();
    const values: (boolean | null)[] = new Array(rows);
    for (let r = 0; r < rows; r++) {
      values[r] = isNull?.(r) ? null : (((body[bits.offset + (r >> 3)] ?? 0) >> (r & 7)) & 1) === 1;
    }
    return values;
  }

  // int / float: zero-copy typed view when there are no nulls, else a
  // fresh array with undefined in null slots (typed arrays cannot hold it).
  const view = numericView(body, takeBuffer().offset, rows, numericCtor(field));
  if (isNull === null) return view;
  const values: unknown[] = new Array(rows);
  for (let r = 0; r < rows; r++) {
    values[r] = isNull(r) ? undefined : view[r];
  }
  return values;
}

/**
 * Merge per-batch pieces into one column: a single piece is kept as-is
 * (preserving zero-copy typed views), otherwise pieces concatenate into a
 * fresh array in append order.
 */
function merge(pieces: readonly ArrayLike<unknown>[]): ArrayLike<unknown> {
  if (pieces.length === 1) return pieces[0]!;
  const merged: unknown[] = [];
  for (const piece of pieces) {
    for (let i = 0; i < piece.length; i++) merged.push(piece[i]);
  }
  return merged;
}