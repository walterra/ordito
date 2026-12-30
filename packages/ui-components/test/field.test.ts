/**
 * field: renders a createForm field (label + two-way control + ranked
 * error channel + dirty indicator); errors update reactively; the dirty
 * indicator toggles; aria wiring is present.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createForm, html, object, string, type FormApi } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { field, type FieldControlAttributes } from "../src/field.ts";
import { setup } from "./helpers.ts";

type Values = { email: string };

function makeForm(): FormApi<Values> {
  return createForm(object({ email: string() }), {
    url: "/api/signup",
    // Never fetches; a stub keeps the form self-contained.
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
}

test("field: two-way binds the control; dirty indicator toggles", async () => {
  const { document, host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "email", label: "Email", type: "email" }),
    { container: host },
  );

  const wrapper = host.querySelector<HTMLElement>(".oc-field")!;
  const label = wrapper.querySelector("label")!;
  const input = wrapper.querySelector<HTMLInputElement>("input")!;
  assert.equal(label.textContent, "Email");
  assert.equal(label.getAttribute("for"), input.id);
  assert.equal(input.getAttribute("type"), "email");

  // Clean state: no dirty class, indicator hidden.
  assert.equal(wrapper.classList.contains("oc-field--dirty"), false);
  assert.equal(wrapper.querySelector(".oc-field__dirty")!.hasAttribute("hidden"), true);

  userEvent.type(input, "ada@example.com");
  await settle();

  assert.equal(form.fields.email.value.peek(), "ada@example.com");
  assert.equal(wrapper.classList.contains("oc-field--dirty"), true);
  assert.equal(wrapper.querySelector(".oc-field__dirty")!.hasAttribute("hidden"), false);

  dispose();
  form.dispose();
});

test("field: DOM events touch the form field while programmatic writes stay untouched", async () => {
  const { host, window, fire } = setup();
  const form = createForm(object({ email: string() }), {
    url: "/api/signup",
    initialValues: { email: "ada@example.com" },
  });
  const { dispose } = render(
    () => field({ form, name: "email", label: "Email", type: "email" }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;

  assert.equal(form.fields.email.touched(), false);
  form.fields.email.value.set("programmatic@example.com");
  await settle();
  assert.equal(input.value, "programmatic@example.com");
  assert.equal(form.fields.email.touched(), false);

  userEvent.type(input, "x");
  await settle();
  assert.equal(form.fields.email.touched(), true);
  form.reset();
  await settle();
  assert.equal(form.fields.email.touched(), false);
  assert.equal(input.value, "ada@example.com");

  input.value = "changed@example.com";
  fire(input, new window.Event("change", { bubbles: true }));
  await settle();
  assert.equal(form.fields.email.value.peek(), "changed@example.com");
  assert.equal(form.fields.email.touched(), true);

  dispose();
  form.dispose();
});

test("field: per-field server error renders reactively; clearing it removes the message", async () => {
  const { document, host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () => field({ form, name: "email", label: "Email" }),
    { container: host },
  );

  const wrapper = host.querySelector<HTMLElement>(".oc-field")!;
  const error = wrapper.querySelector<HTMLElement>(".oc-field__error")!;
  const input = wrapper.querySelector<HTMLInputElement>("input")!;
  assert.equal(error.textContent, "");
  assert.equal(input.getAttribute("aria-invalid"), null);

  form.fields.email.setServerError("Email already taken");
  await settle();

  assert.equal(error.textContent, "Email already taken");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(input.getAttribute("aria-describedby"), error.id);

  // The ranked channel clears when the server error resolves.
  form.fields.email.setServerError(undefined);
  await settle();
  assert.equal(error.textContent, "");
  assert.equal(input.getAttribute("aria-invalid"), null);

  dispose();
  form.dispose();
});

test("field: ranked channel — client beats async, async beats server", async () => {
  const { host } = setup();
  const schemaForm = createForm(object({ email: string().min(5) }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const { dispose } = render(
    () => field({ form: schemaForm, name: "email", label: "Email" }),
    { container: host },
  );
  const error = host.querySelector<HTMLElement>(".oc-field__error")!;
  const input = host.querySelector<HTMLInputElement>("input")!;

  // A too-short value trips the sync (client) validator.
  userEvent.type(input, "ab");
  await settle();
  const client = await schemaForm.fields.email.validate();
  await settle();
  assert.notEqual(client, undefined, "client rule fired");
  assert.equal(error.textContent, client, "client error rendered");

  // Async and server channels lose to the client channel.
  schemaForm.fields.email.setAsyncError("async says no");
  await settle();
  assert.equal(error.textContent, client, "client outranks async");
  schemaForm.fields.email.setServerError("server says no");
  await settle();
  assert.equal(error.textContent, client, "client outranks server");

  // Fix the value: the client channel clears with it.
  userEvent.type(input, "cdefgh");
  await settle();
  schemaForm.fields.email.setAsyncError(undefined);
  schemaForm.fields.email.setServerError(undefined);
  await settle();
  assert.equal(error.textContent, "", "all channels clear on a valid value");

  dispose();
  schemaForm.dispose();
});

test("field: textarea type wires two-way too", async () => {
  const { host } = setup();
  const form = createForm(object({ bio: string() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const { dispose } = render(
    () => field({ form, name: "bio", label: "Bio", type: "textarea" }),
    { container: host },
  );
  const area = host.querySelector<HTMLTextAreaElement>("textarea")!;
  userEvent.type(area, "hi");
  await settle();
  assert.equal(form.fields.bio.value.peek(), "hi");
  dispose();
  form.dispose();
});

test("field: control attributes land on the rendered input, textarea keeps its subset", async () => {
  const { host } = setup();
  const form = createForm(object({ title: string(), bio: string() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const { dispose } = render(
    () => html`<div>
      ${field({
        form,
        name: "title",
        label: "Title",
        type: "text",
        control: {
          name: "title",
          maxlength: 120,
          autocomplete: "off",
          autofocus: true,
          disabled: true,
          readonly: true,
          min: 1,
          max: 10,
        },
      })}
      ${field({
        form,
        name: "bio",
        label: "Bio",
        type: "textarea",
        control: { name: "bio", maxlength: 0, autocomplete: "off", readonly: true },
      })}
    </div>`,
    { container: host },
  );

  const input = host.querySelector<HTMLInputElement>("input")!;
  assert.equal(input.getAttribute("name"), "title");
  assert.equal(input.getAttribute("maxlength"), "120");
  assert.equal(input.getAttribute("autocomplete"), "off");
  assert.equal(input.getAttribute("autofocus"), "true");
  assert.equal(input.getAttribute("disabled"), "true");
  assert.equal(input.getAttribute("readonly"), "true");
  assert.equal(input.getAttribute("min"), "1");
  assert.equal(input.getAttribute("max"), "10");
  // Attributes, not just IDL properties: reflection proves the pair agrees.
  assert.equal(input.name, "title");
  assert.equal(input.disabled, true);
  assert.equal(input.readOnly, true);
  assert.equal(input.autofocus, true);

  const area = host.querySelector<HTMLTextAreaElement>("textarea")!;
  assert.equal(area.getAttribute("name"), "bio");
  // maxlength={0} is meaningful — it survives the falsy-stripping the
  // reactive attribute slots do.
  assert.equal(area.getAttribute("maxlength"), "0");
  assert.equal(area.getAttribute("readonly"), "true");
  // textarea has no min/max: the slots are simply absent.
  assert.equal(area.hasAttribute("min"), false);
  assert.equal(area.hasAttribute("max"), false);

  // Unset booleans stay absent (presence semantics).
  dispose();
  const form2 = createForm(object({ email: string() }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const second = render(
    () => field({ form: form2, name: "email", label: "Email", control: { name: "email" } }),
    { container: host },
  );
  const plain = host.querySelector<HTMLInputElement>("input")!;
  for (const attr of ["autofocus", "disabled", "readonly", "maxlength", "min", "max"]) {
    assert.equal(plain.hasAttribute(attr), false, `${attr} absent when unset`);
  }
  second.dispose();
  form2.dispose();
  form.dispose();
});

test("field: component-owned attributes are not overridable via control", async () => {
  const { host } = setup();
  const form = makeForm();
  const { dispose } = render(
    () =>
      field({
        form,
        name: "email",
        label: "Email",
        // A JS caller smuggling owned keys past the type: the runtime never
        // reads unknown control keys, so nothing gets overridden.
        control: {
          name: "email",
          ...({
            id: "evil",
            class: "evil",
            value: "evil",
            "aria-invalid": "true",
            "aria-describedby": "evil",
            type: "password",
          } as object),
        } as FieldControlAttributes,
      }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;
  assert.notEqual(input.id, "evil");
  assert.match(input.id, /^oc-field-\d+$/);
  assert.ok(input.classList.contains("oc-field__input"));
  assert.ok(!input.classList.contains("evil"));
  assert.equal(input.value, "");
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.notEqual(input.getAttribute("aria-describedby"), "evil");
  assert.equal(input.getAttribute("type"), "text");
  // The binding still works — control attrs did not disturb the value wire.
  userEvent.type(input, "ada@example.com");
  await settle();
  assert.equal(form.fields.email.value.peek(), "ada@example.com");
  dispose();
  form.dispose();
});

test("field: ref fires with the control element, null on dispose", async () => {
  const { document, host } = setup();
  const form = makeForm();
  const seen: Array<HTMLInputElement | HTMLTextAreaElement | null> = [];
  const { dispose } = render(
    () =>
      field({
        form,
        name: "email",
        label: "Email",
        control: { name: "email", autofocus: true },
        ref: (el) => seen.push(el),
      }),
    { container: host },
  );

  await settle();
  assert.equal(seen.length, 1, "ref fired exactly once after render");
  const el = seen[0] as HTMLInputElement;
  assert.equal(el, host.querySelector("input"), "the mounted control, identity intact");
  assert.equal(el.isConnected, true, "in the live tree when the ref runs");
  el.focus(); // the whole point: no DOM query, focus just works
  assert.equal(document.activeElement, el);

  dispose();
  assert.equal(seen.length, 2, "cleanup: ref(null) on dispose");
  assert.equal(seen[1], null);

  // Disposing before the microtask fires cancels the callback entirely —
  // no phantom null without a first call.
  const late: Array<HTMLInputElement | HTMLTextAreaElement | null> = [];
  const quick = render(
    () => field({ form, name: "email", label: "Email", ref: (el) => late.push(el) }),
    { container: host },
  );
  quick.dispose();
  await settle();
  assert.deepEqual(late, []);

  form.dispose();
});

test("field: validation wiring is untouched by control attributes", async () => {
  const { host } = setup();
  const schemaForm = createForm(object({ email: string().min(5) }), {
    url: "/api/x",
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const { dispose } = render(
    () =>
      field({
        form: schemaForm,
        name: "email",
        label: "Email",
        control: { name: "email", autocomplete: "email", disabled: true },
      }),
    { container: host },
  );
  const input = host.querySelector<HTMLInputElement>("input")!;
  const error = host.querySelector<HTMLElement>(".oc-field__error")!;

  userEvent.type(input, "ab");
  await settle();
  const client = await schemaForm.fields.email.validate();
  await settle();
  assert.notEqual(client, undefined);
  assert.equal(error.textContent, client);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(input.getAttribute("aria-describedby"), error.id);

  // Fix the value so the client channel clears, then the rest: aria wiring
  // tracks the ranked channel exactly as before.
  userEvent.type(input, "cdefgh");
  await settle();
  schemaForm.fields.email.setServerError(undefined);
  await settle();
  assert.equal(error.textContent, "", "clean channel clears aria-invalid as before");
  assert.equal(input.getAttribute("aria-invalid"), null);

  dispose();
  schemaForm.dispose();
});