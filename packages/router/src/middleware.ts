import type { NavigationGuard, RouteMatch, Router } from "./runtime.js";

// A child loads its parent modules too. Apply the same branch policy to
// navigation and prefetch, without invoking navigation guards speculatively.
export function routeMiddleware(match: RouteMatch): string[] {
  const { branch, route } = match;
  if (!branch || branch.length < 2) return route.middleware;

  let names: Set<string> | undefined;
  for (let i = 0; i < branch.length - 1; i++) {
    const middleware = branch[i].route.middleware;
    if (!middleware.length) continue;
    names ??= new Set();
    for (const name of middleware) names.add(name);
  }
  if (!names) return route.middleware;
  for (const name of route.middleware) names.add(name);
  return [...names];
}

export async function runMiddleware(
  middlewareMap: Record<string, NavigationGuard>,
  names: string[],
  route: RouteMatch,
  from: RouteMatch | null,
  router: Router
): Promise<void | boolean | string> {
  for (const middlewareName of names) {
    const middleware = middlewareMap[middlewareName];
    if (!middleware) {
      throw new Error(`Unknown router middleware: ${middlewareName}`);
    }

    const result = await middleware({ to: route, from, router });
    if (result === false || typeof result === "string") {
      return result;
    }
  }

  return true;
}
