/**
 * ordito kanban example — the board state, DOM-free.
 *
 * The whole board is plain ordito kernel state: one signal per column
 * holding that column's order (an array of card ids), plus a derived
 * catalog of card facts. Nothing here touches the DOM, so the same module
 * runs in the browser (import map → /_core/kernel/index.js) and in the
 * node:test suite (`node --test test/`) — state logic is testable without
 * a browser.
 *
 * Transient-state discipline: the only board state that exists is what a
 * user can point at — which cards are in which column, in which order.
 * Hover highlights, drop indicators, and the drag ghost never enter these
 * signals; they live in the drag layer (src/app.js) as plain CSS
 * transforms, and the reactive graph only moves when a card actually
 * changes column or position.
 */

import { signal, computed, effect, batch } from "@orditojs/core/kernel";

/** localStorage key for the persisted board. */
export const STORAGE_KEY = "ordito-kanban-board-v1";

/**
 * Fixed card height in px. Virtualization needs uniform item geometry for
 * exact windowing; the CSS (style.css `.card`) and this constant must agree.
 */
export const CARD_HEIGHT = 92;

/** How many cards the "Stress" column carries (virtualization proof). */
export const STRESS_COUNT = 1000;

/** Column definitions, in board order (left to right). */
export const COLUMNS = [
  { id: "todo", title: "To do" },
  { id: "doing", title: "Doing" },
  { id: "done", title: "Done" },
  { id: "stress", title: "Stress" },
];

/**
 * mulberry32 — a tiny deterministic PRNG. The stress column is generated,
 * not shipped as data: same seed, same 1,000 cards, every load, so no
 * third-party dataset (and no attribution dance) is needed and persisted
 * orders stay meaningful across reloads.
 */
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

const VERBS = [
  "Audit", "Prototype", "Refactor", "Document", "Benchmark", "Triangulate",
  "Harden", "Sketch", "Profile", "Migrate", "Prune", "Instrument",
];
const NOUNS = [
  "the ingest pipeline", "the release notes", "the layout grid",
  "the retry policy", "the cache headers", "the onboarding flow",
  "the error budget", "the build cache", "the seed data", "the audit log",
  "the rate limiter", "the color tokens",
];
const TAGS = ["infra", "design", "research", "polish", "debt"];

/**
 * Generate `count` deterministic stress cards. Ids are `stress-0..N`;
 * titles cycle through verb×noun×tag combinations chosen by the seeded PRNG.
 */
export function makeStressCards(count = STRESS_COUNT) {
  const rnd = mulberry32(0x5eed5);
  const cards = [];
  for (let i = 0; i < count; i += 1) {
    const verb = VERBS[Math.floor(rnd() * VERBS.length)];
    const noun = NOUNS[Math.floor(rnd() * NOUNS.length)];
    const tag = TAGS[Math.floor(rnd() * TAGS.length)];
    cards.push({
      id: `stress-${i}`,
      title: `${verb} ${noun}`,
      tag,
      home: "stress",
    });
  }
  return cards;
}

/** Hand-written seed cards for the three working columns. */
export const SEED_CARDS = [
  { id: "c1", title: "Write the launch post", tag: "polish", home: "todo" },
  { id: "c2", title: "Cut the bundle below 40 kB", tag: "infra", home: "todo" },
  { id: "c3", title: "Interview five power users", tag: "research", home: "todo" },
  { id: "c4", title: "Fix the focus ring contrast", tag: "design", home: "todo" },
  { id: "c5", title: "Kill the legacy CSS reset", tag: "debt", home: "todo" },
  { id: "c6", title: "Draft the API changelog", tag: "polish", home: "todo" },
  { id: "c7", title: "Ship signal tracing", tag: "infra", home: "doing" },
  { id: "c8", title: "Rework the empty states", tag: "design", home: "doing" },
  { id: "c9", title: "Trace the layout shift", tag: "research", home: "doing" },
  { id: "c10", title: "Split the utils module", tag: "debt", home: "doing" },
  { id: "c11", title: "Land keyboard DnD", tag: "polish", home: "done" },
  { id: "c12", title: "Delete the vDOM shim", tag: "debt", home: "done" },
  { id: "c13", title: "Green the CI matrix", tag: "infra", home: "done" },
  { id: "c14", title: "Translate the README", tag: "polish", home: "done" },
];

