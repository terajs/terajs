# @terajs/renderer-ssr

Server-side rendering package for Terajs.

Provides string and stream rendering helpers plus route execution helpers for SSR workflows.

Most applications meet this surface through framework or server integration layers. Use it directly when you are composing SSR around Terajs route modules and runtime hydration payloads.

## Install

```bash
npm install @terajs/renderer-ssr
```

## Core APIs

- `renderToString(component, context)`
- `renderToStream(component, context)`
- `executeServerRoute(routes, target, options?)`

## SSR context and result types

Important public types include:

- `SSRContext`
- `SSRHydrationHint`
- `SSRResult`
- `ExecuteServerRouteOptions`
- `ExecuteServerRouteResult`
- `SSRRouteModule`

`SSRContext` and `SSRResult` can carry:

- `meta`
- `route`
- optional `ai`
- serialized resources
- route hydration snapshots
- loader data

## Notes

- Route modules can export `setup(context)`. Compiled pages read `props.data`, `props.route`, `props.params`, `props.query`, and `props.hash`. Explicit `options.props` override these defaults. The same route values remain directly available on the setup context, alongside the server-only `server` field.
- Layouts receive the rendered page through their default slot and the existing `children` binding.
- Pair with `@terajs/router` for route definitions and route loading contracts.
- Pair with `@terajs/renderer-web` for client hydration.
- Keep request/response transport logic in adapter layers where possible.
