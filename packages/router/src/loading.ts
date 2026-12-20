import { Debug } from "@terajs/shared";
import type { ServerContext } from "@terajs/shared";
import type { RouteDefinition } from "./definition.js";
import { summarizeLoadedRouteBranch, summarizeRouteBranch } from "./debugPayload.js";
import { resolveLoadedRouteMetadata, type ResolvedRouteMetadata } from "./meta.js";
import type { RouteMatch, Router } from "./runtime.js";
import { routeMiddleware } from "./middleware.js";
import { prefetchOnce, takePrefetch } from "./prefetchCache.js";

export { clearPrefetchedRouteMatches } from "./prefetchCache.js";

export interface RouteLoadContext {
  route: RouteDefinition;
  params: RouteMatch["params"];
  query: RouteMatch["query"];
  hash: string;
  pathname: string;
  fullPath: string;
  signal?: AbortSignal;
  server?: ServerContext;
}

export interface RouteModule<TComponent = unknown, TData = unknown> {
  default?: TComponent;
  load?: (context: RouteLoadContext) => Promise<TData> | TData;
}

export interface LoadedLayoutModule {
  definition: NonNullable<RouteDefinition["layouts"]>[number];
  module: unknown;
  component: unknown;
}

export interface LoadedRouteBranchEntry {
  match: RouteMatch;
  module: unknown;
  component: unknown;
}

export interface LoadedRouteMatch<TData = unknown> {
  match: RouteMatch;
  module: unknown;
  component: unknown;
  branch: LoadedRouteBranchEntry[];
  layouts: LoadedLayoutModule[];
  resolved: ResolvedRouteMetadata;
  data?: TData;
}

export interface RouteHydrationSnapshot<TData = unknown> {
  to: string;
  params: RouteMatch["params"];
  query: RouteMatch["query"];
  hash: string;
  data?: TData;
  resolved: ResolvedRouteMetadata;
}

function hasDefaultExport(value: unknown): value is { default: unknown } {
  return typeof value === "object" && value !== null && "default" in value;
}

function hasLoadFunction<TData>(value: unknown): value is RouteModule<unknown, TData> {
  return typeof value === "object" && value !== null && "load" in value && typeof (value as RouteModule).load === "function";
}

/**
 * Loads a matched route module, its layouts, and optional route data.
 *
 * Hydration snapshots can be supplied to skip loader execution during
 * client boot.
 */
