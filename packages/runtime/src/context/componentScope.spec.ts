import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import {
  Debug,
  createComponentContext,
  getCurrentContext,
  setCurrentContext,
  type ComponentContext
} from "@terajs/shared";
import { component } from "../component/component";
import { applyHMRUpdate } from "../hmr";
import { contextStack } from "./contextStack";
import { inject } from "./inject";
import { provide } from "./provide";
import {
  use,
  type ProvidedBy,
  type ProvidingComponent
} from "./use";

interface WorkspaceScope {
  activeStep: string;
  navigate(step: string): void;
}

afterEach(() => {
  setCurrentContext(null);
  contextStack.length = 0;
});

describe("component-scoped context", () => {
  it("resolves an automatic scope from the nearest matching ancestor", () => {
    const Workspace = (() => null) as unknown as ProvidingComponent<WorkspaceScope>;
    const outerScope = createScope("outer");
    const innerScope = createScope("inner");
    const outer = createContext(Workspace, null, "OuterWorkspace");
    const inner = createContext(Workspace, outer, "InnerWorkspace");
    const child = createContext(() => null, inner, "DeepChild");

    setCurrentContext(outer);
    expect(provide(outerScope)).toBe(outerScope);
    setCurrentContext(inner);
    provide(innerScope);
    setCurrentContext(child);

    expect(use(Workspace)).toBe(innerScope);
  });

  it("isolates providers by function identity rather than component name", () => {
    const First = function WorkspaceShell() {} as unknown as ProvidingComponent<WorkspaceScope>;
    const Second = function WorkspaceShell() {} as unknown as ProvidingComponent<WorkspaceScope>;
    const first = createContext(First, null, "WorkspaceShell");
    const child = createContext(() => null, first, "DeepChild");

    setCurrentContext(first);
    provide(createScope("first"));
    setCurrentContext(child);

    expect(use(First).activeStep).toBe("first");
    expect(() => use(Second)).toThrow("no ancestor <WorkspaceShell>");
  });

  it("keeps sibling component instances isolated", () => {
    const Workspace = (() => null) as unknown as ProvidingComponent<WorkspaceScope>;
    const first = createContext(Workspace, null, "WorkspaceOne");
    const second = createContext(Workspace, null, "WorkspaceTwo");
    const firstChild = createContext(() => null, first, "FirstChild");
    const secondChild = createContext(() => null, second, "SecondChild");

    setCurrentContext(first);
    provide(createScope("first"));
    setCurrentContext(second);
    provide(createScope("second"));

    setCurrentContext(firstChild);
    expect(use(Workspace).activeStep).toBe("first");
    setCurrentContext(secondChild);
    expect(use(Workspace).activeStep).toBe("second");
  });

  it("rejects duplicate automatic scopes in one component instance", () => {
    const Workspace = (() => null) as unknown as ProvidingComponent<WorkspaceScope>;
    setCurrentContext(createContext(Workspace, null, "Workspace"));

    provide(createScope("first"));

    expect(() => provide(createScope("second"))).toThrow(
      "already provides an automatic scope"
    );
  });

  it("preserves explicit keyed provide and inject across component ancestry", () => {
    const key = Symbol("router");
    const parent = createContext(() => null, null, "Parent");
    const child = createContext(() => null, parent, "Child");

    setCurrentContext(parent);
    expect(provide(key, { path: "/dashboard" })).toBeUndefined();
    setCurrentContext(child);

    expect(inject(key)).toEqual({ path: "/dashboard" });
  });

  it("preserves keyed root values, missing-key errors and explicit fallbacks", () => {
    const key = Symbol("library");
    expect(() => inject(key)).toThrow("Terajs inject(): no provider found for key.");
    expect(inject(key, undefined)).toBeUndefined();
    expect(provide(key, 0)).toBeUndefined();
    expect(inject(key, 1)).toBe(0);
    expect(provide(key, undefined)).toBeUndefined();
    expect(inject(key, 1)).toBeUndefined();
  });

  it("keeps function keys separate from automatic scopes, including undefined values", () => {
    const Owner = function Owner() {};
    const parent = createContext(Owner, null, "Owner");
    const child = createContext(() => null, parent, "Child");
    setCurrentContext(parent);
    provide(Owner, "library");
    setCurrentContext(child);
    expect(() => use(Owner)).toThrow("no ancestor <Owner>");

    setCurrentContext(parent);
    provide(undefined);
    provide(Owner, "updated");
    setCurrentContext(child);
    expect(use(Owner)).toBeUndefined();
    expect(inject(Owner)).toBe("updated");
  });

  it("resolves only ancestors, even when a recursive component provides its own scope", () => {
    const Tree = component<{ depth: number }, number>({ name: "Tree" }, ({ depth }) => {
      provide(depth);
      if (depth === 0) {
        expect(() => use(Tree)).toThrow("no ancestor");
        Tree({ depth: 1 });
      } else {
        expect(use(Tree)).toBe(0);
      }
      return document.createTextNode(String(depth));
    });
    Tree({ depth: 0 });
    expect(contextStack).toHaveLength(0);
    expect(getCurrentContext()).toBeNull();
  });

  it("restores direct component ownership when its template runs after setup", () => {
    const Child = component({ name: "DeferredChild" }, (): Text => {
      return document.createTextNode(use(Shell));
    });
    const Shell = component<Record<string, never>, string>({ name: "DeferredShell" }, () => {
      provide("deferred");
      return () => Child() as Node;
    });
    const render = Shell();
    expect(typeof render === "function" && render().textContent).toBe("deferred");
    expect(getCurrentContext()).toBeNull();
  });

  it("refreshes provider state and unwinds failed hot updates", () => {
    if (process.env.NODE_ENV === "production") return;
    const key = Symbol("version");
    const setup = (version: string) => () => {
      provide(version);
      provide(key, version);
      return document.createTextNode(version);
    };
    const Owner = component({ name: "RefreshOwner" }, setup("initial"));
    const renderer = createContext(Owner, null, "RefreshOwner");
    const consumer = createContext(() => null, renderer, "Consumer");
    setCurrentContext(renderer);
    Owner();
    setCurrentContext(consumer);

    applyHMRUpdate("RefreshOwner", setup("updated"), null);
    expect(use(Owner)).toBe("updated");
    expect(inject(key)).toBe("updated");
    expect(() => applyHMRUpdate("RefreshOwner", () => {
      provide("failed");
      throw new Error("setup failed");
    }, null)).toThrow("setup failed");
    expect(getCurrentContext()).toBe(consumer);
    expect(contextStack).toHaveLength(0);
    expect(use(Owner)).toBe("updated");
    expect(inject(key)).toBe("updated");
    applyHMRUpdate("RefreshOwner", setup("recovered"), null);
    expect(use(Owner)).toBe("recovered");
  });

  it("fails closed when a required provider is absent", () => {
    const Workspace = (() => null) as unknown as ProvidingComponent<WorkspaceScope>;
    setCurrentContext(createContext(() => null, null, "Orphan"));

    expect(() => use(Workspace)).toThrow(
      "Terajs use(): no ancestor <Workspace> provides a scope"
    );
  });

  it("records provider and consumer ownership for development diagnostics", () => {
    if (process.env.NODE_ENV === "production") return;

    const Workspace = (() => null) as unknown as ProvidingComponent<WorkspaceScope>;
    const parent = createContext(Workspace, null, "Workspace");
    const child = createContext(() => null, parent, "DeepChild");
    const contextEvents: Array<{ type: string; payload: any }> = [];
    const stop = Debug.on((event) => {
      if (event.type === "component:context:provide" || event.type === "component:context:use") {
        contextEvents.push(event);
      }
    });

    try {
      setCurrentContext(parent);
      provide(createScope("diagnostic"));
      setCurrentContext(child);
      use(Workspace);
    } finally {
      stop();
    }

    expect(contextEvents.map((event) => event.type)).toEqual([
      "component:context:provide",
      "component:context:use"
    ]);
    expect(contextEvents[1]?.payload).toMatchObject({
      consumer: "DeepChild",
      owner: "Workspace",
      found: true
    });
  });

  it("carries an explicit provided type through component and use contracts", () => {
    const Workspace = component<Record<string, never>, WorkspaceScope>(
      { name: "TypedWorkspace" },
      () => document.createElement("div")
    );
    const consumeWorkspace = () => use(Workspace);

    expectTypeOf<ProvidedBy<typeof Workspace>>().toEqualTypeOf<WorkspaceScope>();
    expectTypeOf<ReturnType<typeof consumeWorkspace>>().toEqualTypeOf<WorkspaceScope>();
  });

  it("creates isolated contexts for components composed without a renderer", () => {
    let observed: WorkspaceScope | undefined;
    let Workspace!: ProvidingComponent<WorkspaceScope, Record<string, never>, Node | (() => Node)>;
    const Child = component({ name: "DirectChild" }, () => {
      observed = use(Workspace);
      return document.createElement("span");
    });

    Workspace = component<Record<string, never>, WorkspaceScope>(
      { name: "DirectWorkspace" },
      () => {
        const scope = provide(createScope("direct"));
        Child();
        return () => document.createTextNode(scope.activeStep);
      }
    );

    Workspace({});

    expect(observed?.activeStep).toBe("direct");
  });
});

function createContext(
  componentIdentity: Function,
  parent: ComponentContext | null,
  name: string
): ComponentContext {
  const context = createComponentContext();
  context.component = componentIdentity;
  context.parent = parent;
  context.name = name;
  return context;
}

function createScope(activeStep: string): WorkspaceScope {
  return {
    activeStep,
    navigate() {}
  };
}
