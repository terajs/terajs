import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryHistory,
  createRouter,
  getRouteDataResourceKey,
  getRouteDataResourceKeys,
  type RouteDefinition,
  type RouteMatch,
  type RouteModule
} from "@terajs/router";
import { invalidateResources, onMounted, onUnmounted } from "@terajs/runtime";
import { mount, unmount } from "./mount";
import { RouterView } from "./routeOutlet";
import { createRouteView } from "./routerView";

function route(id: string, path: string, module: RouteModule, children?: RouteDefinition[]): RouteDefinition {
  return {
    id, path, filePath: `/pages/${id}.tera`,
    component: async () => module,
    children,
    middleware: [], layouts: [], meta: {}, prerender: true, hydrate: "eager", edge: false
  };
}

function layout() {
  const section = document.createElement("section");
  section.append(document.createElement("input"), RouterView());
  return section;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("nested route refresh", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    unmount(root);
    root.remove();
  });

  async function start(path: string, routes: RouteDefinition[]) {
    const router = createRouter(routes, { history: createMemoryHistory(path) });
    mount(createRouteView(router, { autoStart: false, applyMeta: false }), root);
    await router.start();
    await flush();
    return async (target: string) => {
      await router.navigate(target);
      await flush();
    };
  }

  it("refreshes a nested page on query and hash changes without replacing its layouts", async () => {
    const load = vi.fn(({ fullPath }: { fullPath: string }) => fullPath);
    const page = route("results", "results", {
      load,
      default: ({ data }: { data: string }) => document.createTextNode(data)
    });
    const group = route("group", "group", { default: layout }, [page]);
    const navigate = await start("/app/group/results?q=one#top", [
      route("app", "/app", { default: layout }, [group])
    ]);
    const fields = root.querySelectorAll("input");
    expect(fields).toHaveLength(2);
    fields[1].value = "draft";

    await navigate("/app/group/results?q=two#top");
    expect(root.textContent).toBe("/app/group/results?q=two#top");
    await navigate("/app/group/results?q=two#end");
    expect(root.textContent).toBe("/app/group/results?q=two#end");
    expect(load).toHaveBeenCalledTimes(3);
    expect(root.querySelectorAll("input")[0]).toBe(fields[0]);
    expect(root.querySelectorAll("input")[1]).toBe(fields[1]);
    expect(fields[1].value).toBe("draft");
  });

  it("updates query and hash props without a loader on path-derived branches", async () => {
    const navigate = await start("/docs/page?lang=en#first", [
      route("docs", "/docs", { default: layout }),
      route("page", "/docs/page", {
        default: ({ query, hash }: Pick<RouteMatch, "query" | "hash">) => document.createTextNode(`${query.lang}:${hash}`)
      })
    ]);
    expect(root.textContent).toBe("en:first");
    await navigate("/docs/page?lang=fr#first");
    expect(root.textContent).toBe("fr:first");
    await navigate("/docs/page?lang=fr#last");
    expect(root.textContent).toBe("fr:last");
  });

  it("refreshes once per invalidation even if the loader reuses the data object", async () => {
    const record = { revision: 0 };
    const load = vi.fn(() => {
      record.revision++;
      return record;
    });
    const mounted = vi.fn();
    const unmounted = vi.fn();
    const details = route("details", "details", {
      load,
      default: ({ data }: { data: typeof record }) => {
        onMounted(mounted);
        onUnmounted(unmounted);
        return document.createTextNode(String(data.revision));
      }
    });
    const navigate = await start("/apps/42/details", [route("app", "/apps/:id", { default: layout }, [details])]);
    const parent = root.querySelector("section");
    expect(root.textContent).toBe("1");

    await invalidateResources(getRouteDataResourceKey("unrelated"));
    expect(load).toHaveBeenCalledTimes(1);
    await invalidateResources(getRouteDataResourceKey("details"));
    expect(root.textContent).toBe("2");
    await invalidateResources(getRouteDataResourceKeys("details"));
    expect(root.textContent).toBe("3");
    await navigate("/apps/42/details");
    expect(root.textContent).toBe("4");
    expect(root.querySelector("section")).toBe(parent);
    expect(load).toHaveBeenCalledTimes(4);
    expect(mounted).toHaveBeenCalledTimes(4);
    expect(unmounted).toHaveBeenCalledTimes(3);
  });

  it("does not replace a newer query with a late result from an invalidation", async () => {
    const pending = Promise.withResolvers<string>();
    const load = vi.fn()
      .mockResolvedValueOnce("initial")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce("current");
    const page = route("results", "results", {
      load,
      default: ({ data }: { data: string }) => document.createTextNode(data)
    });
    const navigate = await start("/app/results?q=one", [route("app", "/app", { default: layout }, [page])]);
    const refreshing = invalidateResources(getRouteDataResourceKey("results"));
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    await navigate("/app/results?q=two");
    expect(root.textContent).toBe("current");

    pending.resolve("obsolete");
    await refreshing;
    expect(root.textContent).toBe("current");
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("keeps an unchanged page without data mounted when its URL stays the same", async () => {
    const form = route("form", "form", { default: () => document.createElement("textarea") });
    const navigate = await start("/app/form", [route("app", "/app", { default: layout }, [form])]);
    const field = root.querySelector("textarea")!;
    field.value = "draft";
    await navigate("/app/form");
    expect(root.querySelector("textarea")).toBe(field);
    expect(field.value).toBe("draft");
  });

  it("delivers a new page only to its new parent when replacing an intermediate branch", async () => {
    const events: string[] = [];
    const section = (name: string) => route(name, name, {
      default: () => {
        events.push(name);
        return layout();
      }
    }, [route(name + "-page", "page", {
      default: () => {
        events.push(name + "-page");
        return document.createTextNode(name);
      }
    })]);
    const navigate = await start("/app/one/page", [
      route("app", "/app", { default: layout }, [section("one"), section("two")])
    ]);
    await navigate("/app/two/page");
    expect(root.textContent).toBe("two");
    expect(events).toEqual(["one", "one-page", "two", "two-page"]);
  });

  it("clears and restores page data as a route becomes a layout and then a page again", async () => {
    let version = 0;
    const item = route("item", "item", { default: () => document.createTextNode("item") });
    const orders = route("orders", "orders", {
      load: () => `list:${++version}`,
      default: ({ data }: { data?: string }) => {
        const section = document.createElement("section");
        section.append(data ?? "", RouterView());
        return section;
      }
    }, [item]);
    const navigate = await start("/app/orders", [route("app", "/app", { default: layout }, [orders])]);
    expect(root.textContent).toBe("list:1");
    await navigate("/app/orders/item");
    expect(root.textContent).toBe("item");
    await navigate("/app/orders");
    expect(root.textContent).toBe("list:2");
  });
});
