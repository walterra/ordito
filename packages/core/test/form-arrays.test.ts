/**
 * form arrays & nesting — issue #17.
 *
 * Covers `array(item)` schemas, nested object fields with per-path ranked
 * errors, server errors applied by dotted path, dirty tracking across
 * structural edits, and the boundary-parser interop hook (with a toy
 * external parser defined right here — ordito itself imports no parser).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createForm, type BoundaryParse } from "../src/form/form.ts";
import { array, isArraySchema, object, string } from "../src/form/schema.ts";

/** Let microtasks (scheduler flush) and pending validators settle. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface FetchCall {
  url: string;
  init: RequestInit;
}

function fakeFetch(status: number, body: unknown, calls?: FetchCall[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls?.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

// ---------------------------------------------------------------------------
// Schema level
// ---------------------------------------------------------------------------

test("schema: array reports every bad item at its index path", () => {
  const result = array(string().min(2)).parse(["ok", "x", 5]);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.issues.map((issue) => issue.path),
      [["1"], ["2"]],
    );
    assert.equal(result.issues[0]?.message, "Must be at least 2 characters");
    assert.equal(result.issues[1]?.message, "Expected a string");
  }
  assert.equal(array(string()).parse([]).ok, true);
  assert.equal(array(string()).parse("nope").ok, false);
});

test("schema: array issues join into dotted paths inside objects", () => {
  const schema = object({
    tags: array(string().min(2)),
    notes: array(object({ title: string().min(1) })),
  });
  const result = schema.parse({
    tags: ["ok", "x"],
    notes: [{ title: "a" }, { title: "b" }, { title: "" }],
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.issues.map((issue) => issue.path.join(".")),
      ["tags.1", "notes.2.title"],
    );
  }
});

test("schema: array min/max apply at the array path", () => {
  const result = array(string()).min(2).parse(["a"]);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.path), [[]]);
    assert.equal(result.issues[0]?.message, "Must have at least 2 items");
  }
  assert.equal(array(string()).max(1).parse(["a", "b"]).ok, false);
});

// ---------------------------------------------------------------------------
// Dynamic list: addItem / removeAt / per-item validation
// ---------------------------------------------------------------------------

test("form arrays: dynamic tags list validates per item", async () => {
  const form = createForm(object({ title: string().min(1), tags: array(string().min(2)) }), {
    url: "/todos",
  });
  const tags = form.fields.tags;

  tags.addItem("a");
  assert.equal(tags.items().length, 1);
  assert.equal(tags.items()[0]?.error(), "Must be at least 2 characters");

  // Editing an item re-validates just that item's channel.
  tags.items()[0]?.value.set("ab");
  await settle();
  assert.equal(tags.items()[0]?.error(), undefined);

  tags.addItem("ok");
  // A freshly added empty item carries no error until validateAll: presence
  // is validateAll's job, like cleared flat fields.
  tags.addItem();
  assert.equal(tags.items().length, 3);
  assert.equal(tags.items()[2]?.error(), undefined);

  form.fields.title.value.set("Todo");
  await settle();
  assert.equal(await form.validateAll(), false);
  assert.equal(tags.items()[2]?.error(), "Expected a string");
  assert.equal(tags.error(), "Expected a string"); // aggregates the first item error

  tags.items()[2]?.value.set("cc");
  await settle();
  assert.equal(await form.validateAll(), true);
  assert.equal(form.valid(), true);

  // removeAt drops the item and its channels.
  tags.removeAt(2);
  assert.equal(tags.items().length, 2);
  assert.equal(tags.error(), undefined);
  form.dispose();
});

test("form arrays: dirty state survives structural edits", async () => {
  const form = createForm(object({ tags: array(string()) }), { url: "/tags" });
  const tags = form.fields.tags;
  assert.equal(tags.dirty(), false);
  assert.equal(form.dirty(), false);

  // A structural edit stamps the container: the form is dirty immediately.
  tags.addItem("one");
  assert.equal(tags.dirty(), true);
  assert.equal(form.dirty(), true);

  const item = tags.items()[0];
  item?.value.set("uno");
  assert.equal(item?.dirty(), true);

  // Structural edits bump the container but never clear item dirtiness.
  tags.addItem();
  assert.equal(item?.dirty(), true);
  assert.equal(tags.dirty(), true);
  tags.removeAt(1);
  assert.equal(item?.dirty(), true);
  assert.equal(tags.dirty(), true);

  // Version-stamp semantics: reverting a value does not clear dirty.
  item?.value.set(undefined);
  assert.equal(item?.dirty(), true);

  // Only reset re-snapshots.
  form.reset();
  assert.equal(tags.items().length, 0);
  assert.equal(tags.dirty(), false);
  assert.equal(form.dirty(), false);
  form.dispose();
});

test("form arrays: seeded items start clean and flow into values", () => {
  const form = createForm(object({ tags: array(string()) }), { url: "/tags" });
  const seeded = form.fields.tags.addItem("imported");
  assert.equal(seeded.dirty(), false); // the seed is the item's initial state
  assert.equal(form.dirty(), true); // but the structural edit dirtied the form
  assert.deepEqual(form.values(), { tags: ["imported"] });
  form.dispose();
});

// ---------------------------------------------------------------------------
// Server errors by path
// ---------------------------------------------------------------------------

test("form arrays: server errors apply by dotted path", async () => {
  const form = createForm(object({ tags: array(string().min(2)) }), { url: "/tags" });
  const tags = form.fields.tags;
  tags.addItem("aa");
  tags.addItem("bb");
  await settle();

  form.applyServerErrors({ "tags.1": "too short" });
  assert.equal(tags.items()[1]?.error(), "too short");
  assert.equal(tags.items()[0]?.error(), undefined);

  // Unmentioned paths clear; the array's own channel addresses `tags` itself.
  form.applyServerErrors({ tags: "need at least one tag" });
  assert.equal(tags.error(), "need at least one tag");
  assert.equal(tags.items()[1]?.error(), undefined);

  // Per-path precedence: client > async > server.
  form.applyServerErrors({ "tags.0": "reserved" });
  assert.equal(tags.items()[0]?.error(), "reserved");
  tags.items()[0]?.setAsyncError("tag service unavailable");
  assert.equal(tags.items()[0]?.error(), "tag service unavailable");
  tags.items()[0]?.setAsyncError(undefined);
  assert.equal(tags.items()[0]?.error(), "reserved");
  // An edit runs sync validation (client channel) and clears the stale server error.
  tags.items()[0]?.value.set("c");
  await settle();
  assert.equal(tags.items()[0]?.error(), "Must be at least 2 characters");
  form.dispose();
});

test("form arrays: submit 422 applies path-keyed server errors", async () => {
  const form = createForm(object({ tags: array(string().min(2)) }), {
    url: "/tags",
    fetchImpl: fakeFetch(422, { errors: { "tags.0": "reserved" } }),
  });
  form.fields.tags.addItem("aa");
  await settle();

  const result = await form.submit();
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.errors, { "tags.0": "reserved" });
  assert.equal(form.fields.tags.items()[0]?.error(), "reserved");
  form.dispose();
});

// ---------------------------------------------------------------------------
// Nested objects: one ranked channel per leaf path
// ---------------------------------------------------------------------------

test("form: nested object fields surface errors per path with ranking", async () => {
  const form = createForm(
    object({ meta: object({ title: string().min(3), kind: string() }) }),
    { url: "/docs" },
  );
  const title = form.fields.meta.fields.title;

  // An edit on the leaf validates the leaf; the group aggregates.
  title.value.set("ab");
  await settle();
  assert.equal(title.error(), "Must be at least 3 characters");
  assert.equal(form.fields.meta.error(), "Must be at least 3 characters");
  assert.equal(form.valid(), false);
  assert.equal(form.fields.meta.dirty(), true);

  // Same precedence as flat fields, per path: client > async > server.
  title.value.set("abc");
  await settle();
  form.applyServerErrors({ "meta.title": "taken" });
  assert.equal(title.error(), "taken");
  title.setAsyncError("linter offline");
  assert.equal(title.error(), "linter offline");
  title.setAsyncError(undefined);
  assert.equal(title.error(), "taken");
  title.value.set("xy");
  await settle();
  assert.equal(title.error(), "Must be at least 3 characters"); // client wins, server cleared
  form.dispose();
});

test("form: structured items validate per path and renumber on removeAt", async () => {
  const form = createForm(object({ notes: array(object({ title: string().min(1) })) }), {
    url: "/notes",
  });
  const notes = form.fields.notes;
  notes.addItem();
  notes.addItem();

  const second = notes.items()[1];
  assert.equal(second?.fields.title.error(), undefined);
  second?.fields.title.value.set("");
  await settle();
  assert.equal(second?.fields.title.error(), "Must be at least 1 characters");
  assert.equal(notes.error(), "Must be at least 1 characters");

  // Removing the first item shifts paths: the error follows to notes.0.title.
  notes.removeAt(0);
  assert.equal(notes.items().length, 1);
  assert.equal(notes.items()[0]?.fields.title.error(), "Must be at least 1 characters");
  assert.equal(await form.validateAll(), false);
  form.dispose();
});

// ---------------------------------------------------------------------------
// Boundary-parser interop: no dependency, user-supplied hook
// ---------------------------------------------------------------------------

type TodoPayload = { title: string; tags: string[] };

/**
 * A toy external boundary parser — stands in for pi-schema/zod and lives
 * only in this test file. Same shape the `parse` hook accepts.
 */
