/**
 * DEV-ONLY fixture generator for `test/fixtures/*.arrow`.
 *
 *   node tools/fixtures/generate-arrow.mjs
 *
 * Regenerates the committed binary fixtures deterministically (fixed
 * data, no timestamps). `apache-arrow` is a devDependency used by this
 * script and ONLY this script — `src/` never imports it, and the tests
 * read the committed bytes, so nothing here ever ships or runs at
 * runtime.
 *
 * Fixtures:
 * - primitives.arrow — one batch; id:int32, name:utf8 (nulls),
 *   score:float64 (nulls), flag:bool (nulls); 8 rows.
 * - multi-batch.arrow — same schema, two batches (append-order test).
 * - types.arrow — every supported numeric width once (int8/16/64,
 *   uint8/16/32/64, float32) with nulls, for full type coverage.
 * - dictionary.arrow — a dictionary-encoded utf8 column (with nulls)
 *   alongside a plain int32 column; one batch.
 * - dictionary-numeric.arrow — a dictionary-encoded int32 column (codes
 *   resolve through the dictionary to {10, 20, 30}) with a null, marked
 *   ORDERED to exercise the isOrdered flag.
 * - dictionary-multi.arrow — a dictionary utf8 column across TWO record
 *   batches: streams repeat the dictionary batch per batch; the second
 *   batch carries its own (replacement) dictionary.
 * - dictionary-bad-kind.arrow — a schema whose DictionaryEncoding
 *   declares an unknown dictionary kind (error path).
 * - dictionary-bad-index.arrow — a schema whose DictionaryEncoding
 *   declares an int64 index type (error path).
 * - bigendian.arrow — a schema message declaring big-endian (error path).
 * - dictionary-truncated.arrow — dictionary.arrow with the dictionary
 *   batch's utf8 data-buffer length inflated past the body (error path:
 *   "truncated dictionary batch").
 *
 * Every fixture is prefixed with the 8-byte `ARROW1\0\0` magic that
 * arrowTable() requires (arrow-js stream framing otherwise starts
 * straight at the continuation markers).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Builder } from "flatbuffers";
import {
  Bool,
  Dictionary,
  Field,
  Float32,
  Float64,
  Int8,
  Int16,
  Int32,
  Int64,
  Schema,
  Table,
  Uint8,
  Uint16,
  Uint32,
  Uint64,
  Utf8,
  tableFromArrays,
  tableToIPC,
  vectorFromArray,
} from "apache-arrow";
// FlatBuffers message builders, for the hand-rolled error-path schema
// messages (no arrow writer emits invalid metadata on purpose).
import { Message } from "apache-arrow/fb/Message_generated";
import {
  DictionaryEncoding as DictionaryEncodingFB,
  Field as FieldFB,
  Int as IntFB,
  Schema as SchemaFB,
  Utf8 as Utf8FB,
} from "apache-arrow/fb/Schema_generated";

/** The 8-byte stream preamble: "ARROW1" + two zero bytes. */
const MAGIC = new Uint8Array([0x41, 0x52, 0x52, 0x4f, 0x57, 0x31, 0x00, 0x00]);

/** One arrow-js stream, prefixed with the ARROW1 magic. */
function stream(...tables) {
  const ipc = new Uint8Array(tableToIPC(tables.length === 1 ? tables[0] : new Table(tables), "stream"));
  const out = new Uint8Array(MAGIC.byteLength + ipc.byteLength);
  out.set(MAGIC, 0);
  out.set(ipc, MAGIC.byteLength);
  return out;
}

// --- fixtures ------------------------------------------------------------

const PRIMITIVE_SCHEMA = new Schema([
  new Field("id", new Int32(), false),
  new Field("name", new Utf8(), true),
  new Field("score", new Float64(), true),
  new Field("flag", new Bool(), true),
]);

const ROWS = {
  id: [10, 20, 30, 40, 50, 60, 70, 80],
  name: ["ada", null, "carol", "dave", null, "frank", "grace", "heidi"],
  score: [9.5, 8.25, null, 7.5, 6.0, null, 10.0, 5.5],
  flag: [true, false, null, true, true, false, null, true],
};

function primitiveBatch(from, to) {
  return tableFromArrays(
    {
      id: vectorFromArray(ROWS.id.slice(from, to), new Int32()),
      name: vectorFromArray(ROWS.name.slice(from, to), new Utf8()),
      score: vectorFromArray(ROWS.score.slice(from, to), new Float64()),
      flag: vectorFromArray(ROWS.flag.slice(from, to), new Bool()),
    },
    { schema: PRIMITIVE_SCHEMA },
  );
}

