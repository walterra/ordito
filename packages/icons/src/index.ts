/**
 * @orditojs/icons — root barrel: both starter sets plus the option types.
 *
 * Importing from here pulls in every icon of every set. For bundle size,
 * import the icons you use instead — per set (`@orditojs/icons/heroicons`)
 * or per icon (`@orditojs/icons/heroicons/check`); see the package README.
 */

// option + component types
export type {
  IconOptions,
  IconComponent,
  Reactive,
  ResolvedIconOptions,
} from "./icon.ts";
export { resolveIconOptions } from "./icon.ts";

// starter sets
export * from "./heroicons/index.ts";
export * from "./ui/index.ts";