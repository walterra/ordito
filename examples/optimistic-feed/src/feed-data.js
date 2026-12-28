/**
 * Deterministic demo data for the optimistic-feed example.
 *
 * Everything here is generated procedurally from a fixed seed (mulberry32) —
 * no third-party datasets, no external assets. The same module powers the
 * demo server (server.mjs) and the tests, so both sides agree on the data
 * without any fixtures on disk.
 */

/** Small, fast, deterministic PRNG (public-domain algorithm, seeds → floats). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fictional accounts. Names and handles are invented for this demo. */
export const AUTHORS = [
  { id: "u-ada", name: "Ada Merrow", handle: "ada.builds" },
  { id: "u-brin", name: "Brin Okafor", handle: "brin.o" },
  { id: "u-cora", name: "Cora Lindqvist", handle: "cora.dev" },
  { id: "u-dmitri", name: "Dmitri Vela", handle: "vela_d" },
  { id: "u-esme", name: "Esme Fontaine", handle: "esme.f" },
  { id: "u-theo", name: "Theo Marchetti", handle: "theo.m" },
  { id: "u-fen", name: "Fen Nakamura", handle: "fen.nkmr" },
  { id: "u-greta", name: "Greta Aldana", handle: "greta.a" },
  { id: "u-hugo", name: "Hugo Lindgren", handle: "hugo.l" },
  { id: "u-iris", name: "Iris Chen", handle: "iris.chen" },
  { id: "u-jonas", name: "Jonas Reyes", handle: "jonas.r" },
  { id: "u-kira", name: "Kira Volkov", handle: "kira.v" },
];

const OPENERS = [
  "Hot take:",
  "Unpopular opinion:",
  "PSA:",
  "TIL:",
  "Realized today:",
  "Shipped it:",
  "Three years of muscle memory later:",
  "The group chat argued about this:",
];

const SUBJECTS = [
  "optimistic updates",
  "offline queues",
  "fine-grained reactivity",
  "retry with backoff",
  "server acks",
  "rollback semantics",
  "FIFO mutation queues",
  "cache invalidation",
  "surgical DOM updates",
  "last-write-wins merges",
  "connection state",
  "idempotent endpoints",
];

const PREDICATES = [
  "feel almost invisible when the network is slow",
  "are a UX problem before they are a data problem",
  "beat a spinner every single time",
  "deserve a status pill, not a toast",
  "hide the latency, not the failure",
  "are easier to test than they look",
  "get old-school once you add retries",
  "make rollback the default and retries the exception",
];

const CLOSERS = [
  "Write it down before you forget why.",
  "The queue always wins if you let it.",
  "Signals all the way down.",
  "Test the offline path first.",
  "No vDOM, no excuses.",
  "Sync later, smile now.",
];

function makeText(rng) {
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const parts = [pick(OPENERS)];
  if (rng() < 0.7) parts.push(`${pick(SUBJECTS)} ${pick(PREDICATES)}.`);
  else parts.push(`${pick(SUBJECTS)}.`);
  if (rng() < 0.5) parts.push(pick(CLOSERS));
  return parts.join(" ");
}

/** Author id → hue for the generated avatar swatch. */
function hueFor(authorId, index) {
  let h = 0;
  for (const ch of authorId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h + index * 29) % 360;
}

/**
 * Build the deterministic demo "backend": a page of feed posts, suggested
 * accounts, and mutation application. The demo server and the tests both use
 * this, so acks and expected values always agree.
 */
export function createDemoServer({ totalPosts = 396, seed = 20260214 } = {}) {
  const rng = mulberry32(seed);

  const posts = Array.from({ length: totalPosts }, (_, i) => {
    const author = AUTHORS[Math.floor(rng() * AUTHORS.length)];
    const baseLikes = 3 + Math.floor(rng() * 480);
    return {
      id: `p-${i}`,
      authorId: author.id,
      authorName: author.name,
      handle: author.handle,
      hue: hueFor(author.id, i),
      text: makeText(rng),
      minutesAgo: 2 + Math.floor(i * 3 + rng() * 5),
      baseLikes,
      likes: baseLikes,
      liked: false,
    };
  });

  const users = AUTHORS.map((a, i) => {
    const baseFollowers = 40 + Math.floor(rng() * 9200);
    return {
      id: a.id,
      name: a.name,
      handle: a.handle,
      hue: hueFor(a.id, i + 7),
      baseFollowers,
      followers: baseFollowers,
      following: false,
    };
  });

  const postById = new Map(posts.map((p) => [p.id, p]));
  const userById = new Map(users.map((u) => [u.id, u]));

  const snapPost = (p) => ({
    id: p.id,
    authorId: p.authorId,
    authorName: p.authorName,
    handle: p.handle,
    hue: p.hue,
    text: p.text,
    minutesAgo: p.minutesAgo,
    likes: p.likes,
    liked: p.liked,
  });
  const snapUser = (u) => ({
    id: u.id,
    name: u.name,
    handle: u.handle,
    hue: u.hue,
    followers: u.followers,
    following: u.following,
  });

  return {
    /** One feed page: { posts, nextCursor, hasMore, users } (users ships with
     * every page; it is small and keeps the client simple). */
    page(cursor, limit = 12) {
      const slice = posts.slice(cursor, cursor + limit).map(snapPost);
      const next = cursor + limit;
      return {
        posts: slice,
        nextCursor: next,
        hasMore: next < posts.length,
        users: users.map(snapUser),
      };
    },

    /** Apply one mutation; the returned snapshot is authoritative. */
    mutate(op) {
      if (op.kind === "like") {
        const p = postById.get(op.targetId);
        if (!p) throw new Error(`unknown post ${op.targetId}`);
        p.liked = Boolean(op.value);
        p.likes = Math.max(0, p.baseLikes + (p.liked ? 1 : 0));
        return { post: snapPost(p) };
      }
      if (op.kind === "follow") {
        const u = userById.get(op.targetId);
        if (!u) throw new Error(`unknown user ${op.targetId}`);
        u.following = Boolean(op.value);
        u.followers = Math.max(0, u.baseFollowers + (u.following ? 1 : 0));
        return { user: snapUser(u) };
      }
      throw new Error(`unknown op kind ${op.kind}`);
    },
  };
}

/** "3h", "42m" — demo-friendly relative time. */
export function agoLabel(minutes) {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}