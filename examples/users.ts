/**
 * The component from the design plan, wired to the real v0.1 API.
 * Typechecked in CI; rendering requires a DOM environment (browser or jsdom).
 */
import {
  signal,
  computed,
  resource,
  mutation,
  createForm,
  object,
  string,
  html,
  mount,
} from "../src/index.ts";

interface User {
  id: string;
  name: string;
  email: string;
}

// 1. Remote state is a node. Keyed by "team": one request, one cache entry,
//    SWR-fresh for 60s, background-revalidated after.
const search = signal("");
const users = resource(
  async (abort: AbortSignal) => {
    const response = await fetch(`/api/users?q=${encodeURIComponent(search())}`, {
      signal: abort,
    });
    return (await response.json()) as User[];
  },
  { key: "team", swr: 60_000 },
);

// 2. Mutations are transactions that declare what they bump.
const deleteUser = mutation(
  async (id: string) => {
    await fetch(`/api/users/${id}`, { method: "DELETE" });
  },
  { invalidates: [users], key: "delete-user" },
);

// 3. The schema IS the form state: validation, dirty, error channel.
const schema = object({
  name: string().min(2),
  email: string().email(),
});
const invite = createForm(schema, { url: "/api/invites" });

// 4. Views are bindings. rows re-renders only when the resource settles.
const rows = computed(() => {
  const state = users();
  const data = state.data ?? [];
  return data.map((user) => html`
    <li data-id=${user.id}>
      ${user.name} — ${user.email}
      <button onclick=${() => deleteUser.run(user.id)}>Remove</button>
    </li>
  `);
});

const status = computed(() => {
  const state = users();
  if (state.status === "pending") return "Loading…";
  if (state.status === "errored") return "Something went wrong — retry?";
  return "";
});

/** Render the panel into `root`; returns the disposer. */
export function UserPanel(root: Element): () => void {
  const view = html`
    <section>
      <h1>Team</h1>
      <input placeholder="Search…" value=${search} />
      <p>${status}</p>
      <ul>${rows}</ul>

      <form>
        <input name="name" value=${invite.fields.name.value} />
        <small>${invite.fields.name.error}</small>
        <input name="email" value=${invite.fields.email.value} />
        <small>${invite.fields.email.error}</small>
        <button type="button" disabled=${invite.busy} onclick=${() => void invite.submit()}>
          Invite
        </button>
      </form>
    </section>
  `;
  return mount(view, root);
}