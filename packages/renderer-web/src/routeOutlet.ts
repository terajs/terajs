import type { LoadedRouteBranchEntry, LoadedRouteMatch, Router } from "@terajs/router";
import { getCurrentContext, onCleanup, runWithCurrentContext } from "@terajs/runtime";
import { unmount } from "./mount.js";
import {
  bindRouteOutletRenderContext,
  readRouteOutletRenderContext
} from "./routeOutletContext.js";

export interface RouteOutletController<TData = unknown> {
  readonly router: Router;
  getLoaded(): LoadedRouteMatch<TData> | null;
  setLoaded(loaded: LoadedRouteMatch<TData>): void;
  subscribe(listener: (loaded: LoadedRouteMatch<TData>) => void): () => void;
  renderDepth(
    loaded: LoadedRouteMatch<TData>,
    depth: number,
    outletsUsed: Set<number>
  ): Node;
}

export interface RouteOutletRenderContext<TData = unknown> {
  controller: RouteOutletController<TData>;
  depth: number;
  outletsUsed: Set<number>;
}

const routeOutletStack: RouteOutletRenderContext[] = [];

export function createRouteOutletController<TData>(
  router: Router,
  renderDepth: RouteOutletController<TData>["renderDepth"]
): RouteOutletController<TData> {
  let loaded: LoadedRouteMatch<TData> | null = null;
  const listeners = new Set<(loaded: LoadedRouteMatch<TData>) => void>();

  return {
    router,
    renderDepth,
    getLoaded: () => loaded,
    setLoaded: (nextLoaded) => {
      loaded = nextLoaded;
      for (const listener of listeners) {
        listener(nextLoaded);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

export function getLoadedBranch(loaded: LoadedRouteMatch<unknown>): LoadedRouteBranchEntry[] {
  return loaded.branch && loaded.branch.length > 0
    ? loaded.branch
    : [{
        match: loaded.match,
        module: loaded.module,
        component: loaded.component
      }];
}

function getBranchEntryKey(entry: LoadedRouteBranchEntry, path = entry.match.pathname): string {
  return `${entry.match.route.id}:${entry.match.route.path}:${path}`;
}

type OutletKey = string | LoadedRouteMatch<unknown> | null;

function getOutletKey(loaded: LoadedRouteMatch<unknown>, depth: number): OutletKey {
  const branch = getLoadedBranch(loaded);
  const entry = branch[depth];
  if (!entry) return null;

  // Layouts keep their state across child loads. Only the page receives loader data.
  if (depth < branch.length - 1) return getBranchEntryKey(entry);

  // A new load can reuse a mutated data object. Compare the result, not the payload.
  return loaded.data === undefined ? getBranchEntryKey(entry, entry.match.fullPath) : loaded;
}

export function getLoadedRenderKey(loaded: LoadedRouteMatch<unknown>, depth: number): string | null {
  const entry = getLoadedBranch(loaded)[depth];
  return entry ? getBranchEntryKey(entry) : null;
}

export function getLeafRenderKey(loaded: LoadedRouteMatch<unknown>): string {
  return getBranchEntryKey({
    match: loaded.match,
    module: loaded.module,
    component: loaded.component
  });
}

export function withRouteOutletRenderContext<T>(
  context: RouteOutletRenderContext,
  render: () => T
): T {
  routeOutletStack.push(context);
  try {
    return render();
  } finally {
    routeOutletStack.pop();
  }
}

function getRouteOutletRenderContext(): RouteOutletRenderContext | null {
  const stacked = routeOutletStack[routeOutletStack.length - 1];
  if (stacked) {
    return stacked;
  }

  return readRouteOutletRenderContext(getCurrentContext());
}

export { bindRouteOutletRenderContext };

function clearOutletHost(root: HTMLElement): void {
  try {
    unmount(root);
  } catch {
    root.innerHTML = "";
  }
}

export function RouterView(): Node {
  const context = getRouteOutletRenderContext();
  if (!context) {
    throw new Error("RouterView must be rendered inside a routed branch managed by createRouteView().");
  }

  context.outletsUsed.add(context.depth);

  const host = document.createElement("div");
  host.setAttribute("data-tera-router-view", "true");
  const ownerContext = getCurrentContext();

  const targetDepth = context.depth + 1;
  let renderedKey: OutletKey = null;

  const renderLoaded = (loaded: LoadedRouteMatch<unknown>) => {
    const entryKey = getOutletKey(loaded, targetDepth);
    if (entryKey === renderedKey) {
      return;
    }

    renderedKey = entryKey;
    clearOutletHost(host);
    if (entryKey === null) return;

    host.appendChild(runWithCurrentContext(
      ownerContext,
      () => context.controller.renderDepth(loaded, targetDepth, context.outletsUsed)
    ));
  };

  // Subscribe before rendering children so a replaced parent removes its old listeners first.
  onCleanup(context.controller.subscribe(renderLoaded));
  const loaded = context.controller.getLoaded();
  if (loaded) {
    renderLoaded(loaded);
  }

  return host;
}
