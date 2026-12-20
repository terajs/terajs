import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, type RouteDefinition } from "@terajs/router";
import { component } from "@terajs/runtime";

import { Link } from "./link";
import { mount, unmount } from "./mount";
import { withRouterContext } from "./routerContext";
import { createRouteView } from "./routerView";

function route(overrides: Partial<RouteDefinition>): RouteDefinition {
  return {
    id: "index",
    path: "/",
    filePath: "/pages/index.tera",
    component: async () => ({ default: () => document.createTextNode("home") }),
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

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("Link", () => {
  it("navigates with the router on normal left click", async () => {
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({ id: "docs", path: "/docs" })
    ], {
      history: createMemoryHistory("/")
    });

    await router.start();
    mount(() => Link({ router, to: "/docs", children: "Docs" }), root);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await flush();

    expect(router.getCurrentRoute()?.fullPath).toBe("/docs");

    unmount(root);
  });

  it("uses replace navigation when requested", async () => {
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({ id: "docs", path: "/docs" })
    ], {
      history: createMemoryHistory("/")
    });

    await router.start();
    const replaceSpy = vi.spyOn(router, "replace");
    mount(() => Link({ router, to: "/docs", replace: true, children: "Docs" }), root);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await flush();

    expect(replaceSpy).toHaveBeenCalledWith("/docs");

    unmount(root);
  });

  it("falls back to normal anchor behavior for non-primary clicks and preserves external hrefs", async () => {
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({ id: "docs", path: "/docs" })
    ], {
      history: createMemoryHistory("/")
    });

    await router.start();
    const navigateSpy = vi.spyOn(router, "navigate");
    mount(() => Link({ router, to: "/docs", children: "Docs" }), root);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 }));
    await flush();

    expect(navigateSpy).not.toHaveBeenCalled();

    unmount(root);

    const externalRoot = document.createElement("div");
    mount(() => Link({ router, to: "https://example.com", children: "External" }), externalRoot);
    const externalAnchor = externalRoot.querySelector("a") as HTMLAnchorElement;
    expect(externalAnchor.getAttribute("href")).toBe("https://example.com");

    unmount(externalRoot);
  });

  it("uses router context when no router prop is provided", async () => {
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({ id: "docs", path: "/docs" })
    ], {
      history: createMemoryHistory("/")
    });

    const App = component({ name: "App" }, () => () => withRouterContext(router, () => Link({ to: "/docs", children: "Docs" })));

    await router.start();
    mount(App, root);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await flush();

    expect(router.getCurrentRoute()?.fullPath).toBe("/docs");

    unmount(root);
  });

  it("updates active classes and aria-current as navigation changes", async () => {
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({ id: "docs", path: "/docs" }),
      route({ id: "docs-api", path: "/docs/api" })
    ], {
      history: createMemoryHistory("/")
    });

    const App = component({ name: "App" }, () => () => withRouterContext(router, () => Link({
      to: "/docs",
      activeClass: "active",
      inactiveClass: "idle",
      children: "Docs"
    })));

    await router.start();
    mount(App, root);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    expect(anchor.className).toBe("idle");
    expect(anchor.getAttribute("aria-current")).toBeNull();

    await router.navigate("/docs/api");
    await flush();

    expect(anchor.className).toBe("active");
    expect(anchor.getAttribute("aria-current")).toBe("page");

    unmount(root);
  });

  it("prefetches a public link once and uses the result on navigation", async () => {
    const load = vi.fn(() => "docs");
    const docs = vi.fn(async () => ({
      default: ({ data }: { data: string }) => document.createTextNode(data),
      load
    }));
    const router = createRouter([route({}), route({ id: "docs", path: "/docs", component: docs })]);
    const root = document.createElement("div");
    const view = document.createElement("div");
    await router.start();
    mount(createRouteView(router, { autoStart: false }), view);
    mount(() => Link({ router, to: "/docs", prefetch: true, children: "Docs" }), root);
    const anchor = root.querySelector("a")!;
    anchor.dispatchEvent(new MouseEvent("mouseenter"));
    anchor.dispatchEvent(new FocusEvent("focus"));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(router.getCurrentRoute()?.fullPath).toBe("/");

    anchor.click();
    await vi.waitFor(() => expect(view.textContent).toBe("docs"));
    expect(docs).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    unmount(view);
    unmount(root);
  });

  it("keeps a failed prefetch local and retries on the next interaction", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("ready");
    const router = createRouter([
      route({}),
      route({
        id: "docs",
        path: "/docs",
        component: async () => ({
          default: ({ data }: { data: string }) => document.createTextNode(data),
          load
        })
      })
    ]);
    const root = document.createElement("div");
    const view = document.createElement("div");
    await router.start();
    mount(createRouteView(router, { autoStart: false }), view);
    mount(() => Link({ router, to: "/docs", prefetch: true, children: "Docs" }), root);
    try {
      const anchor = root.querySelector("a")!;
      anchor.dispatchEvent(new MouseEvent("mouseenter"));
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      expect(view.textContent).toBe("home");
      expect(router.getCurrentRoute()?.fullPath).toBe("/");

      anchor.dispatchEvent(new FocusEvent("focus"));
      anchor.dispatchEvent(new Event("touchstart"));
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      anchor.click();
      await vi.waitFor(() => expect(view.textContent).toBe("ready"));
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      unmount(view);
      unmount(root);
    }
  });

  it("keeps a guarded link pending until navigation is allowed, without speculative imports", async () => {
    let releaseGuard: (() => void) | undefined;
    const load = vi.fn(() => "docs");
    const docsComponent = vi.fn(async () => ({
      default: () => document.createTextNode("docs"),
      load
    }));
    const root = document.createElement("div");
    const router = createRouter([
      route({ path: "/" }),
      route({
        id: "docs",
        path: "/docs",
        component: docsComponent,
        middleware: ["slow"]
      })
    ], {
      history: createMemoryHistory("/"),
      middleware: {
        slow: () => new Promise<void>((resolve) => {
          releaseGuard = resolve;
        })
      }
    });

    const App = component({ name: "App" }, () => () => withRouterContext(router, () => Link({
      to: "/docs",
      prefetch: true,
      pendingClass: "pending",
      activeClass: "active",
      inactiveClass: "idle",
      children: "Docs"
    })));

    await router.start();
    mount(App, root);
    const view = document.createElement("div");
    mount(createRouteView(router, { autoStart: false }), view);

    const anchor = root.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    anchor.dispatchEvent(new FocusEvent("focus"));
    anchor.dispatchEvent(new Event("touchstart"));
    await flush();

    expect(releaseGuard).toBeUndefined();
    expect(docsComponent).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();

    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await flush();

    expect(anchor.className).toBe("pending");
    expect(anchor.getAttribute("data-pending")).toBe("true");
    expect(anchor.getAttribute("aria-busy")).toBe("true");
    expect(docsComponent).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();

    releaseGuard?.();
    await vi.waitFor(() => expect(view.textContent).toBe("docs"));

    expect(router.getCurrentRoute()?.fullPath).toBe("/docs");
    expect(anchor.className).toBe("active");
    expect(docsComponent).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);

    unmount(view);
    unmount(root);
  });
});
