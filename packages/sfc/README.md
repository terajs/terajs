# @terajs/sfc

Parser and compiler helpers for `.tera` single-file components.

Most applications consume this package through `@terajs/app/vite` or `@terajs/vite-plugin`. Use `@terajs/sfc` directly when building custom tooling, transforms, or tests around `.tera` files.

## The `.tera` block model

Terajs SFCs can combine these structured blocks in one file:

```text
<template>
<script>
<style>
<meta>
<ai>
<route>
```

Those blocks are all part of the shipped surface. `meta`, `ai`, and `route` are not placeholder concepts.

## What this package exports

- `parseSFC()` for turning source text into a parsed descriptor
- `compileTemplate()` for template compilation work
- `compileScript()` for script transformation work
- SFC types and structured error helpers

## Minimal parse example

```ts
import { parseSFC } from "@terajs/sfc";

const source = `
<template>
  <h1>{{ title() }}</h1>
</template>

<script>
  import { signal } from "@terajs/app";
  const title = signal("Hello");
</script>
`;

const parsed = parseSFC(source, "/src/pages/index.tera");
```

## Usage guidance

- Use `.tera` files for route-facing authoring and cohesive page/layout composition.
- Keep advanced transforms in tooling layers such as the Vite plugin or custom build tooling.
- Use the package directly when you need parser/compiler behavior without the full application plugin.

## Route loaders

Declare a loader as a named function or a standalone `export const load` in the script block:

```ts
import type { RouteLoadContext } from "@terajs/router";

const productKey = (id: string) => id.trim().toUpperCase();

export async function load({ params: { id } }: RouteLoadContext) {
  return { key: productKey(id) };
}
```

Loaders run independently of component setup. They can use imports, local functions,
arrow helpers and primitive constants. The compiler follows helper references and
keeps the helpers available to the template. Accessing component props, slots,
events or per-instance state from a loader is a compile error. Use the loader
context for request data and import shared services from their own modules.

Custom tooling should emit `compileScript()`'s `setupCode` and `moduleCode` in the
same module. The former contains imports and setup; the latter contains the loader
and its local helpers. The compiler does not execute loaders or schedule navigation.

## Scoped slots

Reusable components expose scoped values from a slot outlet:

```html
<slot :item="item" :index="index">No row renderer</slot>
```

Consumers provide parent-owned content with `#default` or a named slot:

```html
<VirtualScroller :items="items.get()">
  <template #default="{ item, index }">
    <button @click="openItem(item.id, index)">{{ item.label }}</button>
  </template>
</VirtualScroller>
```

`v-slot:name` is the supported long form. Scoped bindings use object
destructuring and may alias child values, such as `{ index: position }`.

## Related packages

- `@terajs/vite-plugin`: turns parsed SFCs into route-aware application modules
- `@terajs/compiler`: lower-level template compiler pipeline
- `@terajs/devtools`: consumes SFC-derived route, metadata, and component context at runtime