const DICT_IDS = [1, 2, 3, 2, 1];const DICT_COLORS = ["red", "green", "red", null, "green"];

// Dictionary types with EXPLICIT ids so fixtures stay deterministic.
// Constructor order: (valueType, indexType, id, isOrdered).
const DICT_UTF8 = new Dictionary(new Utf8(), new Int32(), 0);
const DICT_INT = new Dictionary(new Int32(), new Int32(), 0, true /* ordered */);

const DICTIONARY_SCHEMA = new Schema([
  new Field("id", new Int32(), false),
  new Field("color", DICT_UTF8, true),
]);

function dictionaryBatch(from, to) {
  return tableFromArrays(
    {
      id: vectorFromArray(DICT_IDS.slice(from, to), new Int32()),
      color: vectorFromArray(DICT_COLORS.slice(from, to), DICT_UTF8),
    },
    { schema: DICTIONARY_SCHEMA },
  );
}

const DICTIONARY_STREAM = stream(dictionaryBatch(0, 5));

const FIXTURES = new Map([
  ["primitives.arrow", stream(primitiveBatch(0, 8))],

  ["multi-batch.arrow", stream(primitiveBatch(0, 4), primitiveBatch(4, 8))],

  [
    "types.arrow",
    stream(
      tableFromArrays(
        {
          i8: vectorFromArray([-128, 0, 127, null, 42], new Int8()),
          i16: vectorFromArray([-32768, 1, null, 32767, 255], new Int16()),
          i64: vectorFromArray([-1n, 2n, null, 9007199254740993n, 0n], new Int64()),
          u8: vectorFromArray([0, 255, null, 7, 1], new Uint8()),
          u16: vectorFromArray([0, 65535, null, 1024, 2], new Uint16()),
          u32: vectorFromArray([0, 4294967295, null, 123456, 3], new Uint32()),
          u64: vectorFromArray([0n, 18446744073709551615n, null, 42n, 4n], new Uint64()),
          f32: vectorFromArray([1.5, -2.25, null, 0.5, 1024], new Float32()),
        },
        {
          schema: new Schema([
            new Field("i8", new Int8(), true),
            new Field("i16", new Int16(), true),
            new Field("i64", new Int64(), true),
            new Field("u8", new Uint8(), true),
            new Field("u16", new Uint16(), true),
            new Field("u32", new Uint32(), true),
            new Field("u64", new Uint64(), true),
            new Field("f32", new Float32(), true),
          ]),
        },
      ),
    ),
  ],

  [
    "dictionary.arrow",
    DICTIONARY_STREAM,
  ],

  [
    "dictionary-numeric.arrow",
    stream(
      tableFromArrays(
        {
          tier: vectorFromArray([10, 20, 30, null, 10], DICT_INT),
        },
        { schema: new Schema([new Field("tier", DICT_INT, true)]) },
      ),
    ),
  ],

  [
    "dictionary-multi.arrow",
    stream(dictionaryBatch(0, 4), dictionaryBatch(4, 5)),
  ],

  [
    "dictionary-bad-kind.arrow",
    handRolledDictionarySchema({ kind: 99, indexBitWidth: 32 }),
  ],

  [
    "dictionary-bad-index.arrow",
    handRolledDictionarySchema({ kind: 0, indexBitWidth: 64 }),
  ],

  [
    "dictionary-truncated.arrow",
    truncateDictionaryBody(DICTIONARY_STREAM),
  ],

  ["bigendian.arrow", bigEndianSchemaMessage()],
]);

/** Frame a FlatBuffers message like a stream message (magic + framing). */
function framedMessage(message) {
  const meta = message;
  const padded = meta.byteLength + ((8 - (meta.byteLength % 8)) % 8);
  const out = new Uint8Array(MAGIC.byteLength + 8 + padded);
  out.set(MAGIC, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 0xffffffff, true);
  dv.setInt32(12, meta.byteLength, true);
  out.set(meta, 16);
  return out;
}

/**
 * A Schema-only message with one dictionary-encoded utf8 column, with
 * controllable (invalid) metadata: `kind` becomes the DictionaryEncoding
 * dictionaryKind, `indexBitWidth` the declared index bit width. No arrow
 * writer emits invalid metadata, so this is hand-rolled with the
 * FlatBuffers builders.
 */
