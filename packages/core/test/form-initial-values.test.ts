import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  array,
  boolean,
  compile,
  createForm,
  html,
  mount,
  number,
  object,
  signal,
  string,
} from "../src/index.ts";
import { settle } from "../src/testing/async.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

const S = "\uE000";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    host,
    fire(element: Element, type: string) {
      element.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

test("initialValues: scalar and falsy baselines are clean; reset preserves version-stamped dirty", async () => {
  const form = createForm(
    object({ name: string().min(2), age: number(), active: boolean() }),
    { url: "/people", initialValues: { name: "Ada", age: 0, active: false } },
  );

  assert.deepEqual(form.values(), { name: "Ada", age: 0, active: false });
  assert.equal(form.fields.name.value(), "Ada");
  assert.equal(form.fields.age.value(), 0);
  assert.equal(form.fields.active.value(), false);
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);
  await settle();
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);

  form.fields.name.value.set("Grace");
  await settle();
  assert.equal(form.fields.name.dirty(), true);
  assert.equal(form.fields.name.touched(), false);
  form.fields.name.value.set("Ada");
  await settle();
  // Dirty is a version stamp, not a deep-equality comparison.
  assert.equal(form.fields.name.dirty(), true);
  assert.equal(form.fields.name.touched(), false);

  form.fields.age.setAsyncError("async failure");
  form.applyServerErrors({ name: "server failure" });
  form.touchAll();
  assert.equal(form.touched(), true);
  form.reset();
  assert.deepEqual(form.values(), { name: "Ada", age: 0, active: false });
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);
  assert.equal(form.fields.name.error(), undefined);
  assert.equal(form.fields.age.error(), undefined);
  await settle();
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);
  assert.equal(form.fields.name.error(), undefined);
  form.dispose();
});

test("initialValues: nested objects, arrays, and array objects restore their complete baseline", async () => {
  const initialValues = {
    meta: { title: "Hello", count: 2 },
    tags: ["aa", "bb"],
    notes: [{ title: "One" }],
  };
  const expected = {
    meta: { title: "Hello", count: 2 },
    tags: ["aa", "bb"],
    notes: [{ title: "One" }],
  };
  const form = createForm(
    object({
      meta: object({ title: string().min(3), count: number() }),
      tags: array(string().min(2)),
      notes: array(object({ title: string().min(1) })),
    }),
    { url: "/structured", initialValues },
  );

  assert.deepEqual(form.values(), expected);
  assert.equal(form.fields.tags.items().length, 2);
  assert.equal(form.fields.notes.items()[0]?.fields.title.value(), "One");
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);

  // The baseline is a snapshot, not the caller's mutable object.
  initialValues.meta.title = "caller mutation";
  initialValues.tags.push("caller mutation");

  form.fields.meta.fields.title.value.set("Changed");
  form.fields.tags.removeAt(0);
  form.fields.tags.addItem("extra");
  form.fields.notes.addItem({ title: "Two" });
  form.touchAll();
  form.applyServerErrors({ "meta.title": "server", "tags.0": "server" });
  form.reset();

  assert.deepEqual(form.values(), expected);
  assert.equal(form.fields.tags.items().length, 2);
  assert.equal(form.fields.notes.items().length, 1);
  assert.equal(form.fields.meta.fields.title.value(), "Hello");
  assert.equal(form.fields.meta.fields.title.error(), undefined);
  assert.equal(form.fields.tags.error(), undefined);
  assert.equal(form.fields.notes.error(), undefined);
  assert.equal(form.fields.meta.touched(), false);
  assert.equal(form.fields.tags.touched(), false);
  assert.equal(form.fields.notes.touched(), false);
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);
  await settle();
  assert.deepEqual(form.values(), expected);
  assert.equal(form.dirty(), false);
  assert.equal(form.touched(), false);
  form.dispose();
});

test("initialValues: validation still runs explicitly and reset clears all error channels", async () => {
  const form = createForm(
    object({ name: string().min(3), tags: array(string().min(2)) }),
    { url: "/validated", initialValues: { name: "x", tags: ["a"] } },
  );

  // Construction establishes values, not presence errors; validateAll applies
  // the same full-schema rules as it does for an empty form.
  assert.equal(form.valid(), true);
  assert.equal(await form.validateAll(), false);
  assert.equal(form.fields.name.error(), "Must be at least 3 characters");
  assert.equal(form.fields.tags.error(), "Must be at least 2 characters");
  assert.equal(form.touched(), true);

  form.reset();
  assert.equal(form.fields.name.error(), undefined);
  assert.equal(form.fields.tags.error(), undefined);
  assert.equal(form.valid(), true);
  assert.equal(form.touched(), false);
  await settle();
  assert.equal(form.fields.name.error(), undefined);
  assert.equal(form.fields.tags.error(), undefined);

  form.fields.name.value.set("valid");
  await settle();
  assert.equal(form.fields.name.error(), undefined);
  assert.equal(form.fields.name.dirty(), true);
  assert.equal(form.fields.name.touched(), false);
  form.dispose();
});

