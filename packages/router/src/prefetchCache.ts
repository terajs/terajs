import type { LoadedRouteMatch } from "./loading.js";
import type { RouteMatch, Router } from "./runtime.js";

type PrefetchCache = Map<string, Promise<LoadedRouteMatch>>;
interface PrefetchScope {
  cache?: PrefetchCache;
}

// Keep ownership off public matches and hydration snapshots. A standalone
// match has its own scope, even if another match uses the same definition.
const scopes = new WeakMap<Router | RouteMatch, PrefetchScope>();

// The original clear-by-path API spans routers. Its index must not retain
// the routers, their route modules, or data from completed requests.
const caches = new Set<WeakRef<PrefetchCache>>();
const collected = new FinalizationRegistry<WeakRef<PrefetchCache>>(ref => caches.delete(ref));

function scopeFor(owner: Router | RouteMatch): PrefetchScope {
  let scope = scopes.get(owner);
  if (!scope) {
    scope = {};
    scopes.set(owner, scope);
  }
  return scope;
}

function createCache(): PrefetchCache {
  const cache: PrefetchCache = new Map();
  const ref = new WeakRef(cache);
  caches.add(ref);
  collected.register(cache, ref);
  return cache;
}

export function ownRouteMatch(router: Router, match: RouteMatch | null): RouteMatch | null {
  if (match) scopes.set(match, scopeFor(router));
  return match;
}

export function releasePrefetchScope(router: Router): void {
  scopes.get(router)?.cache?.clear();
  scopes.delete(router);
}

export function prefetchOnce<TData>(
  match: RouteMatch,
  load: () => Promise<LoadedRouteMatch<TData>>
): Promise<LoadedRouteMatch<TData>> {
  const scope = scopeFor(match);
  const cache = scope.cache ??= createCache();
  const key = match.fullPath;
  const existing = cache.get(key);
  if (existing) return existing as Promise<LoadedRouteMatch<TData>>;

  const pending = load().catch(error => {
    // A clear or a previous consumption may already have started a retry.
    if (cache.get(key) === pending) cache.delete(key);
    throw error;
  });
  cache.set(key, pending);
  return pending;
}

export function takePrefetch<TData>(match: RouteMatch): Promise<LoadedRouteMatch<TData>> | undefined {
  const cache = scopes.get(match)?.cache;
  if (!cache) return;
  const pending = cache.get(match.fullPath);
  if (pending) cache.delete(match.fullPath);
  return pending as Promise<LoadedRouteMatch<TData>> | undefined;
}

/** Clear one URL or all entries. Pass a router to limit the clear to its own scope. */
export function clearPrefetchedRouteMatches(target?: string, router?: Router): void {
  function clear(cache: PrefetchCache) {
    if (target) cache.delete(target);
    else cache.clear();
  }

  if (router) {
    const cache = scopes.get(router)?.cache;
    if (cache) clear(cache);
    return;
  }

  for (const ref of caches) {
    const cache = ref.deref();
    if (cache) clear(cache);
    else caches.delete(ref);
  }
}
