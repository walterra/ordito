/**
 * ordito kanban — the browser app.
 *
 * Architecture map:
 *
 *   board.js      pure kernel state — one signal per column (order arrays),
 *                 counts as computeds, moveCard, localStorage write-through
 *   Column()      one column: virtualKeyed over its order (only the visible
 *                 ~15 of 1,000 stress cards exist in the DOM), a dropZone on
 *                 the scroll body, cards absolutely positioned at
 *                 index × CARD_HEIGHT inside a spacer canvas
 *   drag layer    a fixed overlay with a ghost card and one drop-indicator
 *                 line per column, moved ONLY by CSS transform writes on
 *                 dragover — no signals, no effects, no re-renders while a
 *                 drag is in flight. The reactive graph moves exactly once
 *                 per drop (board.moveCard).
 *   a11y          core's `draggable` keyboard mode (Space grab, arrows walk
 *                 columns, Enter commits, Escape cancels) + a live region
 *                 that mirrors the walk for screen readers
 *
 * The header shows a live count of card-template instantiations: during a
 * drag it does not move. That is the transient-state discipline, on screen.
 */

import {
  signal,
  computed,
  effect,
  html,
  mount,
  virtualKeyed,
  draggable,
  dropZone,
} from "@orditojs/core";

import {
  COLUMNS,
  CARD_CATALOG,
  CARD_HEIGHT,
  STORAGE_KEY,
  createBoard,
} from "./board.js";

/** localStorage, when the host allows it (Safari private mode throws). */
const storage = (() => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
})();

const board = createBoard({ storage });

// ---------------------------------------------------------------------------
// Dev readouts: the "zero re-render during drag" proof.
// ---------------------------------------------------------------------------

/** Card template instantiations, ever. Dragging must not move this. */
const templatesRendered = signal(0);
const renderText = computed(
  () => `${templatesRendered()} card templates instantiated`,
);

/** The polite live region's message (announcements for screen readers). */
const liveMessage = signal("");
function announce(message) {
  liveMessage.set(message);
}

// ---------------------------------------------------------------------------
// The drag layer: fixed overlay, CSS transforms only, zero reactive writes.
// ---------------------------------------------------------------------------

const dragLayer = (() => {
  const layer = document.createElement("div");
  layer.className = "drag-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  layer.appendChild(ghost);
  document.body.appendChild(layer);

  /** Registered columns: { canvas, indicator, count } for hit-testing. */
  const columns = [];
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let frame = 0;

  function writeFrame() {
    frame = 0;
    if (!dragging) return;
    // The ghost follows the pointer — a transform write, nothing else.
    ghost.style.transform = `translate3d(${lastX + 14}px, ${lastY + 10}px, 0) rotate(1.5deg)`;
    // The indicator line sits at the drop slot under the pointer. Cards are
    // uniform-height, so the slot is exact arithmetic, no DOM scanning.
    for (const col of columns) {
      const rect = col.canvas.getBoundingClientRect();
      const inside =
        lastX >= rect.left && lastX <= rect.right && lastY >= rect.top && lastY <= rect.bottom;
      if (!inside) {
        col.indicator.hidden = true;
        continue;
      }
      const index = Math.max(
        0,
        Math.min(col.count(), Math.floor((lastY - rect.top) / CARD_HEIGHT)),
      );
      col.indicator.hidden = false;
      col.indicator.style.transform = `translateY(${index * CARD_HEIGHT}px)`;
    }
  }

  // One rAF per pointer sample: the layer never writes more than once per
  // frame, and never touches the reactive graph at all.
  document.addEventListener("dragover", (event) => {
    if (!dragging) return;
    lastX = event.clientX;
    lastY = event.clientY;
    if (frame === 0) frame = requestAnimationFrame(writeFrame);
  });

  return {
    register(col) {
      columns.push(col);
    },
    begin(card, event) {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      ghost.textContent = card.title;
      layer.hidden = false;
      writeFrame();
    },
    end() {
      dragging = false;
      layer.hidden = true;
      if (frame !== 0) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      for (const col of columns) col.indicator.hidden = true;
    },
  };
})();

