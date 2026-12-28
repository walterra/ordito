/**
 * @orditojs/core/data — the columnar data entry point (#89).
 *
 * Tables, lazy query plans, and the grid — reachable without pulling the
 * dom runtime.
 *
 * The export list mirrors the data section of the top-level barrel
 * (`src/index.ts`) exactly — the deep-exports guard test pins it.
 */

export {
  table,
  rawTable,
  type Table,
  type ColumnView,
} from "./table.ts";
export { query, type Query } from "./query.ts";
export {
  createGrid,
  type Grid,
  type GridColumnDef,
  type GridOptions,
  type GridRow,
  type GridWindowed,
  type SortState,
  type SortDirection,
  type GridFilter,
} from "./grid.ts";