---
"@orditojs/core": minor
---

feat(form): array/nested field schemas and boundary-parser interop

`array(item)` schemas validate every item with index-keyed paths (`tags.0`,
`notes.2.title`). `createForm` shape members now map to per-type field APIs:
scalars stay `FieldApi`, arrays become `ArrayFieldApi` (`addItem`/`removeAt`,
per-item error channels, version-stamped dirty tracking across structural
edits), and nested objects become `ObjectFieldApi` with a recursive `fields`
map. Validation errors surface per dotted path with one ranked channel per
leaf path (client > async > server), and `applyServerErrors` accepts
path-keyed errors (`{ "tags.0": "too short" }`). New `parse` hook plus
`form.setValues(raw)` bind ordito form state to any external boundary parser
(pi-schema, zod, …) without adding a runtime dependency: the hook gates
`setValues` and runs as a submit pre-check, feeding its per-path errors into
the client channels. Closes #17.