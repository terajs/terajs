import { describe, expect, it, vi } from "vitest";
import { Debug } from "@terajs/shared";
import type { RouteDefinition } from "./definition";
import {
  createMemoryHistory,
  createRouter,
  matchRoute,
  type NavigationGuard
} from "./runtime";

const loadComponent = async () => ({ default: null });

function route(overrides: Partial<RouteDefinition>): RouteDefinition {
  return {
    id: "index",
    path: "/",
    filePath: "/pages/index.tera",
    component: loadComponent,
    layout: null,
    middleware: [],
    prerender: true,
    hydrate: "eager",
    edge: false,
    meta: {},
    layouts: [],
    ...overrides
  };
}

describe("matchRoute", () => {
  it("extracts params, query, and hash", () => {
    const matched = matchRoute(
      [route({ path: "/blog/:slug", filePath: "/pages/blog/[slug].tera" })],
      "/blog/hello-world?draft=1&tag=tera&tag=router#summary"
    );

    expect(matched).not.toBeNull();
    expect(matched?.params).toEqual({ slug: "hello-world" });
    expect(matched?.query).toEqual({ draft: "1", tag: ["tera", "router"] });
    expect(matched?.hash).toBe("summary");
  });

  it("prefers static routes over param routes", () => {
    const matched = matchRoute(
      [
        route({ path: "/blog/:slug", filePath: "/pages/blog/[slug].tera" }),
        route({ path: "/blog/new", filePath: "/pages/blog/new.tera" })
      ],
      "/blog/new"
    );

    expect(matched?.route.filePath).toBe("/pages/blog/new.tera");
  });

  it("exposes a parent-to-leaf branch for nested path routes", () => {
    const matched = matchRoute(
      [
        route({ id: "migrations", path: "/migrations", filePath: "/pages/migrations/index.tera" }),
        route({ id: "migration", path: "/migrations/:id", filePath: "/pages/migrations/[id].tera" }),
        route({ id: "mapping", path: "/migrations/:id/mapping", filePath: "/pages/migrations/[id]/mapping.tera" })
      ],
      "/migrations/123/mapping"
    );

    expect(matched?.route.id).toBe("mapping");
    expect(matched?.branch?.map((entry) => entry.route.path)).toEqual([
      "/migrations",
      "/migrations/:id",
      "/migrations/:id/mapping"
    ]);
    expect(matched?.branch?.[1].params).toEqual({ id: "123" });
  });

  it("prefers static branch parents over dynamic siblings", () => {
    const matched = matchRoute(
      [
        route({ id: "dynamicParent", path: "/migrations/:id", filePath: "/pages/migrations/[id].tera" }),
        route({ id: "newParent", path: "/migrations/new", filePath: "/pages/migrations/new/index.tera" }),
        route({ id: "connect", path: "/migrations/new/connect", filePath: "/pages/migrations/new/connect.tera" })
      ],
      "/migrations/new/connect"
    );

    expect(matched?.route.id).toBe("connect");
    expect(matched?.branch?.map((entry) => entry.route.id)).toEqual(["newParent", "connect"]);
  });

  it("supports explicit children with relative paths", () => {
    const matched = matchRoute(
      [
        route({
          id: "workspace",
          path: "/workspace",
          filePath: "/pages/workspace.tera",
          children: [
            route({
              id: "workspaceDocuments",
              path: "documents",
              filePath: "/pages/workspace/documents.tera"
            })
          ]
        })
      ],
      "/workspace/documents"
    );

    expect(matched?.route.id).toBe("workspaceDocuments");
    expect(matched?.route.path).toBe("/workspace/documents");
    expect(matched?.branch?.map((entry) => entry.route.id)).toEqual(["workspace", "workspaceDocuments"]);
  });

  it("matches the default child at its parent's URL without changing named siblings", () => {
    const landing = route({ id: "landing", path: "" });
    const routes = [
      route({ id: "list", path: "/projects" }),
      route({
        id: "project", path: "/projects/:id",
        children: [route({ id: "edit", path: "edit" }), landing]
      })
    ];
    const matched = matchRoute(routes, "/projects/42/?tab=files#recent");

    expect(matched?.branch?.map(entry => entry.route.id)).toEqual(["project", "landing"]);
    expect(matched?.route).toMatchObject({ id: "landing", path: "/projects/:id" });
    expect(matched?.params).toEqual({ id: "42" });
    expect(matched?.fullPath).toBe("/projects/42?tab=files#recent");
    expect(matched?.query).toEqual({ tab: "files" });
    expect(matched?.hash).toBe("recent");
    expect(matchRoute(routes, "/projects/42/edit")?.branch?.map(entry => entry.route.id))
      .toEqual(["project", "edit"]);
    expect(landing.path).toBe("");
  });

  it("keeps the explicit root and intermediate defaults in the branch", () => {
    const root = route({
      id: "root", path: "/",
      children: [route({
        id: "section", path: "",
        children: [route({ id: "home", path: "" })]
      })]
    });

    expect(matchRoute([root], "/")?.branch?.map(entry => entry.route.id))
      .toEqual(["root", "section", "home"]);
  });

  it("preserves declaration order and static route priority when selecting defaults", () => {
    const first = route({ id: "first", path: "/items/:key" });
    const second = route({
      id: "second", path: "/items/:id",
      children: [route({ id: "default", path: "" })]
    });
    const fixed = route({ id: "fixed", path: "/items/new" });

    expect(matchRoute([first, second], "/items/1")?.route.id).toBe("first");
    expect(matchRoute([second, first], "/items/1")?.route.id).toBe("default");
    expect(matchRoute([second, fixed], "/items/new")?.route.id).toBe("fixed");
  });

  it("does not include path-prefix siblings in explicit child branches", () => {
    const matched = matchRoute(
      [
        route({
          id: "migrationQueue",
          path: "/migrations",
          filePath: "/pages/migrations/index.tera"
        }),
        route({
          id: "migrationWorkspace",
          path: "/migrations/:id",
          filePath: "/pages/migrations/[id]/index.tera",
          children: [
            route({
              id: "migrationConnect",
              path: "connect",
              filePath: "/pages/migrations/[id]/connect.tera"
            })
          ]
        })
      ],
      "/migrations/123/connect"
    );

    expect(matched?.route.id).toBe("migrationConnect");
    expect(matched?.branch?.map((entry) => entry.route.id)).toEqual([
      "migrationWorkspace",
      "migrationConnect"
    ]);
    expect(matched?.branch?.map((entry) => entry.route.path)).toEqual([
      "/migrations/:id",
      "/migrations/:id/connect"
    ]);
  });
});

