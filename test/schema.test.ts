import { test } from "node:test";
import assert from "node:assert/strict";
import { object, string, number, boolean, type Issue } from "../src/form/schema.ts";

test("string: type check and ok parse", () => {
  const s = string();
  assert.deepEqual(s.parse("hi"), { ok: true, value: "hi" });
  const bad = s.parse(5);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(bad.issues, [{ path: [], message: "Expected a string" }]);
});

test("string: min, max and email all report (non-fail-fast)", () => {
  const s = string().min(3).max(5).email();
  assert.equal(s.parse("ab").ok, false); // too short only
  const result = s.parse("abcdefghij");
  assert.equal(result.ok, false);
  if (!result.ok) {
    const messages = result.issues.map((i: Issue) => i.message);
    assert.deepEqual(messages, [
      "Must be at most 5 characters",
      "Must be a valid email",
    ]);
  }
  assert.deepEqual(s.parse("a@b.c"), { ok: true, value: "a@b.c" });
});

test("string: builders are immutable", () => {
  const base = string();
  const withMin = base.min(3);
  assert.notEqual(base, withMin);
  assert.equal(base.parse("ab").ok, true); // base unaffected
  assert.equal(withMin.parse("ab").ok, false);
});

test("number: type, min, max, optional", () => {
  const n = number().min(1).max(10);
  assert.equal(n.parse(5).ok, true);
  assert.equal(n.parse(0).ok, false);
  assert.equal(n.parse(11).ok, false);
  assert.equal(n.parse("5").ok, false);
  assert.equal(n.parse(Number.NaN).ok, false);
  const opt = n.optional();
  assert.deepEqual(opt.parse(undefined), { ok: true, value: undefined });
  assert.equal(opt.parse("x").ok, false);
});

test("boolean: type check and optional", () => {
  assert.deepEqual(boolean().parse(true), { ok: true, value: true });
  assert.equal(boolean().parse("true").ok, false);
  assert.deepEqual(boolean().optional().parse(undefined), { ok: true, value: undefined });
});

test("object: collects issues from every field with prefixed paths", () => {
  const schema = object({
    email: string().email(),
    age: number().min(18),
  });
  const result = schema.parse({ email: "nope", age: 12 });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.issues.map((i) => i.path.join(".")),
      ["email", "age"],
    );
  }
  assert.deepEqual(schema.parse({ email: "a@b.co", age: 30 }), {
    ok: true,
    value: { email: "a@b.co", age: 30 },
  });
});

test("object: missing required fields report; non-object input reports all fields", () => {
  const schema = object({ name: string(), n: number() });
  const result = schema.parse(undefined);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.issues.length, 2);
});

test("object: refine attributes cross-field issues and is immutable", () => {
  const base = object({
    password: string().min(1),
    confirm: string(),
  });
  const schema = base.refine("confirm", (v) =>
    v.password === v.confirm ? undefined : "Passwords must match",
  );
  assert.notEqual(base, schema);
  assert.equal(base.parse({ password: "a", confirm: "b" }).ok, true); // base has no refine
  const bad = schema.parse({ password: "a", confirm: "b" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(bad.issues, [{ path: ["confirm"], message: "Passwords must match" }]);
  assert.equal(schema.parse({ password: "a", confirm: "a" }).ok, true);
});

test("object: refine is skipped when a field fails, shape is exposed", () => {
  const schema = object({ a: string(), b: string() }).refine("a", () => "boom");
  const result = schema.parse({ a: 1, b: "x" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((i) => i.path.join(".")), ["a"]); // refine skipped
  }
  assert.equal(typeof schema.shape.a?.parse, "function");
});