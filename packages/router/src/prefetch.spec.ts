import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPrefetchedRouteMatches,
  createRouteHydrationSnapshot,
  createRouter,
  loadRouteMatch,
  matchRoute,
  prefetchRoute,
  prefetchRouteMatch,
  type RouteDefinition,
  type RouteLoadContext
} from "./index";

const target = "/orders/42?view=open#items";

function page(name: string, overrides: Partial<RouteDefinition> = {}): RouteDefinition {
  return {
    id: "orders",
    path: "/orders/:id",
    filePath: "/pages/orders/[id].tera",
    component: async () => ({ default: name, load: () => name }),
    meta: { title: name },
    middleware: [],
    layouts: [],
    prerender: true,
    hydrate: "eager",
    edge: false,
    ...overrides
  };
}

afterEach(() => clearPrefetchedRouteMatches());

describe("prefetch ownership", () => {
  it("does not return or consume another router's page, data or metadata", async () => {
    const a = createRouter([page("one")]);
    const b = createRouter([page("two")]);
    const first = await prefetchRoute(a, target);

    expect(await loadRouteMatch(b.resolve(target)!)).toMatchObject({
      component: "two", data: "two", resolved: { meta: { title: "two" } }
    });
    expect(await loadRouteMatch(a.resolve(target)!)).toBe(first);
  });

  it("deduplicates within one router, even when two routers share the same route tree", async () => {
    let calls = 0;
    const routes = [page("parent", {
      path: "/orders",
      children: [page("child", { path: ":id", component: async () => ({ load: () => ++calls }) })]
    })];
    const a = createRouter(routes);
    const b = createRouter(routes);
    const [first, duplicate, other] = await Promise.all([
      prefetchRoute(a, target),
      prefetchRouteMatch(a.resolve(target)!),
      prefetchRoute(b, target)
    ]);

    expect(duplicate).toBe(first);
    expect(other).not.toBe(first);
    expect(calls).toBe(2);
    await a.navigate(target);
    expect(await loadRouteMatch(a.getCurrentRoute()!)).toBe(first);
    expect(await loadRouteMatch(b.resolve(target)!)).toBe(other);
    expect((await loadRouteMatch(a.resolve(target)!)).data).toBe(3);
  });

  it("scopes a standalone prefetch to that exact match", async () => {
    const routes = [page("orders")];
    const match = matchRoute(routes, target)!;
    const first = await prefetchRouteMatch(match);
    expect(await loadRouteMatch(matchRoute(routes, target)!)).not.toBe(first);
    expect(await loadRouteMatch(match)).toBe(first);
  });

  it("never answers an explicit server request from a speculative client load", async () => {
    const router = createRouter([page("orders", {
      component: async () => ({ load: ({ server }: RouteLoadContext) => server?.locals?.viewer ?? "client" })
    })]);
    const client = await prefetchRoute(router, target);
    const result = await loadRouteMatch(router.resolve(target)!, { serverContext: { locals: { viewer: "server" } } });
    expect(result.data).toBe("server");
    expect(await loadRouteMatch(router.resolve(target)!)).toBe(client);
  });

  it("respects query, fragment, manual bypass and explicit clearing", async () => {
    const router = createRouter([page("orders")]);
    const first = await prefetchRoute(router, target);
    const other = await prefetchRoute(router, target + "-more");
    expect(other).not.toBe(first);
    expect(await prefetchRoute(router, target.replace("open", "new"))).not.toBe(first);
    expect(await loadRouteMatch(router.resolve(target)!, { preferPrefetched: false })).not.toBe(first);
    expect(await prefetchRoute(router, target)).toBe(first);
    clearPrefetchedRouteMatches(target);
    expect(await prefetchRoute(router, target)).not.toBe(first);
    expect(await prefetchRoute(router, target + "-more")).toBe(other);
    clearPrefetchedRouteMatches();
    expect(await prefetchRoute(router, target + "-more")).not.toBe(other);
  });

  it("lets hydration supersede a prefetch without serving it again on refresh", async () => {
    const router = createRouter([page("client")]);
    const first = await prefetchRoute(router, target);
    const snapshot = createRouteHydrationSnapshot({ ...first!, data: "server" });
    const match = router.resolve(target)!;
    expect((await loadRouteMatch(match, { hydrationSnapshot: snapshot })).data).toBe("server");
    expect(await loadRouteMatch(match)).not.toBe(first);
  });

  it("can clear one router's target or all of its entries without affecting another", async () => {
    const routes = [page("orders")];
    const a = createRouter(routes);
    const b = createRouter(routes);
    const first = await prefetchRoute(a, target);
    const second = await prefetchRoute(b, target);
    const related = await prefetchRoute(a, "/orders/43");
    clearPrefetchedRouteMatches(target, a);
    expect(await prefetchRoute(a, target)).not.toBe(first);
    expect(await prefetchRoute(a, "/orders/43")).toBe(related);
    clearPrefetchedRouteMatches(undefined, a);
    expect(await prefetchRoute(a, "/orders/43")).not.toBe(related);
    expect(await prefetchRoute(b, target)).toBe(second);
  });

  it("stopping one router drops only its prefetches", async () => {
    const routes = [page("orders")];
    const a = createRouter(routes);
    const b = createRouter(routes);
    const first = await prefetchRoute(a, target);
    const second = await prefetchRoute(b, target);
    a.stop();
    expect(await prefetchRoute(a, target)).not.toBe(first);
    expect(await prefetchRoute(b, target)).toBe(second);
  });

  it("an old failure cannot evict a successful retry for the same path", async () => {
    let fail!: (error: Error) => void;
    const component = vi.fn(async () => ({ default: "retry" }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const router = createRouter([page("orders", { component })]);
    const old = prefetchRoute(router, target);
    clearPrefetchedRouteMatches(target);
    const retry = await prefetchRoute(router, target);
    fail(new Error("old load"));
    await expect(old).rejects.toThrow("old load");
    expect(await loadRouteMatch(router.resolve(target)!)).toBe(retry);
    expect(component).toHaveBeenCalledTimes(2);
  });

  it("retries a failed prefetch without interfering with another router", async () => {
    const component = vi.fn(async () => ({ default: "ready" })).mockRejectedValueOnce(new Error("offline"));
    const a = createRouter([page("orders", { component })]);
    const b = createRouter([page("orders")]);
    const other = await prefetchRoute(b, target);
    await expect(prefetchRoute(a, target)).rejects.toThrow("offline");
    expect((await prefetchRoute(a, target))?.component).toBe("ready");
    expect(await loadRouteMatch(b.resolve(target)!)).toBe(other);
  });
});

describe("middleware and speculative work", () => {
  it("waits for actual navigation before doing any guarded work", async () => {
    const access = vi.fn(() => false);
    const load = vi.fn();
    const component = vi.fn(async () => ({ load }));
    const layout = vi.fn(async () => ({ default: "shell" }));
    const router = createRouter([page("orders", {
      middleware: ["access"], component, layouts: [{ id: "shell", filePath: "/layout.tera", component: layout }]
    })], { middleware: { access } });
    const changed = vi.fn();
    router.subscribeNavigation(changed);
    expect(await prefetchRoute(router, target)).toBeNull();
    expect(access).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(router.history.getLocation()).toBe("/");
    expect((await router.navigate(target)).type).toBe("blocked");
    expect(access).toHaveBeenCalledTimes(1);
    expect(component).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it("does not let lower-level prefetch skip a guard", async () => {
    const component = vi.fn(async () => ({ default: "private" }));
    const match = matchRoute([page("orders", { middleware: ["access"], component })], target)!;
    await expect(prefetchRouteMatch(match)).rejects.toThrow(/middleware/);
    expect(component).not.toHaveBeenCalled();
  });

  it.each(["explicit", "inferred"])("honors a guarded %s parent before a child", async (kind) => {
    const parent = page("parent", { path: "/orders", middleware: ["access"] });
    const child = page("child", { path: kind === "explicit" ? ":id" : "/orders/:id" });
    const routes = kind === "explicit" ? [{ ...parent, children: [child] }] : [parent, child];
    const access = vi.fn(() => false);
    const router = createRouter(routes, { middleware: { access } });
    expect(await prefetchRoute(router, target)).toBeNull();
    expect(access).not.toHaveBeenCalled();
    expect((await router.navigate(target)).type).toBe("blocked");
    expect(router.getCurrentRoute()).toBeNull();
    expect(access).toHaveBeenCalledTimes(1);
  });

  it("does not prefetch or enter a guarded default child through its parent URL", async () => {
    const access = vi.fn(() => false);
    const component = vi.fn(async () => ({ default: "private" }));
    const router = createRouter([page("parent", {
      path: "/orders/:id",
      children: [page("details", { path: "", middleware: ["access"], component })]
    })], { middleware: { access } });

    expect(await prefetchRoute(router, target)).toBeNull();
    expect(access).not.toHaveBeenCalled();
    expect((await router.navigate(target)).type).toBe("blocked");
    expect(access).toHaveBeenCalledTimes(1);
    expect(component).not.toHaveBeenCalled();
  });

  it.each([
    { type: "parameter", parent: "/orders", child: ":id" },
    { type: "default", parent: "/orders/:id", child: "" }
  ])("runs parent and $type child guards in order with the final target", async ({ parent, child }) => {
    const events: string[] = [];
    const router = createRouter([page("parent", {
      path: parent, middleware: ["access"],
      children: [page("child", {
        path: child, middleware: ["access", "child"],
        component: async () => ({ load: () => events.push("load") })
      })]
    })], { middleware: {
      access: async ({ to }) => { events.push("access:" + to.fullPath); },
      child: ({ to }) => { events.push("child:" + to.params.id); }
    } });
    expect(await prefetchRoute(router, target)).toBeNull();
    expect(events).toEqual([]);
    expect((await router.navigate(target)).type).toBe("success");
    await loadRouteMatch(router.getCurrentRoute()!);
    expect(events).toEqual(["access:" + target, "child:42", "load"]);
  });

  it("preserves guard errors and permits a later navigation after a failure", async () => {
    const access = vi.fn(async () => true).mockRejectedValueOnce(new Error("not ready"));
    const router = createRouter([page("orders", { middleware: ["access"] })], { middleware: { access } });
    expect(await prefetchRoute(router, target)).toBeNull();
    await expect(router.navigate(target)).rejects.toThrow("not ready");
    expect(router.getNavigationState().pending).toBe(false);
    expect(router.history.getLocation()).toBe("/");
    expect((await router.navigate(target)).type).toBe("success");
    expect(access).toHaveBeenCalledTimes(2);
  });

  it("stops a parent redirecting into its own guarded branch and recovers on the next navigation", async () => {
    const access = vi.fn()
      .mockReturnValueOnce("/orders/login")
      .mockReturnValueOnce("/orders/login/")
      .mockReturnValue(true);
    const router = createRouter([
      page("parent", {
        path: "/orders", middleware: ["access"],
        children: [page("login", { path: "login" }), page("order", { path: ":id" })]
      })
    ], { middleware: { access } });

    expect((await router.navigate(target)).type).toBe("blocked");
    expect(access).toHaveBeenCalledTimes(2);
    expect(router.getNavigationState().pending).toBe(false);
    expect(router.history.getLocation()).toBe("/");
    expect((await router.navigate(target)).type).toBe("success");
    expect(router.getCurrentRoute()?.fullPath).toBe(target);
  });

  it("redirects only on navigation and short-circuits remaining guards", async () => {
    const child = vi.fn();
    const router = createRouter([
      page("parent", { path: "/orders", middleware: ["access"] }),
      page("orders", { middleware: ["child"] }),
      page("login", { path: "/login" })
    ], { middleware: { access: () => "/login", child } });
    expect(await prefetchRoute(router, target)).toBeNull();
    expect(router.getCurrentRoute()).toBeNull();
    expect((await router.navigate(target)).type).toBe("redirect");
    expect(router.history.getLocation()).toBe("/login");
    expect(child).not.toHaveBeenCalled();
  });
});