test("reset invalidates stale async validation without disturbing a newer run", async () => {
  const resolvers: Array<(message: string | undefined) => void> = [];
  const form = createForm(object({ name: string() }), {
    url: "/async-reset",
    initialValues: { name: "initial" },
    asyncValidators: {
      name: () => new Promise<string | undefined>((resolve) => resolvers.push(resolve)),
    },
  });

  form.fields.name.value.set("first");
  await settle();
  assert.equal(resolvers.length, 1);
  assert.equal(form.fields.name.validating(), true);
  form.reset();
  assert.equal(form.fields.name.error(), undefined);
  assert.equal(form.fields.name.validating(), false);

  form.fields.name.value.set("second");
  await settle();
  assert.equal(resolvers.length, 2);
  assert.equal(form.fields.name.validating(), true);
  resolvers[0]?.("stale");
  await settle();
  assert.equal(form.fields.name.validating(), true);
  assert.equal(form.fields.name.error(), undefined);
  resolvers[1]?.("fresh");
  await settle();
  assert.equal(form.fields.name.error(), "fresh");
  assert.equal(form.fields.name.validating(), false);

  form.reset();
  assert.equal(form.fields.name.error(), undefined);
  form.dispose();
});

test("touch API and programmatic/server writes do not infer touched", async () => {
  const form = createForm(
    object({
      name: string(),
      meta: object({ title: string() }),
      tags: array(string()),
    }),
    {
      url: "/touch",
      initialValues: { name: "Ada", meta: { title: "Hello" }, tags: ["aa"] },
    },
  );

  form.fields.name.value.set("Grace");
  await settle();
  assert.equal(form.fields.name.dirty(), true);
  assert.equal(form.fields.name.touched(), false);
  assert.equal(form.setValues({ name: "Server", meta: { title: "Server" }, tags: ["bb"] }), true);
  await settle();
  assert.equal(form.fields.name.touched(), false);
  assert.equal(form.fields.meta.fields.title.touched(), false);
  assert.equal(form.fields.tags.items()[0]?.touched(), false);
  assert.equal(form.touched(), false);

  form.fields.meta.fields.title.touch();
  assert.equal(form.fields.meta.fields.title.touched(), true);
  assert.equal(form.fields.meta.touched(), true);
  assert.equal(form.touched(), true);
  assert.equal(form.fields.meta.fields.title.value(), "Server");
  form.reset();

  form.fields.tags.touch();
  assert.equal(form.fields.tags.items()[0]?.touched(), true);
  assert.equal(form.fields.tags.touched(), true);
  assert.equal(form.touched(), true);
  form.reset();
  assert.equal(form.fields.tags.touched(), false);
  assert.equal(form.touched(), false);
  form.dispose();
});

test("structured touched subscriptions observe descendants before first read", () => {
  const form = createForm(
    object({ meta: object({ title: string() }), tags: array(string()) }),
    { url: "/subscriptions", initialValues: { meta: { title: "Hello" }, tags: ["aa"] } },
  );
  let metaNotifications = 0;
  let tagNotifications = 0;
  const offMeta = form.fields.meta.touched.subscribe(() => {
    metaNotifications += 1;
  });
  const offTags = form.fields.tags.touched.subscribe(() => {
    tagNotifications += 1;
  });

  form.fields.meta.fields.title.touch();
  assert.equal(metaNotifications, 1);
  form.fields.tags.items()[0]?.touch();
  assert.equal(tagNotifications, 1);

  offMeta();
  offTags();
  form.dispose();
});

test("touchAll and reset propagate through an empty root object", () => {
  const form = createForm(object<Record<string, never>>({}), { url: "/empty" });
  assert.equal(form.touched(), false);
  form.touchAll();
  assert.equal(form.touched(), true);
  form.reset();
  assert.equal(form.touched(), false);
  form.dispose();
});