export async function loadRouteMatch<TData = unknown>(
  match: RouteMatch,
  options: {
    signal?: AbortSignal;
    hydrationSnapshot?: RouteHydrationSnapshot<TData>;
    serverContext?: ServerContext;
    preferPrefetched?: boolean;
  } = {}
): Promise<LoadedRouteMatch<TData>> {
  const hydrationSnapshot = options.hydrationSnapshot?.to === match.fullPath
    ? options.hydrationSnapshot
    : undefined;

  if (options.serverContext === undefined && options.preferPrefetched !== false) {
    const prefetched = takePrefetch<TData>(match);
    if (prefetched && !hydrationSnapshot && !routeMiddleware(match).length) return prefetched;
  }

  Debug.emit("route:load:start", {
    to: match.fullPath,
    route: match.route.path,
    params: match.params,
    query: match.query,
    branch: summarizeRouteBranch(match),
    hydrated: hydrationSnapshot !== undefined
  });

  try {
    const branchMatches = match.branch && match.branch.length > 0 ? match.branch : [match];
    const [branchModules, layoutModules] = await Promise.all([
      Promise.all(
        branchMatches.map(async (branchMatch) => {
          const routeModule = await branchMatch.route.component();
          return {
            match: branchMatch,
            module: routeModule,
            component: hasDefaultExport(routeModule) ? routeModule.default : routeModule
          } satisfies LoadedRouteBranchEntry;
        })
      ),
      Promise.all(
        match.route.layouts.map(async (layoutDefinition) => {
          const layoutModule = await layoutDefinition.component();
          return {
            definition: layoutDefinition,
            module: layoutModule,
            component: hasDefaultExport(layoutModule) ? layoutModule.default : layoutModule
          } satisfies LoadedLayoutModule;
        })
      )
    ]);
    const leafLoaded = branchModules[branchModules.length - 1];
    const routeModule = leafLoaded?.module;

    let data: TData | undefined = hydrationSnapshot?.data;

    if (!hydrationSnapshot && hasLoadFunction<TData>(routeModule)) {
      const load = (
        routeModule as RouteModule<unknown, TData> & {
          load: NonNullable<RouteModule<unknown, TData>["load"]>;
        }
      ).load;

      data = await load({
        route: match.route,
        params: match.params,
        query: match.query,
        hash: match.hash,
        pathname: match.pathname,
        fullPath: match.fullPath,
        signal: options.signal,
        server: options.serverContext
      });
    }

    const loaded = {
      match,
      module: routeModule,
      component: leafLoaded?.component,
      branch: branchModules,
      layouts: layoutModules,
      resolved: hydrationSnapshot?.resolved ?? (undefined as unknown as ResolvedRouteMetadata),
      data
    };

    if (!hydrationSnapshot) {
      loaded.resolved = resolveLoadedRouteMetadata(loaded);
    }

    Debug.emit("route:load:end", {
      to: match.fullPath,
      route: match.route.path,
      layoutCount: layoutModules.length,
      hasData: data !== undefined,
      title: loaded.resolved.meta.title,
      branch: summarizeLoadedRouteBranch(loaded),
      leafRoute: {
        id: loaded.match.route.id,
        path: loaded.match.route.path,
        filePath: loaded.match.route.filePath
      },
      hydrated: hydrationSnapshot !== undefined
    });
    Debug.emit("route:meta:resolved", {
      to: match.fullPath,
      meta: loaded.resolved.meta,
      ai: loaded.resolved.ai,
      route: loaded.resolved.route,
      branch: summarizeLoadedRouteBranch(loaded),
      leafRoute: {
        id: loaded.match.route.id,
        path: loaded.match.route.path,
        filePath: loaded.match.route.filePath
      }
    });

    return loaded;
  } catch (error) {
    Debug.emit("error:router", {
      message: error instanceof Error ? error.message : "Route load failed",
      to: match.fullPath,
      route: match.route.path,
      branch: summarizeRouteBranch(match),
      error
    });
    throw error;
  }
}

/**
 * Serializes loaded route data and metadata for hydration handoff.
 */
export function createRouteHydrationSnapshot<TData = unknown>(
  loaded: LoadedRouteMatch<TData>
): RouteHydrationSnapshot<TData> {
  return {
    to: loaded.match.fullPath,
    params: loaded.match.params,
    query: loaded.match.query,
    hash: loaded.match.hash,
    data: loaded.data,
    resolved: loaded.resolved
  };
}

function prefetchUnguarded<TData>(match: RouteMatch): Promise<LoadedRouteMatch<TData>> {
  return prefetchOnce(match, () => loadRouteMatch<TData>(match, { preferPrefetched: false }));
}

/**
 * Prefetch an unguarded match. Use prefetchRoute for speculative links
 * where middleware or a missing match should skip prefetch without an error.
 */
export function prefetchRouteMatch<TData = unknown>(
  match: RouteMatch
): Promise<LoadedRouteMatch<TData>> {
  if (routeMiddleware(match).length) {
    return Promise.reject(new Error("Cannot prefetch a route with middleware. Navigate to the route instead."));
  }
  return prefetchUnguarded<TData>(match);
}

/** Return null for unknown or guarded targets without starting a navigation. */
export async function prefetchRoute<TData = unknown>(
  router: Router,
  target: string
): Promise<LoadedRouteMatch<TData> | null> {
  const match = router.resolve(target);
  if (!match || routeMiddleware(match).length) return null;
  return prefetchUnguarded<TData>(match);
}
