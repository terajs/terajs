import { afterEach, describe, expect, it, vi } from "vitest";
import type { IRElementNode, IRForNode, IRIfNode, IRModule } from "@terajs/compiler";
import { signal } from "@terajs/reactivity";
import { createMemoryHistory, createRouter, type RouteDefinition } from "@terajs/router";
import {
  applyHMRUpdate,
  component,
  getCurrentContext,
  inject,
  onCleanup,
  onMounted,
  onUnmounted,
  provide,
  setCurrentContext,
  use,
  type ProvidingComponent
} from "@terajs/runtime";
import { renderComponent, type FrameworkComponent } from "./render";
import { jsx } from "./jsx-runtime";
import { mount, unmount } from "./mount";
import { renderIRModuleToFragment } from "./renderFromIR";
import { RouterView } from "./routeOutlet";
import { createRouteView } from "./routerView";

interface WorkspaceScope {
  id: string;
}

describe("component scopes in the web renderer", () => {
  afterEach(() => {
    setCurrentContext(null);
    vi.restoreAllMocks();
  });

  it.each(["setup", "template"])("isolates roots after a failed %s", (phase) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const key = Symbol("scoped");
    const cleanup = vi.fn();
    const Missing = component({ name: "Missing" }, () => document.createTextNode(""));
    const fail = () => {
      use(Missing);
      return document.createTextNode("unreachable");
    };
    const Owner = component({ name: "FailedOwner" }, () => {
      provide("private");
      provide(key, "private");
      onCleanup(cleanup);
      return phase === "setup" ? fail() : fail;
    });
    expect(() => renderComponent(Owner)).toThrow("no ancestor");
    expect(getCurrentContext()).toBeNull();
    expect(cleanup).toHaveBeenCalledOnce();
    const sibling = renderComponent(() => {
      expect(() => use(Owner)).toThrow("no ancestor");
      return document.createTextNode(inject(key, "isolated"));
    });
    expect(sibling.node.textContent).toBe("isolated");
    expect(sibling.ctx.parent).toBeNull();
  });

  it("preserves JSX child hooks and disposes only its own providers", () => {
    const events: string[] = [];
    const Child = component({ name: "JsxChild" }, (): Text => {
      const label = use(Parent);
      onMounted(() => events.push("mount"));
      onUnmounted(() => events.push("unmount"));
      onCleanup(() => events.push("cleanup"));
      return document.createTextNode(label);
    });
    const Parent = component<Record<string, never>, string>({ name: "JsxParent" }, () => {
      provide("parent");
      return jsx(Child, {});
    });
    const root = document.createElement("div");
    mount(Parent, root);
    expect(root.textContent).toBe("parent");
    expect(events).toEqual(["mount"]);
    unmount(root);
    expect(events).toEqual(["mount", "unmount", "cleanup"]);
    const update = vi.fn(() => document.createTextNode("stale"));
    applyHMRUpdate("JsxChild", update, null);
    expect(update).not.toHaveBeenCalled();
  });

  it("gives plain JSX children their own ancestry when a branch reappears", async () => {
    const events: string[] = [];
    const shown = signal(true);
    function Leaf(): Text {
      const label = use<string>(Owner);
      onMounted(() => events.push("mount"));
      onUnmounted(() => events.push("unmount"));
      return document.createTextNode(label);
    }
    function Owner() {
      provide("visible");
      return () => shown() ? jsx(Leaf, {}) : document.createTextNode("hidden");
    }
    const root = document.createElement("div");
    mount(Owner, root);
    await Promise.resolve();
    expect(root.textContent).toBe("visible");
    shown.set(false);
    await Promise.resolve();
    expect(events).toEqual(["mount", "unmount"]);
    shown.set(true);
    await Promise.resolve();
    unmount(root);
    expect(events).toEqual(["mount", "unmount", "mount", "unmount"]);
  });

  it("only hot-reloads mounted providers after one of two roots unmounts", () => {
    if (process.env.NODE_ENV === "production") return;
    const Owner = component<{ id: string }>({ name: "LiveScope" }, ({ id }) => {
      provide(id);
      return document.createTextNode(id);
    });
    const first = document.createElement("div");
    const second = document.createElement("div");
    mount(Owner, first, { id: "first" });
    mount(Owner, second, { id: "second" });
    unmount(first);
    const calls: string[] = [];
    const refresh = ({ id }: { id: string }) => {
      calls.push(id);
      provide(id);
      return document.createTextNode(id);
    };
    applyHMRUpdate("LiveScope", refresh, null);
    applyHMRUpdate("LiveScope", refresh, null);
    unmount(second);
    applyHMRUpdate("LiveScope", refresh, null);
    expect(calls).toEqual(["second", "second"]);
  });

  it("preserves ancestry through conditional and keyed loop ownership", () => {
    const observed: WorkspaceScope[] = [];
    let Workspace!: ProvidingComponent<WorkspaceScope, Record<string, never>, Node | (() => Node)>;

    const DeepChild = component({ name: "DeepChild" }, () => {
      observed.push(use(Workspace));
      const element = document.createElement("span");
      element.textContent = "child";
      return element;
    });

    Workspace = component<Record<string, never>, WorkspaceScope>(
      { name: "Workspace" },
      () => {
        const scope = provide({ id: "workspace-1" });
        const visible = signal(true);
        const rows = signal([{ id: 1 }, { id: 2 }]);
        const ir: IRModule = {
          filePath: "/Workspace.tera",
          template: [{
            type: "if",
            condition: "visible",
            then: [{
              type: "for",
              each: "rows",
              item: "row",
              index: "index",
              body: [{
                type: "element",
                tag: "DeepChild",
                props: [{
                  kind: "bind",
                  name: "key",
                  value: "row.id",
                  binding: { kind: "simple-path", segments: ["row", "id"] }
                }],
                children: [],
                loc: undefined,
                flags: { hasDirectives: false }
              } as IRElementNode],
              loc: undefined,
              flags: {},
              isStructural: true
            } as IRForNode],
            else: [],
            loc: undefined,
            flags: {}
          } as IRIfNode],
          meta: {},
          route: null,
          hasAsyncResource: false
        };

        return () => renderIRModuleToFragment(ir, {
          scope,
          visible,
          rows,
          __components: { DeepChild }
        });
      }
    );

    const result = renderComponent(Workspace, {});

    expect(result.node.textContent).toBe("childchild");
    expect(observed).toHaveLength(2);
    expect(observed[0]).toBe(observed[1]);
    expect(observed[0]?.id).toBe("workspace-1");
  });

  it("isolates two rendered roots using the same provider component", () => {
    const observed: string[] = [];
    let Workspace!: ProvidingComponent<WorkspaceScope, { id: string }, Node | (() => Node)>;
    const Child = component<{ label: string }>({ name: "Child" }, (props) => {
      observed.push(`${use(Workspace).id}:${props.label}`);
      return document.createElement("span");
    });

    Workspace = component<{ id: string }, WorkspaceScope>(
      { name: "Workspace" },
      (props) => {
        provide({ id: props.id });
        return () => renderComponent(Child, { label: "direct-prop" }).node;
      }
    );

    renderComponent(Workspace, { id: "first" });
    renderComponent(Workspace, { id: "second" });

    expect(observed).toEqual(["first:direct-prop", "second:direct-prop"]);
  });

  it("retains a routed scope across siblings but replaces it when the owner changes", async () => {
    const root = document.createElement("div");
    const observed: WorkspaceScope[] = [];
    const Workspace = component<{ params: { id: string } }, WorkspaceScope>(
      { name: "RoutedWorkspace" },
      ({ params }) => {
        provide({ id: params.id });
        return () => RouterView();
      }
    );
    const page = (name: string) => component({ name }, () => {
      const scope = use(Workspace);
      observed.push(scope);
      return document.createTextNode(scope.id + ":" + name);
    });
    const router = createRouter([{
      ...route("workspace", "/workspace/:id", Workspace),
      children: [
        route("first", "first", page("First")),
        route("second", "second", page("Second"))
      ]
    }], { history: createMemoryHistory("/workspace/one/first") });
    mount(createRouteView(router), root);
    try {
      await vi.waitFor(() => expect(root.textContent).toBe("one:First"));
      await router.navigate("/workspace/one/second");
      await vi.waitFor(() => expect(root.textContent).toBe("one:Second"));
      expect(observed[1]).toBe(observed[0]);
      await router.navigate("/workspace/two/first");
      await vi.waitFor(() => expect(root.textContent).toBe("two:First"));
      expect(observed[2]).not.toBe(observed[0]);
      expect(getCurrentContext()).toBeNull();
    } finally {
      unmount(root);
    }
  });
});

function route(id: string, path: string, view: FrameworkComponent): RouteDefinition {
  return {
    id, path, filePath: "/pages/" + id + ".tera",
    component: async () => ({ default: view }),
    middleware: [], layouts: [], meta: {}, prerender: true, hydrate: "eager", edge: false
  };
}
