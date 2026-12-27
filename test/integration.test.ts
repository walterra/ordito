/**
 * End-to-end integration: kernel graph -> resource (fake fetcher) -> fine-
 * grained DOM bindings -> schema-native form -> submit transaction.
 * Everything runs on jsdom with injected fakes; no network, no third-party
 * runtime code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { signal, computed } from "../src/index.ts";
import { resource, mutation, invalidateResource, createForm, object, string, html, mount, clearResourceCache } from "../src/index.ts";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (markup?: string) => {
    window: Window & { DOMParser: typeof DOMParser; Event: typeof Event };
  };
};

const settle = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function setup() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.DOMParser = window.DOMParser;
  const host = window.document.createElement("div");
  window.document.body.appendChild(host);
  return {
    host,
    window,
    fire(el: Element, type: string) {
      el.dispatchEvent(new window.Event(type, { bubbles: true }));
    },
  };
}

interface User {
  id: string;
  name: string;
}

test("integration: resource settles into the DOM through computed + list binding", async () => {
  clearResourceCache();
  const { host, fire } = setup();
  const search = signal("");
  const users = resource<User[]>(async () => {
    await settle(1);
    return [
      { id: "1", name: "Ada" },
      { id: "2", name: "Grace" },
    ];
  }, { key: "integration-users", swr: 60_000 });
  const rows = computed(() => {
    const state = users();
    const data = state.status === "fresh" && state.data !== undefined ? state.data : [];
    return data.map((user) => html`<li>${user.name}</li>`);
  });

  const view = html`
    <main>
      <input value=${search} />
      <ul>${rows}</ul>
    </main>
  `;
  mount(view, host);

  // pending: nothing rendered yet
  assert.equal(host.querySelectorAll("li").length, 0);

  await settle();
  const items = [...host.querySelectorAll("li")].map((li) => li.textContent);
  assert.deepEqual(items, ["Ada", "Grace"]);

  // two-way input: typing (input event) writes the search signal
  const input = host.querySelector("input") as HTMLInputElement;
  input.value = "ada";
  fire(input, "input");
  assert.equal(search(), "ada");
});

test("integration: form validates, submits, and applies server errors", async () => {
  const { host, fire } = setup();
  const schema = object({
    name: string().min(2),
    email: string().email(),
  });

  let status = 200;
  const form = createForm(schema, {
    url: "/api/invites",
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (status === 422) {
        return new Response(JSON.stringify({ errors: { email: "taken" } }), {
          status: 422,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });

  const view = html`
    <form>
      <input name="name" value=${form.fields.name.value} />
      <input name="email" value=${form.fields.email.value} />
      <small>${form.fields.email.error}</small>
      <button type="submit" onclick=${() => form.submit()}>Invite</button>
    </form>
  `;
  mount(view, host);

  // happy path
  form.fields.name.value.set("Ada");
  form.fields.email.value.set("ada@example.com");
  const ok = await form.submit();
  assert.equal(ok.ok, true);
  assert.equal(form.busy(), false);

  // server-error path: 422 patches the field's error channel
  status = 422;
  form.applyServerErrors({});
  const bad = await form.submit();
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(bad.errors, { email: "taken" });
  assert.equal(form.fields.email.error(), "taken"); // rendered via the binding below

  // the error channel drives the DOM
  assert.equal(host.querySelector("small")?.textContent, "taken");

  // client error outranks server error once the user fixes formatting
  form.fields.email.value.set("not-an-email");
  await settle();
  assert.equal(form.fields.email.error(), "Must be a valid email");

  // clicking the button runs submit without throwing (fire-and-forget path)
  const button = host.querySelector("button");
  assert.ok(button);
  fire(button, "click");
  await settle();
});

test("integration: resource mutation invalidation revalidates", async () => {
  clearResourceCache();
  const { host } = setup();
  let deletes = 0;
  const users = resource<User[]>(async () => {
    await settle(1);
    return deletes > 0 ? [] : [{ id: "1", name: "Ada" }];
  }, { key: "integration-mutation" });
  const rows = computed(() => {
    const state = users();
    const data = state.status !== "pending" && state.data !== undefined ? state.data : [];
    return data.map((user) => html`<li>${user.name}</li>`);
  });

  const view = html`<ul>${rows}</ul>`;
  mount(view, host);
  await settle();
  assert.equal(host.querySelectorAll("li").length, 1);

  // a "delete" through a mutation that declares what it invalidates
  const deleteUser = mutation(async (id: string) => {
    deletes += 1;
    return id;
  }, { invalidates: [users], key: "delete-user" });
  await deleteUser.run("1");
  invalidateResource("integration-mutation");
  await settle(20);
  assert.equal(host.querySelectorAll("li").length, 0);
});