const toyParse = (raw: unknown): { ok: true; value: TodoPayload } | { ok: false; errors: Record<string, string> } => {
  const errors: Record<string, string> = {};
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, errors: { ".": "payload must be an object" } };
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.title !== "string" || record.title.length === 0) {
    errors.title = "title is required";
  }
  if (!Array.isArray(record.tags)) {
    errors.tags = "tags must be an array";
  } else {
    record.tags.forEach((tag, index) => {
      if (typeof tag !== "string" || tag.length < 2) {
        errors[`tags.${index}`] = "tag too short";
      }
    });
  }
  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, value: { title: record.title as string, tags: [...(record.tags as string[])] } };
};

test("form: external parse adapter gates setValues — invalid lands in channels", () => {
  const form = createForm(object({ title: string(), tags: array(string().min(2)) }), {
    url: "/todos",
    parse: toyParse,
  });

  // Invalid external payload: nothing flows, errors land per path.
  assert.equal(form.setValues({ title: "", tags: "nope" }), false);
  assert.equal(form.fields.title.error(), "title is required");
  assert.equal(form.fields.tags.error(), "tags must be an array");
  assert.equal(form.fields.tags.items().length, 0);
  assert.equal(form.valid(), false);

  // Item-level errors address existing items by index path.
  assert.equal(form.setValues({ title: "Ship it", tags: ["aa", "bb"] }), true);
  assert.equal(form.setValues({ title: "Ship it", tags: ["aa", "z"] }), false);
  assert.equal(form.fields.tags.items()[1]?.error(), "tag too short");
  assert.equal(form.fields.tags.items()[0]?.error(), undefined);
  form.dispose();
});