// ---------------------------------------------------------------------------
// Keyboard announcer: mirrors core's draggable zone walk for screen readers.
//
// This is a read-only observer — the primitive owns all move semantics; this
// listener only translates the same deterministic walk (first arrow → first
// accepting column, then ±1, clamped) into live-region text. If the primitive's
// walk ever changes, only the announcements drift, never the behavior.
// ---------------------------------------------------------------------------

function makeKeyObserver(card) {
  let grabbed = false;
  let target = -1; // index into COLUMNS, -1 = no target yet

  const move = (dir) => {
    let next;
    if (target === -1) next = dir === 1 ? 0 : COLUMNS.length - 1;
    else {
      next = target + dir;
      if (next < 0 || next >= COLUMNS.length) {
        announce("End of the column list.");
        return;
      }
    }
    target = next;
    const col = COLUMNS[target];
    announce(`Targeting ${col.title}, ${board.counts[col.id]()} cards. Enter drops there.`);
  };

  return (event) => {
    // Keys from nested controls belong to those controls (same rule the
    // primitive applies to itself).
    if (event.target !== event.currentTarget) return;
    if (!grabbed) {
      if (event.key === " " || event.key === "Enter") {
        grabbed = true;
        target = -1;
        announce(
          `"${card.title}" grabbed. Arrow keys choose a column, Enter drops it at the end of that column, Escape cancels.`,
        );
      }
      return;
    }
    switch (event.key) {
      case " ":
        grabbed = false;
        target = -1;
        announce("Released without moving.");
        break;
      case "Escape":
        grabbed = false;
        target = -1;
        announce("Move cancelled.");
        break;
      case "Enter":
        // The drop itself is announced by the zone's onDrop (below).
        grabbed = false;
        target = -1;
        break;
      case "ArrowDown":
      case "ArrowRight":
        move(1);
        break;
      case "ArrowUp":
      case "ArrowLeft":
        move(-1);
        break;
    }
  };
}

/** Only card payloads are droppable (accept filter for every zone). */
function isCardPayload(payload) {
  return (
    payload !== null &&
    typeof payload === "object" &&
    payload.kind === "card" &&
    CARD_CATALOG.has(payload.cardId)
  );
}

/** Announce a completed move — pointer drops and keyboard commits alike. */
function announceMove(cardId, columnId) {
  const card = CARD_CATALOG.get(cardId);
  const col = COLUMNS.find((c) => c.id === columnId);
  const order = board.columns[columnId]();
  announce(
    `Moved "${card.title}" to ${col.title}: position ${order.indexOf(cardId) + 1} of ${order.length}.`,
  );
}

// ---------------------------------------------------------------------------
// Column: virtualized, droppable, reactive counts.
// ---------------------------------------------------------------------------

