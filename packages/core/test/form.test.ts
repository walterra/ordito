import { test } from "node:test";
import assert from "node:assert/strict";
import { createForm, type FieldAsyncValidator } from "../src/form/form.ts";
import { object, string, number } from "../src/form/schema.ts";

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

const emailSchema = () => object({ email: string().email(), age: number().min(18) });

test("form: sync validation runs on value change", async () => {
  const form = createForm(emailSchema(), { url: "/signup" });
  assert.equal(form.fields.email.error(), undefined);
  assert.equal(form.valid(), true);

  form.fields.email.value.set("nope");
  await settle();
  assert.equal(form.fields.email.error(), "Must be a valid email");
  assert.equal(form.valid(), false);

  form.fields.email.value.set("a@b.co");
  await settle();
  assert.equal(form.fields.email.error(), undefined);
  assert.equal(form.valid(), true);
  form.dispose();
});

test("form: error ranking client > async > server, resolved channels clear", async () => {
  const form = createForm(emailSchema(), { url: "/signup" });
  form.applyServerErrors({ email: "taken" });
  assert.equal(form.fields.email.error(), "taken"); // server only

  form.fields.email.setAsyncError("email unavailable");
  assert.equal(form.fields.email.error(), "email unavailable"); // async beats server

  form.fields.email.setAsyncError(undefined);
  assert.equal(form.fields.email.error(), "taken"); // async resolved -> server shows

  // An edit runs sync validation (client channel) and clears the stale server error.
  form.fields.email.value.set("nope");
  await settle();
  assert.equal(form.fields.email.error(), "Must be a valid email"); // client wins
  form.dispose();
});

test("form: dirty tracks value node versions, reset re-snapshots", async () => {
  const form = createForm(emailSchema(), { url: "/signup" });
  assert.equal(form.fields.email.dirty(), false);
  assert.equal(form.dirty(), false);

  form.fields.email.value.set("a@b.co");
  await settle();
  assert.equal(form.fields.email.dirty(), true);
  assert.equal(form.dirty(), true);

  // Version-based: reverting to the initial value does NOT clear dirty.
  form.fields.email.value.set(undefined);
  await settle();
  assert.equal(form.fields.email.dirty(), true);

  form.reset();
  assert.equal(form.fields.email.dirty(), false);
  assert.equal(form.dirty(), false);
  form.dispose();
});

test("form: validateAll runs refine rules and attributes them to their field", async () => {
  const schema = object({ password: string().min(1), confirm: string() }).refine("confirm", (v) =>
    v.password === v.confirm ? undefined : "Passwords must match",
  );
  const form = createForm(schema, { url: "/signup" });
  form.fields.password.value.set("hunter2");
  form.fields.confirm.value.set("hunter3");

  assert.equal(await form.validateAll(), false);
  assert.equal(form.fields.confirm.error(), "Passwords must match");
  assert.equal(form.fields.password.error(), undefined);

  form.fields.confirm.value.set("hunter2");
  assert.equal(await form.validateAll(), true);
  assert.equal(form.fields.confirm.error(), undefined);
  assert.equal(form.valid(), true);
  form.dispose();
});

test("form: async validator flow — validating flag, async channel, stale runs dropped", async () => {
  const resolvers: Array<(message: string | undefined) => void> = [];
  const form = createForm(emailSchema(), {
    url: "/signup",
    asyncValidators: {
      email: () => new Promise<string | undefined>((resolve) => resolvers.push(resolve)),
    },
  });
  assert.equal(form.fields.email.validating(), false);

  form.fields.email.value.set("a@b.co");
  await settle();
  assert.equal(resolvers.length, 1); // kicked by the value-change effect
  assert.equal(form.fields.email.validating(), true);

  const pending = form.validateAll(); // kicks one more run and awaits it
  await settle();
  assert.equal(resolvers.length, 2);
  resolvers[1]?.("already taken");
  assert.equal(await pending, false);
  assert.equal(form.fields.email.error(), "already taken"); // async channel
  assert.equal(form.fields.email.dirty(), true);

  // Resolve the stale run late: its result must be dropped.
  resolvers[0]?.("stale message");
  await settle();
  assert.equal(form.fields.email.error(), "already taken");
  assert.equal(form.fields.email.validating(), false);

  // A further change kicks a fresh run; its result lands in the async channel.
  form.fields.email.value.set("c@d.co");
  await settle();
  resolvers[2]?.("still taken");
  await settle();
  assert.equal(form.fields.email.validating(), false);
  assert.equal(form.fields.email.error(), "still taken");
  form.dispose();
});

test("form: submit ok path posts encoded values and returns parsed data", async () => {
  const calls: FetchCall[] = [];
  const form = createForm(emailSchema(), {
    url: "/signup",
    method: "PUT",
    fetchImpl: fakeFetch(200, { id: 1 }, calls),
  });
  form.fields.email.value.set("a@b.co");
  form.fields.age.value.set(30);

  const result = await form.submit();
  assert.deepEqual(result, { ok: true, data: { email: "a@b.co", age: 30 } });
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, "/signup");
  assert.equal(call.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(call.init.body)), { email: "a@b.co", age: 30 });
  assert.equal(form.busy(), false);
  form.dispose();
});

test("form: submit 422 applies server errors from the JSON body", async () => {
  const form = createForm(emailSchema(), {
    url: "/signup",
    fetchImpl: fakeFetch(422, { errors: { email: "already taken" } }),
  });
  form.fields.email.value.set("a@b.co");
  form.fields.age.value.set(30);
  await settle();

  const result = await form.submit();
  assert.deepEqual(result, { ok: false, errors: { email: "already taken" } });
  assert.equal(form.fields.email.error(), "already taken");
  assert.equal(form.valid(), false);
  assert.equal(form.busy(), false);
  form.dispose();
});

test("form: submit is blocked while invalid and busy toggles during flight", async () => {
  let release: (() => void) | undefined;
  const fetchImpl: typeof fetch = (async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const form = createForm(emailSchema(), { url: "/signup", fetchImpl });

  const invalid = await form.submit();
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.errors.email, "Expected a string"); // required, via validateAll's parse
  }

  form.fields.email.value.set("a@b.co");
  form.fields.age.value.set(30);
  await settle();
  const flight = form.submit();
  await settle();
  assert.equal(form.busy(), true);
  release?.();
  await flight;
  assert.equal(form.busy(), false);
  form.dispose();
});

test("form: reset restores values, touched, dirty and clears every channel", async () => {
  const form = createForm(emailSchema(), { url: "/signup" });
  form.fields.email.value.set("nope");
  await settle();
  form.applyServerErrors({ email: "taken" });
  form.touchAll();
  assert.equal(form.touched(), true);

  form.reset();
  assert.equal(form.fields.email.value(), undefined);
  assert.equal(form.fields.email.touched(), false);
  assert.equal(form.fields.email.dirty(), false);
  assert.equal(form.fields.email.error(), undefined);
  assert.equal(form.valid(), true);
  assert.equal(form.touched(), false);
  form.dispose();
});

test("form: dispose stops effects and invalidates in-flight validators", async () => {
  let calls = 0;
  const asyncValidators: { email?: FieldAsyncValidator<string> } = {
    email: async () => {
      calls += 1;
      return "async boom";
    },
  };
  const form = createForm(emailSchema(), { url: "/signup", asyncValidators });
  form.fields.email.value.set("a@b.co");
  await settle();
  assert.equal(calls, 1);

  form.dispose();
  form.fields.email.value.set("x@y.co"); // effect is gone; nothing runs
  await settle();
  assert.equal(calls, 1);
  // dispose is idempotent.
  form.dispose();
});