test("form: external parse adapter — valid payload flows into the tree", async () => {
  const form = createForm(object({ title: string(), tags: array(string().min(2)) }), {
    url: "/todos",
    parse: toyParse,
  });

  assert.equal(form.setValues({ title: "", tags: "nope" }), false); // dirties channels first
  assert.equal(form.setValues({ title: "Ship it", tags: ["aa", "bb"] }), true);
  assert.deepEqual(form.values(), { title: "Ship it", tags: ["aa", "bb"] });
  assert.equal(form.fields.tags.items().length, 2);
  assert.equal(form.fields.tags.items()[1]?.value(), "bb");
  await settle(); // value-change effects clear the stale client channels
  assert.equal(form.valid(), true);

  // A shorter payload rebuilds the list structurally.
  assert.equal(form.setValues({ title: "Ship it", tags: ["cc"] }), true);
  assert.equal(form.fields.tags.items().length, 1);
  assert.equal(form.fields.tags.items()[0]?.value(), "cc");
  assert.deepEqual(form.values(), { title: "Ship it", tags: ["cc"] });
  form.dispose();
});

test("form: internal schema gates setValues when no hook is given", async () => {
  const form = createForm(object({ title: string().min(3) }), { url: "/p" });
  assert.equal(form.setValues({ title: 5 }), false);
  assert.equal(form.fields.title.error(), "Expected a string");
  assert.equal(form.setValues({ title: "ab" }), false);
  assert.equal(form.fields.title.error(), "Must be at least 3 characters");
  assert.equal(form.setValues({ title: "abc" }), true);
  assert.equal(form.fields.title.value(), "abc");
  await settle(); // the value-change effect re-runs sync validation
  assert.equal(form.fields.title.error(), undefined);
  form.dispose();
});