function handRolledDictionarySchema({ kind, indexBitWidth }) {
  const builder = new Builder(512);
  // Index type table: Int { bitWidth, isSigned }.
  IntFB.startInt(builder);
  IntFB.addBitWidth(builder, indexBitWidth);
  IntFB.addIsSigned(builder, true);
  const indexType = IntFB.endInt(builder);
  // Value type table: Utf8 (no fields).
  Utf8FB.startUtf8(builder);
  const valueType = Utf8FB.endUtf8(builder);
  // DictionaryEncoding { id, indexType, isOrdered, dictionaryKind }.
  DictionaryEncodingFB.startDictionaryEncoding(builder);
  DictionaryEncodingFB.addId(builder, 0n);
  DictionaryEncodingFB.addIsOrdered(builder, false);
  DictionaryEncodingFB.addIndexType(builder, indexType);
  DictionaryEncodingFB.addDictionaryKind(builder, kind);
  const dictionary = DictionaryEncodingFB.endDictionaryEncoding(builder);
  // Field { name, nullable, type_type: Utf8=5, type, dictionary }.
  const name = builder.createString("tier");
  FieldFB.startField(builder);
  FieldFB.addName(builder, name);
  FieldFB.addNullable(builder, true);
  FieldFB.addTypeType(builder, 5 /* Type.Utf8 */);
  FieldFB.addType(builder, valueType);
  FieldFB.addDictionary(builder, dictionary);
  const field = FieldFB.endField(builder);
  // Schema { endianness: Little, fields: [field] }.
  const fields = SchemaFB.createFieldsVector(builder, [field]);
  SchemaFB.startSchema(builder);
  SchemaFB.addEndianness(builder, 0 /* Endianness.Little */);
  SchemaFB.addFields(builder, fields);
  const schema = SchemaFB.endSchema(builder);
  Message.startMessage(builder);
  Message.addHeaderType(builder, 1 /* MessageHeader.Schema */);
  Message.addHeader(builder, schema);
  Message.addBodyLength(builder, 0n);
  const message = Message.endMessage(builder);
  builder.finish(message);
  return framedMessage(builder.asUint8Array());
}

/**
 * Corrupt a dictionary stream's utf8 data-buffer length so it runs past
 * the message body — the "truncated dictionary batch" error path. The
 * dictionary batch's data buffer is Buffer{offset: 16, length: 8}
 * ("red" + "green"); the 16-byte struct is unique in the stream, so the
 * scan finds it and the i64 length is inflated in place — framing stays
 * intact, so the failure surfaces at dictionary decode time.
 */
function truncateDictionaryBody(streamBytes) {
  const needle = Uint8Array.from([
    0x10, 0, 0, 0, 0, 0, 0, 0, // Buffer.offset = 16 (i64)
    0x08, 0, 0, 0, 0, 0, 0, 0, // Buffer.length = 8 (i64)
  ]);
  const out = Uint8Array.from(streamBytes);
  let at = -1;
  for (let i = 0; i + needle.byteLength <= out.byteLength; i++) {
    if (out.subarray(i, i + needle.byteLength).every((b, j) => b === needle[j])) {
      at = i;
      break;
    }
  }
  if (at === -1) {
    throw new Error("fixture error: dictionary data buffer not found in stream");
  }
  // Inflate the length word (second i64) to 100000.
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setBigUint64(at + 8, 100000n, true);
  return out;
}

/**
 * A Schema-only message declaring big-endian, framed like a stream
 * (magic + continuation + metadata). Hand-rolled with the FlatBuffers
 * builders because no arrow writer emits big-endian streams.
 */
function bigEndianSchemaMessage() {
  const builder = new Builder(256);
  const fields = SchemaFB.createFieldsVector(builder, []);
  SchemaFB.startSchema(builder);
  SchemaFB.addEndianness(builder, 1 /* Endianness.Big */);
  SchemaFB.addFields(builder, fields);
  const schema = SchemaFB.endSchema(builder);
  Message.startMessage(builder);
  Message.addHeaderType(builder, 1 /* MessageHeader.Schema */);
  Message.addHeader(builder, schema);
  Message.addBodyLength(builder, 0n);
  const message = Message.endMessage(builder);
  builder.finish(message);
  return framedMessage(builder.asUint8Array());
}

// --- write ---------------------------------------------------------------

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures");
await mkdir(outDir, { recursive: true });
for (const [name, bytes] of FIXTURES) {
  await writeFile(join(outDir, name), bytes);
  console.log(`wrote test/fixtures/${name} (${bytes.byteLength} bytes)`);
}