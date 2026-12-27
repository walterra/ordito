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
 * - dictionary.arrow — a dictionary-encoded utf8 column (error path).
 * - bigendian.arrow — a schema message declaring big-endian (error path).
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
// FlatBuffers message builders, for the hand-rolled big-endian schema
// message (no arrow writer emits one).
import { Message, Schema as SchemaFB } from "apache-arrow/fb/Message_generated";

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
    stream(
      tableFromArrays(
        {
          id: vectorFromArray([1, 2, 3, 2, 1], new Int32()),
          // Default string vectors are dictionary-encoded (Utf8 + index).
          color: vectorFromArray(["red", "green", "red", null, "green"]),
        },
        {
          schema: new Schema([
            new Field("id", new Int32(), false),
            new Field("color", new Utf8(), true),
          ]),
        },
      ),
    ),
  ],

  ["bigendian.arrow", bigEndianSchemaMessage()],
]);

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
  const meta = builder.asUint8Array();
  const padded = meta.byteLength + ((8 - (meta.byteLength % 8)) % 8);
  const out = new Uint8Array(MAGIC.byteLength + 8 + padded);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(8, 0xffffffff, true);
  new DataView(out.buffer).setInt32(12, meta.byteLength, true);
  out.set(meta, 16);
  return out;
}

// --- write ---------------------------------------------------------------

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures");
await mkdir(outDir, { recursive: true });
for (const [name, bytes] of FIXTURES) {
  await writeFile(join(outDir, name), bytes);
  console.log(`wrote test/fixtures/${name} (${bytes.byteLength} bytes)`);
}