describe("createRouter", () => {
  it("starts from history and exposes current route", async () => {
    const history = createMemoryHistory("/dashboard?tab=signals");
    const router = createRouter([
      route({ path: "/dashboard", filePath: "/pages/dashboard.tera" })
    ], { history });

    const result = await router.start();

    expect(result.type).toBe("success");
    expect(router.getCurrentRoute()?.query).toEqual({ tab: "signals" });
  });

  it("navigates and notifies subscribers", async () => {
    const history = createMemoryHistory("/");
    const router = createRouter([
      route({ path: "/", filePath: "/pages/index.tera" }),
      route({ path: "/docs/:section", filePath: "/pages/docs/[section].tera" })
    ], { history });
    const listener = vi.fn();

    router.subscribe(listener);
    await router.start();
    const result = await router.navigate("/docs/router");

    expect(result.type).toBe("success");
    expect(router.getCurrentRoute()?.params).toEqual({ section: "router" });
    expect(history.getLocation()).toBe("/docs/router");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("supports push as an alias for navigate", async () => {
    const history = createMemoryHistory("/");
    const router = createRouter([
      route({ path: "/", filePath: "/pages/index.tera" }),
      route({ path: "/docs", filePath: "/pages/docs.tera" })
    ], { history });

    await router.start();
    const result = await router.push("/docs");

    expect(result.type).toBe("success");
    expect(router.getCurrentRoute()?.fullPath).toBe("/docs");
    expect(history.getLocation()).toBe("/docs");
  });

  it("tracks pending navigation state around async transitions", async () => {
    let releaseGuard: (() => void) | undefined;
    const history = createMemoryHistory("/");
    const router = createRouter(
      [
        route({ path: "/", filePath: "/pages/index.tera" }),
        route({ path: "/docs", filePath: "/pages/docs.tera", middleware: ["slow"] })
      ],
      {
        history,
        middleware: {
          slow: () => new Promise<void>((resolve) => {
            releaseGuard = resolve;
          })
        }
      }
    );
    const listener = vi.fn();

    router.subscribeNavigation(listener);
    await router.start();

    const navigation = router.navigate("/docs");
    expect(router.getNavigationState()).toEqual({
      pending: true,
      from: expect.objectContaining({ fullPath: "/" }),
      to: "/docs",
      source: "push"
    });

    releaseGuard?.();
    await navigation;

    expect(router.getNavigationState()).toEqual({
      pending: false,
      from: null,
      to: null,
      source: null
    });
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ pending: true, to: "/docs" }));
    expect(listener).toHaveBeenLastCalledWith({
      pending: false,
      from: null,
      to: null,
      source: null
    });
  });

  it("blocks navigation when middleware returns false", async () => {
    const debugSpy = vi.spyOn(Debug, "emit");
    const authGuard: NavigationGuard = () => false;
    const history = createMemoryHistory("/");
    const router = createRouter(
      [
        route({ path: "/", filePath: "/pages/index.tera" }),
        route({ path: "/admin", filePath: "/pages/admin.tera", middleware: ["auth"] })
      ],
      {
        history,
        middleware: { auth: authGuard }
      }
    );

    await router.start();
    const result = await router.navigate("/admin");

    expect(result).toEqual({
      type: "blocked",
      from: expect.objectContaining({ pathname: "/" }),
      to: "/admin"
    });
    expect(router.getCurrentRoute()?.pathname).toBe("/");
    expect(history.getLocation()).toBe("/");
    expect(debugSpy).toHaveBeenCalledWith(
      "route:warn",
      expect.objectContaining({ to: "/admin" })
    );
    debugSpy.mockRestore();
  });

  it("redirects navigation when middleware returns a path", async () => {
    const authGuard: NavigationGuard = ({ to }) =>
      to.pathname === "/admin" ? "/signin?redirect=%2Fadmin" : true;
    const history = createMemoryHistory("/");
    const router = createRouter(
      [
        route({ path: "/", filePath: "/pages/index.tera" }),
        route({ path: "/admin", filePath: "/pages/admin.tera", middleware: ["auth"] }),
        route({ path: "/signin", filePath: "/pages/signin.tera" })
      ],
      {
        history,
        middleware: { auth: authGuard }
      }
    );

    await router.start();
    const result = await router.navigate("/admin");

    expect(result.type).toBe("redirect");
    expect(router.getCurrentRoute()?.pathname).toBe("/signin");
    expect(router.getCurrentRoute()?.query).toEqual({ redirect: "/admin" });
    expect(history.getLocation()).toBe("/signin?redirect=%2Fadmin");
  });

  it("emits a router error when no route matches", async () => {
    const debugSpy = vi.spyOn(Debug, "emit");
    const router = createRouter([], { history: createMemoryHistory("/") });

    const result = await router.navigate("/missing");

    expect(result).toEqual({
      type: "not-found",
      from: null,
      to: "/missing"
    });
    expect(debugSpy).toHaveBeenCalledWith(
      "error:router",
      expect.objectContaining({ to: "/missing" })
    );
    debugSpy.mockRestore();
  });

  it("does not mutate document head during navigation", async () => {
    document.head.innerHTML = '<meta name="description" content="baseline">';
    document.title = "Baseline";

    const router = createRouter(
      [
        route({ path: "/", filePath: "/pages/index.tera" }),
        route({
          path: "/docs",
          filePath: "/pages/docs.tera",
          meta: { title: "Docs", description: "Read the docs" }
        })
      ],
      { history: createMemoryHistory("/") }
    );

    await router.start();
    await router.navigate("/docs");

    expect(document.title).toBe("Baseline");
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe("baseline");
    expect(document.head.querySelector('meta[name="terajs-ai-hint"]')).toBeNull();
  });
});