test("form: boundary hook gates submit as a pre-check", async () => {
  const calls: FetchCall[] = [];
  const strict: BoundaryParse<{ title: string }> = (raw) => {
    const record = raw as Record<string, unknown>;
    if (typeof record.title !== "string" || record.title.length < 5) {
      return { ok: false, errors: { title: "too short for the external parser" } };
    }
    return { ok: true, value: { title: record.title } };
  };
  const form = createForm(object({ title: string() }), {
    url: "/todos",
    fetchImpl: fakeFetch(200, {}, calls),
    parse: strict,
  });

  // Internally valid ("hi"), externally rejected: submit is blocked.
  form.fields.title.value.set("hi");
  await settle();
  const blocked = await form.submit();
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.deepEqual(blocked.errors, { title: "too short for the external parser" });
  assert.equal(form.fields.title.error(), "too short for the external parser");
  assert.equal(calls.length, 0);

  // A valid edit clears the client channel and the pre-check passes.
  form.fields.title.value.set("hello");
  await settle();
  const ok = await form.submit();
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  form.dispose();
});
// ---------------------------------------------------------------------------
// Optional arrays & empty arrays — issue #73
// ---------------------------------------------------------------------------

test("schema: array().optional() keeps the array brand and tolerates undefined", () => {
  const optional = array(string().min(2)).optional();
  assert.equal(isArraySchema(optional), true); // branded: buildNode sees an array
  assert.deepEqual(optional.parse(undefined), { ok: true, value: undefined });
  assert.equal(optional.parse(["ok"]).ok, true);
  assert.equal(optional.parse("nope").ok, false); // still delegates to the array rules
});

test("form: optional array field is a real ArrayFieldApi (issue #73)", () => {
  const form = createForm(object({ tags: array(string().min(1)).optional() }), { url: "/x" });
  const tags = form.fields.tags;
  assert.equal(typeof tags.addItem, "function");
  assert.equal(typeof tags.removeAt, "function");
  assert.equal(tags.items().length, 0);
  const item = tags.addItem("a");
  assert.equal(tags.items().length, 1);
  assert.equal(item.value(), "a");
  form.dispose();
});

test("form: empty required array validates as an empty array (issue #73)", async () => {
  const form = createForm(object({ tags: array(string().min(1)) }), { url: "/x" });
  // An empty array collects as [], not as a missing value: no "Expected an array".
  assert.deepEqual(form.values(), { tags: [] });
  assert.equal(await form.validateAll(), true);
  assert.equal(form.fields.tags.error(), undefined);

  // Adding an item keeps validation working; a min(1) violation still reports.
  const minForm = createForm(object({ tags: array(string()).min(1) }), { url: "/y" });
  assert.equal(await minForm.validateAll(), false);
  assert.equal(minForm.fields.tags.error(), "Must have at least 1 items");
  minForm.fields.tags.addItem("a");
  assert.equal(await minForm.validateAll(), true);
  form.dispose();
  minForm.dispose();
});

test("form: empty optional array collects as [] and validates", async () => {
  const form = createForm(object({ tags: array(string().min(1)).optional() }), { url: "/x" });
  // Documented semantics: an empty (optional or required) array field
  // collects as []; the optional schema accepts it untouched.
  assert.deepEqual(form.values(), { tags: [] });
  assert.equal(await form.validateAll(), true);
  assert.equal(form.valid(), true);

  // An optional array whose item schema declares min(1) still fails when
  // empty: the collected [] flows into the array's own min rule.
  const minForm = createForm(object({ tags: array(string()).min(1).optional() }), { url: "/y" });
  assert.equal(await minForm.validateAll(), false);
  assert.equal(minForm.fields.tags.error(), "Must have at least 1 items");
  minForm.fields.tags.addItem("a");
  assert.equal(await minForm.validateAll(), true);
  minForm.dispose();
  form.dispose();
});

test("form: optional array addItem/removeAt round-trip flows into collect/values", async () => {
  const form = createForm(object({ tags: array(string().min(2)).optional() }), { url: "/x" });
  const tags = form.fields.tags;
  tags.addItem("aa");
  tags.addItem("bb");
  assert.deepEqual(form.values(), { tags: ["aa", "bb"] });
  assert.equal(tags.items().length, 2);

  // Per-item channels still rank under an optional array.
  tags.items()[1]?.value.set("c");
  await settle();
  assert.equal(tags.items()[1]?.error(), "Must be at least 2 characters");
  assert.equal(tags.error(), "Must be at least 2 characters");

  tags.removeAt(0);
  assert.deepEqual(form.values(), { tags: ["c"] });
  assert.equal(tags.items().length, 1);
  assert.equal(await form.validateAll(), false);

  tags.items()[0]?.value.set("cc");
  assert.equal(await form.validateAll(), true);
  assert.deepEqual(form.values(), { tags: ["cc"] });
  form.dispose();
});
