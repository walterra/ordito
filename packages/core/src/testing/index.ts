/**
 * `@orditojs/core/testing` — first-party testing utilities: `render`,
 * `userEvent`, deterministic `settle`/`waitFor`, and tracing assertions.
 *
 * Zero runtime dependencies; headless-CI friendly. ordito itself never
 * imports jsdom — the CONSUMER supplies a DOM (jsdom or a browser) and, for
 * the `html` runtime's skeleton parser, installs `globalThis.document` /
 * `globalThis.DOMParser` from that window before rendering:
 *
 * ```ts
 * import { JSDOM } from "jsdom"; // devDependency of the app under test
 * const dom = new JSDOM("<!doctype html><html><body></body></html>");
 * globalThis.document = dom.window.document;
 * globalThis.DOMParser = dom.window.DOMParser;
 * ```
 *
 * Everything exported here is a pure function or a small object of pure
 * functions — no globals are mutated by the library itself.
 *
 * ## Surface
 *
 * - {@link render} — mount a view into a provided (or created) container;
 *   returns `{ container, dispose, unmount, handles, ...collectedHandles }`
 *   with typed handles to the signals/resources the view used, attached via
 *   the options-collector convention documented in `./render.ts`.
 * - {@link userEvent} — `click` / `type` / `select` / `clear` dispatching
 *   REAL events (MouseEvent / full per-character keydown→input→keyup), so
 *   two-way bindings, listeners and submit flows are exercised unmodified.
 * - {@link settle} — deterministic scheduler flush: await the kernel's
 *   microtask flush plus queued jobs until the graph is quiescent. No
 *   sleeps, no timers.
 * - {@link waitFor} — poll a predicate only after each `settle`; the
 *   optional timeout is a watchdog, not a pace.
 * - {@link startTracing}, {@link assertSelectiveWake},
 *   {@link assertDomWriteBudget} — tracing-flavored assertions ("this
 *   interaction woke exactly these effects"), re-exported from devtools.
 *
 * ## A full example — eddo-style form fill, submit, server error
 *
 * Reads like its `@testing-library/react` original, on a schema-native
 * ordito form whose server rejects duplicate emails:
 *
 * ```ts
 * import assert from "node:assert/strict";
 * import {
 *   createForm, html, object, string,
 *   type FormApi, type TemplateResult,
 * } from "@orditojs/core";
 * import {
 *   render, userEvent, settle, waitFor,
 *   type HandleCollector,
 * } from "@orditojs/core/testing";
 *
 * interface Handles { form: FormApi<{ email: string }> }
 *
 * // The fake server: rejects a taken email exactly like the real API.
 * const fetchImpl = async (_url: string | URL, init?: RequestInit): Promise<Response> => {
 *   const body = JSON.parse(String(init?.body)) as { email: string };
 *   return body.email === "taken@example.com"
 *     ? new Response(JSON.stringify({ email: "Email already taken" }), { status: 422 })
 *     : new Response(JSON.stringify({ ok: true }), { status: 200 });
 * };
 *
 * const Signup = (h: HandleCollector<Handles>): TemplateResult => {
 *   const form = createForm(object({ email: string() }), {
 *     url: "/api/signup",
 *     fetchImpl,
 *   });
 *   h.collect("form", form); // typed handle for the test
 *   return html`<form onsubmit=${(e: Event) => {
 *     e.preventDefault();
 *     void form.submit();
 *   }}>
 *     <input name="email" value="${form.fields.email.value}" />
 *     <span class="error">${form.fields.email.error}</span>
 *     <button type="submit">Sign up</button>
 *   </form>`;
 * };
 *
 * // (jsdom installed on globalThis first — see the module docs.)
 * const { container, form, dispose } = render<Handles>(Signup);
 *
 * // Fill the form through real events: two-way binding writes the signal.
 * const email = container.querySelector("input")!;
 * userEvent.type(email, "taken@example.com");
 * assert.equal(form.fields.email.value.peek(), "taken@example.com");
 *
 * // Submit through the real click → submit → fetch flow.
 * userEvent.click(container.querySelector("button")!);
 * await waitFor(() =>
 *   container.querySelector(".error")?.textContent === "Email already taken",
 * );
 *
 * // The server error channel — the ranked error surface — carries it.
 * assert.equal(form.fields.email.error.peek(), "Email already taken");
 *
 * dispose();
 * form.dispose();
 * ```
 */

export {
  render,
  defineHandles,
  type HandleCollector,
  type RenderOptions,
  type RenderResult,
} from "./render.ts";
export { userEvent, type UserEvent } from "./user-event.ts";
export { settle, waitFor, type WaitForOptions } from "./async.ts";
export {
  startTracing,
  assertSelectiveWake,
  assertDomWriteBudget,
  type Trace,
  type WakeCase,
} from "./assertions.ts";