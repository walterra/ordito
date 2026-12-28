/**
 * Nested keyed() lists: a minimal working two-level example (columns → date
 * groups → cards), per the "Nested lists" rule in keyed()'s JSDoc.
 *
 * The two rules this demonstrates:
 *
 * 1. The nested source must be reactive end-to-end: `cards` is a `computed`
 *    re-derived from the top-level `board` signal by key. A plain array read
 *    off the outer item (`column.cards`) would be captured once, when the
 *    column first appears, and the inner list would never see upstream
 *    changes under an unchanged column name.
 * 2. Content that must update for an unchanged key goes through a binding:
 *    the card's `title` is read through a `computed` interpolated into the
 *    item template, so changing a title under an existing date key updates
 *    in place. (Source re-derivation alone propagates structure — inserts
 *    and evictions — not mutated content under unchanged keys.)
 *
 * Mutate `board` from a host page (e.g. `board.set([...])` with added,
 * removed, or edited cards) and watch both levels update live.
 * Typechecked in CI; rendering needs a DOM environment (browser or jsdom).
 */
import { signal, computed, keyed, html, mount, type Signal } from "../src/index.ts";

interface Card {
  date: string;
  title: string;
}

interface Column {
  name: string;
  cards: Card[];
}

/** The upstream data: one reactive source for the whole nested structure. */
export const board: Signal<Column[]> = signal<Column[]>([
  {
    name: "Todo",
    cards: [
      { date: "2026-01-01", title: "first card" },
      { date: "2026-01-02", title: "second card" },
    ],
  },
  { name: "Done", cards: [] },
]);

/** Render the board into `root`; returns the disposer. */
export function NestedKeyedBoard(root: Element): () => void {
  const view = html`
    <section>
      ${keyed(board, { key: (c) => c.name }, (column) => {
        // Rule 1: the inner source re-derives from `board()` by key.
        const cards = computed(
          () => board().find((c) => c.name === column.name)?.cards ?? [],
        );
        return html`
          <section data-column=${column.name}>
            <h2>${column.name}</h2>
            ${keyed(cards, { key: (card) => card.date }, (card) => {
              // Rule 2: mutable content is read through a binding, so it
              // stays live under an unchanged date key.
              const title = computed(() =>
                board()
                  .find((c) => c.name === column.name)
                  ?.cards.find((x) => x.date === card.date)?.title ?? "",
              );
              return html`
                <article data-date=${card.date}>
                  <time>${card.date}</time>
                  <p>${title}</p>
                </article>
              `;
            })}
          </section>
        `;
      })}
    </section>
  `;
  return mount(view, root);
}