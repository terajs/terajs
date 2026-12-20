# @terajs/router

Routing primitives for Terajs applications.

This package provides route matching, navigation state, in-memory history, route prefetching, route data loading contracts, and merged route metadata resolution.

## Install

```bash
npm install @terajs/router
```

## Core APIs

- `createRouter(routes, options?)`
- `createMemoryHistory(initialPath?)`
- `matchRoute(routes, target)`
- `loadRouteMatch(match, options?)`
- `prefetchRouteMatch(match)`
- `prefetchRoute(router, target)`
- `clearPrefetchedRouteMatches(target?, router?)`
- `createRouteHydrationSnapshot(loaded)`
- `resolveLoadedRouteMetadata(loaded)`
- `getRouteDataResourceKey(routeId)`
- `getRouteDataResourceKeys(routeIds)`

Browser history integration lives in `@terajs/renderer-web` and the top-level `@terajs/app` package.

## Minimal Example

```ts
import { createRouter, createMemoryHistory } from "@terajs/router";

const router = createRouter(
  [
    {
      id: "home",
      path: "/",
      filePath: "/routes/index.tera",
      layout: null,
      middleware: [],
      prerender: true,
      hydrate: "eager",
      edge: false,
      meta: {},
      layouts: [],
      component: async () => ({ default: () => document.createTextNode("Home") })
    }
  ],
  { history: createMemoryHistory("/") }
);

await router.start();
```

## Prefetch and middleware

`prefetchRoute(router, target)` returns `null` for unknown routes or when any
matched route has middleware. It does not run guards, import modules, load data,
or change history in those cases. The lower-level `prefetchRouteMatch(match)`
rejects guarded matches. Use `prefetchRoute` for speculative links.

On navigation, guards run from parent to child with the final target. A guard
shared across levels runs once. A block or redirect stops the remaining guards.
Redirecting back to a destination already visited in that chain blocks navigation.

Unguarded prefetches share one load per router and full path, including query
and fragment. The next normal load consumes the result. A standalone
`matchRoute` result shares only with that exact match. Explicit server requests
bypass prefetch, and matching hydration snapshots take precedence.

`router.stop()` drops that router's prefetches. Use
`clearPrefetchedRouteMatches(target, router)` for one path or pass `undefined`
as the target for the whole router. Omitting the router clears across all scopes.

## Metadata and AI resolution

`resolveLoadedRouteMetadata()` merges route-facing metadata from three places:

- outer-to-inner layout components
- the route definition itself
- the loaded page component module

That merged result includes:

- `meta`
- optional `ai`
- normalized `route` information including layout ids

This is the contract used by head updates, SSR metadata output, and DevTools route/meta/AI inspection.

## Notes

- Route loading and metadata resolution are framework-agnostic contracts.
- Browser-specific behavior belongs in history adapters and renderer packages.