test("html two-way bindings touch on input/change only, including array items after reset", async () => {
  const { host, fire } = setupDom();
  const form = createForm(
    object({
      name: string(),
      email: string(),
      meta: object({ title: string() }),
      tags: array(string()),
    }),
    {
      url: "/dom",
      initialValues: {
        name: "Ada",
        email: "ada@example.com",
        meta: { title: "Hello" },
        tags: ["aa"],
      },
    },
  );
  const view = html`
    <input id="name" value=${form.fields.name.value} />
    <input id="email" value=${form.fields.email.value} />
    <input id="title" value=${form.fields.meta.fields.title.value} />
    <input id="tag" value=${form.fields.tags.items()[0]!.value} />
  `;
  const unmount = mount(view, host);
  const name = host.querySelector("#name") as HTMLInputElement;
  const email = host.querySelector("#email") as HTMLInputElement;
  const title = host.querySelector("#title") as HTMLInputElement;
  const tag = host.querySelector("#tag") as HTMLInputElement;

  assert.equal(name.value, "Ada");
  assert.equal(tag.value, "aa");
  form.fields.name.value.set("Programmatic");
  await settle();
  assert.equal(name.value, "Programmatic");
  assert.equal(form.fields.name.touched(), false);
  assert.equal(form.touched(), false);

  name.value = "Typed";
  fire(name, "input");
  assert.equal(form.fields.name.value(), "Typed");
  assert.equal(form.fields.name.touched(), true);
  assert.equal(form.fields.email.touched(), false);
  assert.equal(form.touched(), true);

  form.reset();
  assert.equal(name.value, "Ada");
  assert.equal(form.fields.name.touched(), false);
  email.value = "changed@example.com";
  fire(email, "change");
  assert.equal(form.fields.email.value(), "changed@example.com");
  assert.equal(form.fields.email.touched(), true);
  assert.equal(form.fields.name.touched(), false);

  form.reset();
  tag.value = "typed tag";
  fire(tag, "input");
  assert.equal(form.fields.tags.items()[0]?.value(), "typed tag");
  assert.equal(form.fields.tags.items()[0]?.touched(), true);
  assert.equal(form.fields.tags.touched(), true);
  assert.equal(form.touched(), true);
  form.reset();
  // Reset reconciles the existing item node, so this binding remains live.
  assert.equal(tag.value, "aa");
  assert.equal(form.fields.tags.items()[0]?.touched(), false);

  title.value = "Typed title";
  fire(title, "change");
  assert.equal(form.fields.meta.fields.title.value(), "Typed title");
  assert.equal(form.fields.meta.fields.title.touched(), true);
  assert.equal(form.fields.meta.touched(), true);
  assert.equal(form.touched(), true);
  form.reset();
  assert.equal(title.value, "Hello");
  assert.equal(form.fields.meta.touched(), false);
  assert.equal(form.touched(), false);

  unmount();
  form.dispose();
});

test("two-way input+change does not write the same value twice", () => {
  const { host, fire } = setupDom();
  const source = signal("a");
  const originalSet = source.set;
  let writes = 0;
  source.set = (next: string): void => {
    writes += 1;
    originalSet(next);
  };
  const view = html`<input value=${source} />`;
  const unmount = mount(view, host);
  const input = host.querySelector("input") as HTMLInputElement;

  input.value = "b";
  fire(input, "input");
  fire(input, "change");
  assert.equal(source.peek(), "b");
  assert.equal(writes, 1);

  input.value = "c";
  fire(input, "change");
  assert.equal(source.peek(), "c");
  assert.equal(writes, 2);
  unmount();
});

test("change-only bindings do not coerce non-string reactive values", () => {
  const { host, fire } = setupDom();
  const source = signal(1);
  const originalSet = source.set;
  let writes = 0;
  source.set = (next: number): void => {
    writes += 1;
    originalSet(next);
  };
  const unmount = mount(html`<input value=${source} />`, host);
  const input = host.querySelector("input") as HTMLInputElement;
  assert.equal(input.value, "1");
  fire(input, "change");
  assert.equal(source.peek(), 1);
  assert.equal(writes, 0);
  unmount();
});

test("compiled two-way bindings use the same event-only touch behavior", async () => {
  const { host, fire } = setupDom();
  const form = createForm(object({ name: string() }), {
    url: "/compiled",
    initialValues: { name: "Ada" },
  });
  const view = compile(`<input value="${S}0${S}" />`)([form.fields.name.value]);
  const unmount = mount(view, host);
  const input = host.querySelector("input") as HTMLInputElement;

  form.fields.name.value.set("Programmatic");
  await settle();
  assert.equal(input.value, "Programmatic");
  assert.equal(form.fields.name.touched(), false);
  input.value = "Typed";
  fire(input, "input");
  assert.equal(form.fields.name.value(), "Typed");
  assert.equal(form.fields.name.touched(), true);
  form.reset();
  assert.equal(input.value, "Ada");
  input.value = "Changed";
  fire(input, "change");
  assert.equal(form.fields.name.value(), "Changed");
  assert.equal(form.fields.name.touched(), true);

  unmount();
  form.dispose();
});
