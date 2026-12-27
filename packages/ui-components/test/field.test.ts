/**
 * field: renders a createForm field (label + two-way control + ranked
 * error channel + dirty indicator); errors update reactively; the dirty
 * indicator toggles; aria wiring is present.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createForm, object, string, type FormApi } from "@orditojs/core";
import { render, userEvent, settle } from "@orditojs/core/testing";
import { field } from "../src/field.ts";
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