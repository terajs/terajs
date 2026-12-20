import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryHistory,
  createRouteHydrationSnapshot,
  createRouter,
  loadRouteMatch,
  type RouteDefinition,
  type RouteModule
} from "@terajs/router";
import { Debug } from "@terajs/shared";
import { mount, unmount } from "./mount";
import { RouterView } from "./routeOutlet";
import { createRouteView, type RouteViewOptions } from "./routerView";

function page(id: string, path: string, load: RouteModule["load"] = () => id): RouteDefinition {
  return {
    id,
    path,
    filePath: `/pages/${id}.tera`,
    component: async () => ({
      default: ({ data }: { data: string }) => document.createTextNode(data),
      load
    }),
    middleware: [],
    layouts: [],
    meta: { title: id },
    prerender: true,
    hydrate: "eager",
    edge: false
  };
}

function orders(details: RouteDefinition): RouteDefinition {
  return {
    ...page("orders", "/orders"),
    component: async () => ({
      default: () => {
        const parent = document.createElement("section");
        parent.append(RouterView());
        return parent;
      }
    }),
    children: [page("list", "list"), details]
  };
}

// Navigation commits the match before the view finishes loading its modules and data.
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("route view recovery", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (root.hasChildNodes()) unmount(root);
    root.remove();
    document.title = "";
    vi.restoreAllMocks();
  });

  async function start(path: string, routes: RouteDefinition[], options: RouteViewOptions = {}) {
    const router = createRouter(routes, { history: createMemoryHistory(path) });
    mount(createRouteView(router, { ...options, autoStart: false }), root);
    await router.start();
    await flush();
    return router;
  }

  async function startWithFailure(load: RouteModule["load"], other?: RouteModule["load"]) {
    const error = vi.fn<NonNullable<RouteViewOptions["error"]>>(() => document.createTextNode("failed"));
    const router = await start("/", [page("home", "/", load), page("other", "/other", other)], { error });
    expect(error).toHaveBeenCalledTimes(1);
    return { router, retry: error.mock.calls[0][0].retry };
  }

  it("discards a snapshot when the first page has a different query", async () => {
    const load = vi.fn().mockReturnValueOnce("server").mockReturnValue("fresh");
    const pages = [page("reports", "/reports", load)];
    const match = createRouter(pages).resolve("/reports?page=1")!;
    const hydrationSnapshot = createRouteHydrationSnapshot(await loadRouteMatch(match));
    const router = await start("/reports?page=2", pages, { hydrationSnapshot });
    expect(root.textContent).toBe("fresh");

    await router.navigate("/reports?page=1");
    await flush();
    expect(root.textContent).toBe("fresh");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("does not replay a snapshot when returning to an interrupted initial load", async () => {
    const load = vi.fn().mockReturnValueOnce("server").mockReturnValue("fresh");
    const reports = page("reports", "/reports", load);
    const pages = [reports, page("home", "/")];
    const match = createRouter(pages).resolve("/reports")!;
    const hydrationSnapshot = createRouteHydrationSnapshot(await loadRouteMatch(match));
    const pending = Promise.withResolvers<unknown>();
    const component = reports.component;
    reports.component = vi.fn(component).mockReturnValueOnce(pending.promise);
    const router = await start("/reports", pages, { hydrationSnapshot });

    await router.navigate("/");
    await flush();
    expect(root.textContent).toBe("home");
    await router.navigate("/reports");
    await flush();
    pending.resolve(await component());
    await flush();
    expect(root.textContent).toBe("fresh");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("ignores late failures from an aborted load after the next page is visible", async () => {
    const debug = vi.spyOn(Debug, "emit");
    const slow = Promise.withResolvers<string>();
    const load = vi.fn<NonNullable<RouteModule["load"]>>(() => slow.promise);
    const error = vi.fn(() => document.createTextNode("failed"));
    const router = await start("/slow", [page("slow", "/slow", load), page("fast", "/fast")], { error });

    await router.navigate("/fast");
    await flush();
    expect(load.mock.calls[0][0].signal?.aborted).toBe(true);
    expect(root.textContent).toBe("fast");
    slow.reject(new Error("late failure"));
    await flush();

    expect(root.textContent).toBe("fast");
    expect(document.title).toBe("fast");
    expect(error).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalledWith("error:router", expect.objectContaining({ to: "/fast" }));
  });

  it("keeps a newer pending view intact and reports only its own failure", async () => {
    const old = Promise.withResolvers<string>();
    const next = Promise.withResolvers<string>();
    const error = vi.fn(({ target }: { target: string }) => document.createTextNode(target));
    const router = await start("/", [
      page("home", "/"),
      page("old", "/old", () => old.promise),
      page("next", "/next", () => next.promise)
    ], {
      keepPreviousDuringLoading: true,
      pending: ({ match }) => document.createTextNode(` loading ${match.fullPath}`),
      error
    });

    await router.navigate("/old");
    await flush();
    await router.navigate("/next");
    await flush();
    old.reject(new Error("superseded"));
    await flush();
    expect(root.textContent).toBe("home loading /next");
    expect(error).not.toHaveBeenCalled();

    const failure = new Error("offline");
    next.reject(failure);
    await flush();
    expect(root.textContent).toBe("/next");
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target: "/next", error: failure }));
  });

  it("remounts a nested route after retry and then reuses the recovered parent", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("details");
    const router = await start("/orders/list", [orders(page("details", "details", load))], {
      error: ({ retry }) => {
        const button = document.createElement("button");
        button.textContent = "retry";
        button.onclick = retry;
        return button;
      }
    });
    expect(root.textContent).toBe("list");

    await router.navigate("/orders/details");
    await flush();
    expect(root.textContent).toBe("retry");
    root.querySelector("button")!.click();
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(root.textContent).toBe("details");

    const recovered = root.querySelector("section");
    expect(recovered).not.toBeNull();
    await router.navigate("/orders/list");
    await flush();
    expect(root.querySelector("section")).toBe(recovered);
    expect(root.textContent).toBe("list");
  });

  it.each([true, false])("only reuses a still-mounted parent (keep previous: %s)", async (keepPrevious) => {
    const details = Promise.withResolvers<string>();
    const router = await start("/orders/list", [orders(page("details", "details", () => details.promise))], {
      keepPreviousDuringLoading: keepPrevious,
      loading: () => document.createTextNode("loading")
    });
    const parent = root.querySelector("section");
    await router.navigate("/orders/details");
    await flush();
    expect(root.textContent).toBe(keepPrevious ? "listloading" : "loading");

    details.resolve("details");
    await flush();
    expect(root.textContent).toBe("details");
    expect(root.querySelector("section") === parent).toBe(keepPrevious);
  });

  it("accepts one retry per failure, including when the retry itself fails", async () => {
    const load = vi.fn().mockRejectedValueOnce("offline").mockRejectedValueOnce("busy").mockResolvedValue("ok");
    const retries: Array<() => Promise<void>> = [];
    await start("/", [page("home", "/", load)], {
      error: ({ error, retry }) => {
        retries.push(retry);
        return document.createTextNode(String(error));
      }
    });
    expect(root.textContent).toBe("offline");
    await Promise.all([retries[0](), retries[0]()]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(root.textContent).toBe("busy");
    await retries[1]();
    await retries[1]();
    expect(root.textContent).toBe("ok");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("retires a retry when navigating away, even after returning to the same URL", async () => {
    const load = vi.fn().mockRejectedValueOnce("offline").mockResolvedValue("ok");
    const other = vi.fn(() => "other");
    const { router, retry } = await startWithFailure(load, other);
    await router.navigate("/other");
    await flush();
    await retry();
    expect(other).toHaveBeenCalledTimes(1);
    await router.navigate("/");
    await flush();
    await retry();
    expect(load).toHaveBeenCalledTimes(2);
    expect(root.textContent).toBe("ok");
  });

  it("discards a late retry result after a fresh visit to the same URL", async () => {
    const pending = Promise.withResolvers<string>();
    const load = vi.fn()
      .mockRejectedValueOnce("offline")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue("fresh");
    const { router, retry } = await startWithFailure(load);
    const retrying = retry();
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    await router.navigate("/other");
    await flush();
    await router.navigate("/");
    await flush();
    expect(root.textContent).toBe("fresh");

    pending.resolve("obsolete");
    await retrying;
    expect(root.textContent).toBe("fresh");
  });

  it("does not restart a failed load after unmount", async () => {
    const load = vi.fn().mockRejectedValue("offline");
    const { retry } = await startWithFailure(load);
    unmount(root);
    await retry();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("ignores a pending not-found result after unmount", async () => {
    const notFound = vi.fn(() => document.createTextNode("missing"));
    const router = createRouter([], { history: createMemoryHistory("/missing") });
    mount(createRouteView(router, { notFound }), root);
    unmount(root);
    await flush();
    expect(notFound).not.toHaveBeenCalled();
  });
});