/** Every card in the demo: id → facts. Built once, immutable. */
export function buildCatalog() {
  const cards = [...SEED_CARDS, ...makeStressCards()];
  return new Map(cards.map((c) => [c.id, c]));
}

export const CARD_CATALOG = buildCatalog();

/** The factory-fresh board: seed cards in their homes, stress column full. */
export function defaultOrders() {
  const orders = { todo: [], doing: [], done: [], stress: [] };
  for (const c of SEED_CARDS) orders[c.home].push(c.id);
  for (let i = 0; i < STRESS_COUNT; i += 1) orders.stress.push(`stress-${i}`);
  return orders;
}

/**
 * Repair an untrusted stored order: drop unknown ids and duplicates, then
 * re-home any card that went missing entirely to its default column.
 * A corrupted or hand-edited localStorage value can never lose cards.
 */
function sanitizeOrders(raw) {
  const seen = new Set();
  const orders = {};
  for (const col of COLUMNS) {
    const arr = Array.isArray(raw?.[col.id]) ? raw[col.id] : [];
    orders[col.id] = [];
    for (const id of arr) {
      if (typeof id !== "string" || !CARD_CATALOG.has(id) || seen.has(id)) continue;
      seen.add(id);
      orders[col.id].push(id);
    }
  }
  const defaults = defaultOrders();
  for (const col of COLUMNS) {
    for (const id of defaults[col.id]) {
      if (seen.has(id)) continue;
      seen.add(id);
      orders[col.id].push(id);
    }
  }
  return orders;
}

/** True when two id arrays hold the same ids in the same order. */
function sameOrder(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Create the board: one signal per column (its order as an array of card
 * ids), move/reset operations, and — when a `storage` (anything with
 * getItem/setItem, e.g. localStorage) is provided — load-on-create and
 * write-through persistence via a single effect.
 */
export function createBoard({ storage = null } = {}) {
  let orders = defaultOrders();
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw !== null && raw !== undefined) orders = sanitizeOrders(JSON.parse(raw));
    } catch {
      // Corrupt or unavailable storage: the factory board wins.
    }
  }

  /** column id → Signal<string[]>, that column's order. */
  const columns = {};
  for (const col of COLUMNS) columns[col.id] = signal(orders[col.id]);

  /** column id → Computed<number>, that column's card count. */
  const counts = {};
  for (const col of COLUMNS) {
    counts[col.id] = computed(() => columns[col.id]().length);
  }

  /** Which column (if any) currently holds a card. */
  function columnOf(cardId) {
    for (const col of COLUMNS) {
      if (columns[col.id]().includes(cardId)) return col.id;
    }
    return null;
  }

  /**
   * Move `cardId` into `toColumn` at `index` (clamped; `null` appends).
   * One batch, two or three signal writes at most — untouched columns are
   * never written, so their consumers stay asleep.
   */
  function moveCard(cardId, toColumn, index = null) {
    if (!columns[toColumn]) return;
    batch(() => {
      for (const col of COLUMNS) {
        const sig = columns[col.id];
        const prev = sig();
        const isTarget = col.id === toColumn;
        const has = prev.includes(cardId);
        if (!has && !isTarget) continue; // untouched column: no churn
        const next = has ? prev.filter((id) => id !== cardId) : prev.slice();
        if (isTarget) {
          const at =
            index === null || index === undefined
              ? next.length
              : Math.max(0, Math.min(index, next.length));
          next.splice(at, 0, cardId);
        }
        if (!sameOrder(prev, next)) sig.set(next);
      }
    });
  }

  /** Back to the factory board (the persistence effect follows along). */
  function reset() {
    const defaults = defaultOrders();
    batch(() => {
      for (const col of COLUMNS) columns[col.id].set(defaults[col.id]);
    });
  }

  if (storage) {
    // Write-through: one effect over the four order signals. Reads happen
    // inside the effect, so the snapshot is always consistent; writes are
    // a few kB, and moves are discrete user events — no debounce needed.
    effect(() => {
      const snap = { v: 1 };
      for (const col of COLUMNS) snap[col.id] = columns[col.id]();
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(snap));
      } catch {
        // Quota/privacy errors: persistence is a bonus, never fatal.
      }
    });
  }

  return { columns, counts, columnOf, moveCard, reset };
}