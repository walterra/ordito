/**
 * `boolean()` schema members through `createForm` (issue #124): the
 * declared semantics, kept minimal and consistent with the scalar-field
 * rules —
 *
 * - an untouched boolean field holds `undefined` and carries no client
 *   error (presence is `validateAll`' job — a cleared field carries no
 *   error, exactly like every other scalar);
 * - the schema gates TYPE, not truthiness: `true` and `false` are both
 *   valid values of a required `boolean()`;
 * - the value signal is writable with real booleans in both directions
 *   (`FieldApiFor<boolean>` stays non-distributive, so `set(true)` /
 *   `set(false)` typecheck);
 * - dirty tracking is version-stamped like every scalar: any check or
 *   uncheck edit marks the field dirty until `reset()`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { boolean, createForm, object, string } from "../src/index.ts";

function makeForm() {
  return createForm(object({ email: string(), remember: boolean() }), {
    url: "/api/login",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
}

test("form boolean: an untouched field holds undefined and carries no client error", async () => {
  const form = makeForm();
  assert.equal(form.fields.remember.value.peek(), undefined);
  assert.equal(form.fields.remember.error.peek(), undefined);
  assert.equal(form.fields.remember.dirty.peek(), false);
  await settle();
  assert.equal(form.fields.remember.error.peek(), undefined, "no per-change error while undefined");
  form.dispose();
});

test("form boolean: the schema gates type, not truthiness — true and false both validate", async () => {
  const form = makeForm();
  form.fields.remember.value.set(true);
  await settle();
  assert.equal(form.fields.remember.value.peek(), true);
  assert.equal(form.fields.remember.error.peek(), undefined);

  form.fields.remember.value.set(false);
  await settle();
  assert.equal(form.fields.remember.value.peek(), false, "false is a value, not an absence");
  assert.equal(form.fields.remember.error.peek(), undefined);
  assert.equal(form.fields.remember.dirty.peek(), true);
  form.dispose();
});

test("form boolean: presence of a required boolean surfaces only on the full parse", async () => {
  const form = makeForm();
  assert.equal(await form.validateAll(), false);
  assert.equal(form.fields.remember.error.peek(), "Expected a boolean");
  // The full parse clears it once the field holds a boolean.
  form.fields.remember.value.set(false);
  form.fields.email.value.set("ada@example.com");
  assert.equal(await form.validateAll(), true);
  assert.equal(form.fields.remember.error.peek(), undefined);
  form.dispose();
});

test("form boolean: dirty is version-stamped — edits stick, reset clears", async () => {
  const form = makeForm();
  form.fields.remember.value.set(true);
  assert.equal(form.fields.remember.dirty.peek(), true);
  // Unchecking is an edit back, not a return to the initial state.
  form.fields.remember.value.set(false);
  assert.equal(form.fields.remember.dirty.peek(), true);
  form.reset();
  assert.equal(form.fields.remember.dirty.peek(), false);
  assert.equal(form.fields.remember.value.peek(), undefined);
  form.dispose();
});

test("form boolean: an optional boolean field flows through setValues/collect", () => {
  const form = createForm(object({ remember: boolean().optional() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  assert.equal(form.setValues({ remember: false }), true);
  assert.equal(form.fields.remember.value.peek(), false);
  assert.deepEqual(form.values.peek(), { remember: false });
  form.dispose();
});

/** Let microtasks (scheduler flush) settle — same pattern as form.test.ts. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));