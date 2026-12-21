# Changelog

## 1.5.1

- Fixed `--hub` starters requesting unpublished adapter versions. SignalR, Socket.IO, and WebSocket starters now use each adapter's own version range.
- Kept bound checkboxes, radio buttons, text inputs, textareas, and single-select dropdowns in sync after user edits. Dropdowns now apply the selected value when their options become available.
- Fixed production startup when HTML includes helper scripts marked with `data-terajs-ignore-bootstrap`. Apps with their own entry script still start only once.
- Fixed browser bundling for the SignalR and Socket.IO adapters. Both can load installed clients on demand or use clients supplied by the app.
- Shared one development runtime across generated startup code, components, and app imports so server calls and resource updates reach the same app.
- Fixed hot reload for mounted `.tera` components. Template edits preserve setup state, script edits clean up replaced instances, and same-named components in different files update independently.

## 1.5.0

- Added component-scoped `provide(value)` and `use(ProviderComponent)` alongside keyed `provide` and `inject`. Consumers resolve the nearest matching ancestor across loops, conditional branches, and route outlets.
- Preserved pending edits when multiple queues share an atomic storage adapter. Flushing one tab's edits no longer removes another tab's changes or a newer replacement.
- Added SignalR access token and connection options, connection state, and opt-in event and connection listeners. Existing subscribers still receive only resource invalidations.
- Compiled `.tera` route loaders can use local helpers outside component setup. Access to component state from a loader now reports a compile-time error.
- Compiled pages and layouts can now render loader values on the server using the same route props and default slot as the browser.
- Isolated prefetched data and modules per router. Guarded routes skip prefetch, parent middleware runs before child middleware, and redirect loops stop on a repeated destination.
- Fixed default child matching at the parent's URL and resolved each enclosing layout once for route files with or without a leading slash.
- Restricted route snapshots to the initial render attempt. Failed link prefetches can retry on a later interaction without an unhandled rejection.
- Nested pages now display fresh data after route invalidation, query changes, and hash changes without remounting unchanged layouts.
- Fixed stale route failures overwriting newer pages. Retry now applies only to the failed load, and nested pages recover after a loading or error screen replaces their layout.
- Preserved configured middleware and route settings when a page overrides only some fields. Vite now builds its route module from the shared manifest.
- Updated the CLI and new projects to Vite 8.4.4. The app and plugin now require a patched Vite release matching `~8.1.7 || ~8.2.5 || ^8.3.7` when using Vite.
- Fixed watcher cancellation during batches and effect cleanup on disposal or failed setup. Nested effects stop before cleanup callbacks can trigger more updates.
- Reduced production overhead for writes with one ordinary subscriber and avoided duplicate dependency tracking for repeated reads. Explicit batches and computed propagation still use the existing scheduler.

## 1.4.0

- Added first-class default and named scoped slots to `.tera` templates, including live child-provided values, fallback content, keyed row reuse, nested structures, and parent-owned event scope across web and SSR rendering.
- Preserved reactive property descriptors when compiled child components normalize props so mounted children receive late object updates without conditional remount workarounds.
- Kept component cleanup attached to stable fragment boundaries so replacing an internal `v-if` branch does not dispose the parent component's reactive state or leave workspace shells blank.
- Corrected SFC compilation and package entrypoints so published packages include required runtime modules such as `dist/types.js`.
- Hardened reactivity package artifacts so published packages include runtime modules such as `dist/ref.js`.

## 1.2.2

- Fixed `.tera` event modifiers so `.prevent` and `.stop` bind the base event name and apply modifier behavior instead of silently registering invalid event names.
- Added Tera-native SPA navigation ergonomics with built-in `<Link>` support in SFC templates, global same-origin link interception, and a `router.push()` alias for `router.navigate()`.
- Prevented protected deep links from loading route modules before middleware redirects by removing the generated app shell's initial route prefetch.
- Reduced Vite dev module weight by making SFC auto-imports usage-based and suppressing fallback inline sourcemaps for generated `.tera` and virtual modules.

## 1.2.1

- Wired `.tera` style blocks through the Vite web build so regular and scoped styles are registered at runtime, with HMR cleanup for updated modules.
- Fixed scoped CSS rewriting inside nested group at-rules such as `@media` so selectors are scoped without corrupting the at-rule itself.
- Preserved normal host elements that use `v-if`, `v-else-if`, or `v-else` so wrapper classes, scoped style attributes, and layout containers render correctly.

## 1.2.0

- Backfilled the public docs story around `@terajs/app`: the reactivity guide now covers `ref`, `reactive`, and `shallowRef` alongside `signal`, `state`, and `computed`, and the API reference now documents `withErrorBoundary()` plus the `web.*` router context helpers accurately.
- Hardened the docs-site code-highlighting path by switching the public site from Prism globals to Refractor-backed HTML rendering, removing the production `Prism is not defined` failure path from deployed docs pages.
- Tightened docs, examples, and API-reference route metadata so live search and AI summaries describe the current shipped surface instead of older single-transport or signal-only wording.
- Added canonical route metadata support across `@terajs/shared` and `@terajs/renderer-web` so apps can declare explicit or automatic canonical URLs through route head metadata.
- Add debugging support for composables
- Expanded the unreleased DevTools slice across `@terajs/devtools`, `@terajs/vite-plugin`, `@terajs/app`, `@terajs/shared`, `@terajs/reactivity`, and `@terajs/sfc` with richer workbench panels, stronger component/value drilldown, improved instrumentation metadata, and unified overlay theming plus explicit AI bridge controls.

## 1.1.4

- Reduced production overhead across core reactive and renderer hot paths by gating debug instrumentation out of production runtime work.
- Added compiler-emitted simple-path binding hints plus renderer fast paths for common text and prop bindings.
- Improved IR keyed `for` reuse for stable single-root rows so repeated list churn preserves more DOM and setup work.
- Added reproducible framework and route-startup benchmark harnesses used to validate the current performance release story.

## 1.0.5

- Fixed DevTools connected-mode regressions that could remount active tabs, stack iframe listeners, and leave stale component hover highlights behind while live events were streaming.
- Fixed the VS Code live bridge auto-attach path so stale manifest metadata no longer reattaches the same dead `/live/...` endpoint in a request loop after the receiver goes away.
- Hardened DevTools component discovery so DOM markers and lifecycle registry data are merged instead of dropping page/layout nodes when only part of the tree reports lifecycle events.

## 1.0.0

- Public Terajs release surface aligned to `1.0.0` across the publishable packages.
- App-facing facade stabilized around `@terajs/app`, `@terajs/app/vite`, and `@terajs/app/devtools`.
- DevTools development bridge shipped with the same-origin `/_terajs/devtools/bridge` manifest route, sanitized session export, live session reveal, and VS Code AI bridge hooks.
- Realtime transport coverage includes SignalR, Socket.IO, and raw WebSockets adapters.
- Local-first queue contracts ship with retry hooks, durable queue storage, and `MutationConflictResolver` strategies for `replace`, `ignore`, and `merge` decisions.
