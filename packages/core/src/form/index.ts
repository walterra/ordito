/**
 * @orditojs/core/form — the schema-native form entry point (#89).
 *
 * Schemas and `createForm` — reachable without pulling the dom runtime.
 *
 * The export list mirrors the form section of the top-level barrel
 * (`src/index.ts`) exactly — the deep-exports guard test pins it.
 */

export {
  object,
  string,
  number,
  boolean,
  type Schema,
  type StringSchema,
  type NumberSchema,
  type BooleanSchema,
  type ObjectSchema,
  type ArraySchema,
  array,
  isArraySchema,
  type Issue,
  type Result,
} from "./schema.ts";
export {
  createForm,
  type FormApi,
  type FieldApi,
  type CreateFormOptions,
  type FieldAsyncValidator,
  type SubmitResult,
  type FieldApiFor,
  type ArrayFieldApi,
  type ObjectFieldApi,
  type ArrayItemApi,
  type ObjectItemApi,
  type ScalarItemApi,
  type BoundaryParse,
  type BoundaryParseResult,
} from "./form.ts";