/**
 * A data-heavy dashboard component on the v0.2 API: columnar table in,
 * lazy query out, keyed list rendering. Typechecked in CI; rendering needs
 * a DOM environment (browser or jsdom).
 */
import { signal, computed, keyed, html, mount, table, query, compile } from "../src/index.ts";

interface Sale {
  id: number;
  region: string;
  revenue: number;
}

// Columnar data arrives as borrowed arrays (the shape an Arrow adapter
// would hand us zero-copy). The table is a versioned handle, not row objects.
const salesTable = table({
  id: [1, 2, 3, 4, 5] as readonly number[],
  region: ["EU", "NA", "EU", "APAC", "NA"] as readonly string[],
  revenue: [120, 340, 90, 410, 210] as readonly number[],
});

const region = signal("EU");

// Lazy plan: nothing executes until run/window; the engine borrows arrays.
const topRevenue = computed(() =>
  query<Sale & Record<string, unknown>>(salesTable as never)
    .where((row) => row["region"] === region())
    .orderBy("revenue", "desc")
    .limit(3)
    .run(),
);

// A markup string compiled once, instantiated per render — identical
// binding semantics to html, without DOMParser.
const rowTemplate = compile(
  `<li data-id=\u{E000}0\u{E000}>\u{E000}1\u{E000} · \u{E000}2\u{E000}</li>`,
);

const rows = computed(() => {
  const result = topRevenue();
  const ids = result.column("id").values as readonly number[];
  const revenues = result.column("revenue").values as readonly number[];
  return ids.map((id, i) => ({ id, revenue: revenues[i] }));
});

/** Render the dashboard into `root`; returns the disposer. */
export function Dashboard(root: Element): () => void {
  const view = html`
    <section>
      <h1>Top regions by revenue</h1>
      <select value=${region} onchange=${() => undefined}>
        <option value="EU">EU</option>
        <option value="NA">NA</option>
        <option value="APAC">APAC</option>
      </select>
      <ul>
        ${keyed(rows, { key: (row) => row.id }, (row) => html`
          <li data-id=${row.id}>#${row.id} — ${row.revenue}</li>
        `)}
      </ul>
    </section>
  `;
  return mount(view, root);
}

// rowTemplate stays available for markup-string-driven rendering:
export function renderSaleRow(root: Element, sale: Sale): () => void {
  const node = rowTemplate([sale.id, sale.region, sale.revenue]);
  root.appendChild(node.fragment);
  return () => node.dispose();
}