function Column(col) {
  const order = board.columns[col.id];
  const count = board.counts[col.id];

  /** id → current index; absolute positions read through this. */
  const indexMap = computed(() => {
    const map = new Map();
    order().forEach((id, i) => map.set(id, i));
    return map;
  });

  // The viewport is injectable measurement state: two signals wired to the
  // scroll container below. Virtualization is reactive I/O like anything else.
  const scrollTop = signal(0);
  const height = signal(0);

  const cardList = computed(() => order().map((id) => CARD_CATALOG.get(id)));

  const list = virtualKeyed(
    cardList,
    {
      key: (card) => card.id,
      viewport: { scrollTop, height },
      overscan: 4,
      estimateSize: () => CARD_HEIGHT,
    },
    (card) => {
      templatesRendered.update((n) => n + 1);
      const top = (indexMap.peek().get(card.id) ?? 0) * CARD_HEIGHT;
      return html`
        <article
          class="card"
          style=${`top: ${top}px`}
          aria-roledescription="draggable card"
          aria-label=${`${card.title} — ${card.tag}`}
          ref=${(el) => {
            const drag = draggable(el, {
              // The payload is derived from live state at drag/commit time.
              payload: () => ({ kind: "card", cardId: card.id }),
              onDragStart: (event) => dragLayer.begin(card, event),
              onDragEnd: () => dragLayer.end(),
            });
            const observe = makeKeyObserver(card);
            el.addEventListener("keydown", observe);
            // ref cleanup runs when virtualKeyed evicts this card (or the
            // template is disposed) — listeners and the draggable die with it.
            return () => {
              el.removeEventListener("keydown", observe);
              drag.dispose();
            };
          }}
        >
          <h3 class="card-title">${card.title}</h3>
          <div class="card-meta">
            <span class="tag">${card.tag}</span>
            <span class="mono card-id">#${card.id}</span>
          </div>
        </article>
      `;
    },
  );

  // The spacer canvas: total scroll height for the whole column.
  const spacerHeight = computed(() => `height: ${count() * CARD_HEIGHT}px`);
  const countText = computed(() => String(count()));

  const view = html`
    <section class="col" aria-label=${`${col.title} column`}>
      <header class="col-head">
        <h2>${col.title}</h2>
        <span class="col-count">${countText}</span>
      </header>
      <div class="col-body" data-body>
        <div class="col-canvas" data-canvas style=${spacerHeight}>
          ${list}
          <div class="drop-indicator" data-indicator hidden></div>
        </div>
      </div>
    </section>
  `;

  const body = view.fragment.querySelector("[data-body]");
  const canvas = view.fragment.querySelector("[data-canvas]");
  const indicator = view.fragment.querySelector("[data-indicator]");

  // Scroll + size are ordinary reactive inputs into the viewport.
  body.addEventListener(
    "scroll",
    () => scrollTop.set(body.scrollTop),
    { passive: true },
  );
  const resize = () => height.set(body.clientHeight);
  new ResizeObserver(resize).observe(body);
  resize();

  // The column is a drop zone. Pointer drops compute the exact slot from
  // the pointer position (uniform card geometry); keyboard commits arrive
  // as a KeyboardEvent (no clientX) and append to the end.
  dropZone(body, {
    accept: isCardPayload,
    highlightClass: "col-drop",
    onDrop: (payload, event) => {
      let index = null;
      if (typeof event.clientX === "number") {
        const rect = canvas.getBoundingClientRect();
        const y = event.clientY - rect.top;
        index = Math.max(0, Math.min(count(), Math.floor(y / CARD_HEIGHT)));
      }
      // End the drag layer HERE, not only in the source card's dragend:
      // the move below can evict the source card (virtualized!), and an
      // evicted card's listeners are gone before the browser fires
      // dragend. end() is idempotent, so dragend stays as a cleanup path.
      dragLayer.end();
      board.moveCard(payload.cardId, col.id, index);
      announceMove(payload.cardId, col.id);
    },
  });

  dragLayer.register({ canvas, indicator, count: () => count() });

  return view;
}

// ---------------------------------------------------------------------------
// Board shell.
// ---------------------------------------------------------------------------

const storageNote = storage
  ? "Board persists to localStorage."
  : "localStorage unavailable — this session won't persist.";

const app = html`
  <div class="app">
    <header class="topbar">
      <div>
        <h1>ordito kanban</h1>
        <p class="muted">
          Drag a card onto a column — the line shows where it lands. Or focus a
          card and press <kbd>Space</kbd>: arrows walk columns, <kbd>Enter</kbd>
          drops, <kbd>Esc</kbd> cancels. The drag layer only writes CSS
          transforms; nothing re-renders mid-drag.
        </p>
      </div>
      <div class="topbar-side">
        <span class="stat">${renderText}</span>
        <span class="stat muted">${storageNote}</span>
        <button type="button" onclick=${() => board.reset()}>Reset board</button>
      </div>
    </header>
    <p class="sr-only" role="status" aria-live="polite">${liveMessage}</p>
    <main class="board">
      ${COLUMNS.map((col) => Column(col))}
    </main>
    <footer class="help">
      The Stress column holds 1,000 cards; only the cards in the visible
      range (plus an overscan band) exist in the DOM at any moment — scroll
      it. Keyboard: Tab to a card, press <kbd>Space</kbd> to grab, arrows
      target a column, <kbd>Enter</kbd> drops.
    </footer>
  </div>
`;

mount(app, document.getElementById("app"));