/**
 * field(type: "checkbox") — the boolean field (#124): the label wraps the
 * control, checking unchecking drives the form field two-ways, dirty
 * tracking and the ranked error channel + aria wiring behave exactly as
 * for the typed inputs, and `boolean()` schemas validate through
 * `createForm`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { boolean, createForm, object, string, type FormApi } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { field } from "../src/field.ts";
import { setup } from "./helpers.ts";

type AuthValues = { email: string; remember: boolean };

function makeForm(): FormApi<AuthValues> {
  return createForm(object({ email: string(), remember: boolean() }), {
    url: "/api/login",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
}

test("field checkbox: renders a checkbox whose label wraps the control", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "remember", label: "Remember me", type: "checkbox" }),
    { container: host },
  );

  const wrapper = host.querySelector<HTMLElement>(".oc-field")!;
  assert.equal(wrapper.classList.contains("oc-field--checkbox"), true);
  const label = wrapper.querySelector("label")!;
  const input = label.querySelector<HTMLInputElement>("input")!;
  assert.ok(input, "the label wraps the control");
  assert.equal(input.getAttribute("type"), "checkbox");
  assert.ok(input.classList.contains("oc-field__input"));
  assert.match(input.id, /^oc-field-\d+$/);
  assert.equal(label.textContent?.trim(), "Remember me");
  assert.equal(input.checked, false, "an untouched boolean field renders unchecked");

  dispose();
  form.dispose();
});

test("field checkbox: two-way binding — checking drives the form, form drives the control", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "remember", label: "Remember me", type: "checkbox" }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;

  // DOM -> form: clicking the checkbox writes a real boolean.
  userEvent.click(input);
  await settle();
  assert.equal(form.fields.remember.value.peek(), true);

  userEvent.click(input);
  await settle();
  assert.equal(form.fields.remember.value.peek(), false);

  // Form -> DOM: form-side writes (reset/server flows) move the control.
  form.fields.remember.value.set(true);
  await settle();
  assert.equal(input.checked, true);

  form.reset();
  await settle();
  assert.equal(input.checked, false, "reset clears the checked state");
  assert.equal(form.fields.remember.value.peek(), undefined);

  dispose();
  form.dispose();
});

test("field checkbox: DOM changes touch, while initialization and programmatic writes do not", async () => {
  const { host } = setup();
  const form = createForm(object({ email: string(), remember: boolean() }), {
    url: "/api/login",
    initialValues: { email: "ada@example.com", remember: false },
  });
  const { dispose } = render(
    () => field({ form, name: "remember", label: "Remember me", type: "checkbox" }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;

  assert.equal(input.checked, false);
  assert.equal(form.fields.remember.touched(), false);
  form.fields.remember.value.set(true);
  await settle();
  assert.equal(input.checked, true);
  assert.equal(form.fields.remember.touched(), false);
  assert.equal(form.touched(), false);

  userEvent.click(input);
  await settle();
  assert.equal(form.fields.remember.value.peek(), false);
  assert.equal(form.fields.remember.touched(), true);
  assert.equal(form.touched(), true);

  form.reset();
  await settle();
  assert.equal(input.checked, false);
  assert.equal(form.fields.remember.value.peek(), false);
  assert.equal(form.fields.remember.touched(), false);
  assert.equal(form.touched(), false);

  dispose();
  form.dispose();
});

test("field checkbox: dirty tracking follows check/uncheck", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "remember", label: "Remember me", type: "checkbox" }),
    { container: host },
  );
  const wrapper = host.querySelector<HTMLElement>(".oc-field")!;
  const input = host.querySelector<HTMLInputElement>("input")!;

  assert.equal(wrapper.classList.contains("oc-field--dirty"), false);
  assert.equal(wrapper.querySelector(".oc-field__dirty")!.hasAttribute("hidden"), true);

  userEvent.click(input);
  await settle();
  assert.equal(wrapper.classList.contains("oc-field--dirty"), true);
  assert.equal(wrapper.querySelector(".oc-field__dirty")!.hasAttribute("hidden"), false);

  // Unchecking is an edit too — the form is dirty relative to its snapshot.
  userEvent.click(input);
  await settle();
  assert.equal(wrapper.classList.contains("oc-field--dirty"), true);

  dispose();
  form.dispose();
});

test("field checkbox: ranked error channel and aria wiring", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "remember", label: "Remember me", type: "checkbox" }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;
  const error = host.querySelector<HTMLElement>(".oc-field__error")!;
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(input.getAttribute("aria-describedby"), error.id);

  // Client (sync) beats server.
  form.fields.remember.setAsyncError("async says no");
  form.fields.remember.setServerError("server says no");
  await settle();
  assert.equal(error.textContent, "async says no");
  assert.equal(input.getAttribute("aria-invalid"), "true");

  form.fields.remember.setAsyncError(undefined);
  await settle();
  assert.equal(error.textContent, "server says no");

  form.fields.remember.setServerError(undefined);
  await settle();
  assert.equal(error.textContent, "");
  assert.equal(input.getAttribute("aria-invalid"), null);

  dispose();
  form.dispose();
});

test("field checkbox: forwarded control attributes stay a checkbox-shaped subset", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () =>
      field({
        form,
        name: "remember",
        label: "Remember me",
        type: "checkbox",
        control: { name: "remember", autocomplete: "off", autofocus: true, disabled: true },
      }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;
  assert.equal(input.getAttribute("name"), "remember");
  assert.equal(input.getAttribute("autocomplete"), "off");
  assert.equal(input.getAttribute("autofocus"), "true");
  assert.equal(input.getAttribute("disabled"), "true");
  // Text-only attributes have no meaning on a checkbox and stay absent.
  for (const attr of ["maxlength", "min", "max", "placeholder"]) {
    assert.equal(input.hasAttribute(attr), false, `${attr} absent on checkbox`);
  }

  dispose();
  form.dispose();
});

test("field checkbox: ref fires with the checkbox element, null on dispose", async () => {
  const { host } = setup();
  const form = makeForm();
  const seen: Array<HTMLTextAreaElement | HTMLInputElement | null> = [];
  const { dispose } = render(
    () =>
      field({
        form,
        name: "remember",
        label: "Remember me",
        type: "checkbox",
        ref: (el) => seen.push(el),
      }),
    { container: host },
  );
  await settle();
  assert.equal(seen.length, 1);
  assert.equal(seen[0], host.querySelector("input"));
  dispose();
  assert.equal(seen[1], null);
  form.dispose();
});

test("createForm boolean(): schema semantics for a checkbox field", async () => {
  const form = makeForm();
  // An untouched boolean field holds undefined and carries no client error
  // (presence is validateAll's job — same rule as every scalar field).
  assert.equal(form.fields.remember.value.peek(), undefined);
  await settle();
  assert.equal(form.fields.remember.error.peek(), undefined);

  // A required boolean() accepts true AND false — the schema gates type,
  // not truthiness.
  form.fields.remember.value.set(false);
  await settle();
  assert.equal(form.fields.remember.error.peek(), undefined);
  assert.equal(form.fields.remember.dirty.peek(), true);

  form.fields.remember.value.set(true);
  await settle();
  assert.equal(form.fields.remember.error.peek(), undefined);

  // Untouched-required presence only surfaces on the full parse.
  const untouched = createForm(object({ remember: boolean() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  assert.equal(await untouched.validateAll(), false);
  assert.equal(untouched.fields.remember.error.peek(), "Expected a boolean");
  untouched.dispose();

  // And once it holds a boolean, the required schema is satisfied.
  untouched.fields.remember.value.set(false);
  assert.equal(await untouched.validateAll(), true);
  untouched.dispose();
  form.dispose();
});