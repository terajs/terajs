import { describe, it, expect, vi } from "vitest";

import { compileSfcToComponent } from "./compileSfcToComponent";
import { compileStyle } from "@terajs/compiler";
import { compileScript, compileTemplateFromSFC } from "@terajs/sfc";

vi.mock("@terajs/compiler", async () => {
  const actual = await vi.importActual<typeof import("@terajs/compiler")>("@terajs/compiler");
  return {
    ...actual,
    compileStyle: vi.fn((sfc: { style?: unknown }, scopeId?: string) => (
      sfc.style
        ? {
            css: `.card${scopeId ? `[data-${scopeId}]` : ""} { color: red; }`,
            scoped: true,
            scopeId
          }
        : null
    ))
  };
});

vi.mock("@terajs/sfc", async () => {
  const actual = await vi.importActual<typeof import("@terajs/sfc")>("@terajs/sfc");
  return {
    ...actual,
    compileScript: vi.fn(() => ({
      setupCode: "function setup(){}",
      moduleCode: "",
      exposed: ["LocalCard"],
      importedBindings: ["HeroSection"],
      hasAsyncResource: false
    })),
    compileTemplateFromSFC: vi.fn(() => ({
      filePath: "/components/Test.tera",
      template: [],
      meta: {},
      ai: {},
      route: null
    }))
  };
});

describe("compileSfcToComponent", () => {
  it("preserves reactive component prop descriptors", () => {
    const out = compileSfcToComponent({
      filePath: "/src/components/ReactiveProps.tera",
      template: "<div />",
      script: "",
      style: null,
      meta: null,
      route: null
    } as any);

    expect(out).toContain("Object.getOwnPropertyDescriptors(input)");
  });

  it("generates a runnable component module with setup and renderer codegen", () => {
    const sfc = {
      filePath: "/components/Test.tera",
      template: "<div>Hello</div>",
      script: "export function setup() {}",
      style: null,
      meta: {},
      ai: {},
      routeOverride: null
    };

    const out = compileSfcToComponent(sfc as any);

    expect(compileScript).toHaveBeenCalledWith("export function setup() {}");
    expect(out).toContain('import { component, applyHMRUpdate, unregisterHMRComponent, renderIRModuleToFragment, Link, RouterView } from "@terajs/app";');
    expect(out).toContain("const slots = normalizeSlots(props);");
    expect(out).toContain("__ssfc({ props: componentProps, slots, emit })");
    expect(out).toContain("__components: createComponentRegistry(ctx)");
    expect(out).toContain("Link,");
    expect(out).toContain("RouterView,");
    expect(out).toContain('"router-view": RouterView');
    expect(out).toContain('"HeroSection": typeof HeroSection !== "undefined" ? HeroSection : undefined');
    expect(out).toContain('...pickBindings(["LocalCard"], ctx)');
    expect(out).toContain("import.meta.hot.accept");
    expect(out).toContain("import.meta.hot.data.component");
    expect(out).toContain("setup: __teraSetup, view: __teraView");
    expect(out).toContain("applyHMRUpdate(__teraOptions.hmrId, setup, mod.ir, refresh)");
    expect(out).toContain("unregisterHMRComponent(__teraOptions.hmrId)");
  });

  it("annotates top-level runtime bindings before compiling the SFC script", () => {
    const sfc = {
      filePath: "/components/Test.tera",
      template: "<div>Hello</div>",
      script: [
        'const doubledRef = computed(() => countRef() * stepRef())',
        'const stopGateWatch = watch(() => gate.value, () => {})',
        'const stopSurfaceWatch = watchEffect(() => { void panel.value })'
      ].join("\n"),
      style: null,
      meta: {},
      ai: {},
      routeOverride: null
    };

    compileSfcToComponent(sfc as any);

    expect(compileScript).toHaveBeenCalledWith(expect.stringContaining('{ key: "doubledRef" }'));
    expect(compileScript).toHaveBeenCalledWith(expect.stringContaining('{ debugName: "gate" }'));
    expect(compileScript).toHaveBeenCalledWith(expect.stringContaining('{ debugName: "stopSurfaceWatch" }'));
  });

  it("registers usage-based auto imports with generated local bindings", () => {
    const sfc = {
      filePath: "/components/Test.tera",
      template: "<SmallWidget />",
      script: "",
      style: null,
      meta: {},
      ai: {},
      routeOverride: null
    };

    const out = compileSfcToComponent(sfc as any, {
      autoImports: {
        SmallWidget: "__terajsAutoImport0"
      }
    });

    expect(out).toContain('"SmallWidget": __terajsAutoImport0');
    expect(out).not.toContain("TerajsAutoImports");
  });

  it("normalizes lowercase router-view aliases to the built-in RouterView component tag", () => {
    vi.mocked(compileTemplateFromSFC).mockReturnValueOnce({
      filePath: "/components/Pane.tera",
      template: [
        {
          type: "element",
          tag: "router-view",
          props: [],
          children: [],
          flags: { hasDirectives: false }
        }
      ],
      meta: {},
      ai: {},
      route: null
    } as any);

    const out = compileSfcToComponent({
      filePath: "/components/Pane.tera",
      template: "<router-view />",
      script: "",
      style: null,
      meta: {},
      ai: {},
      routeOverride: null
    } as any);

    expect(out).toContain('"tag": "RouterView"');
    expect(out).not.toContain('"tag": "router-view"');
  });

  it("preserves route loaders as named module exports", () => {
    vi.mocked(compileScript).mockReturnValueOnce({
      setupCode: 'function __ssfc(ctx) { const title = "Migration"; return { title }; }',
      moduleCode: "export async function load({ params }) { return { id: params.id }; }",
      exposed: ["title"],
      importedBindings: [],
      hasAsyncResource: false
    });

    const out = compileSfcToComponent({
      filePath: "/routes/migrations.tera",
      template: "<main>Migration</main>",
      script: `
        export async function load({ params }) {
          return { id: params.id };
        }
        const title = "Migration";
      `,
      style: null,
      meta: {},
      ai: {},
      routeOverride: null
    } as any);

    const setupStart = out.indexOf("function __ssfc");
    expect(out.indexOf("export async function load")).toBeGreaterThan(setupStart);
    expect(out.indexOf("export async function load")).toBeLessThan(out.indexOf("const Comp"));
    expect(out).toMatch(/return \{ title \};\s*}\s*export async function load/);
    expect(out).toContain("export default Comp");
  });

  it("compiles and registers SFC style blocks with HMR cleanup", () => {
    vi.mocked(compileTemplateFromSFC).mockReturnValueOnce({
      filePath: "/components/Styled.tera",
      template: [],
      meta: {},
      ai: {},
      route: null,
      scopeId: "tera-card"
    } as any);

    const sfc = {
      filePath: "/components/Styled.tera",
      template: "<article class=\"card\">Styled</article>",
      script: "",
      style: {
        content: ".card { color: red; }",
        scoped: true
      },
      meta: {},
      ai: {},
      routeOverride: null
    };

    const out = compileSfcToComponent(sfc as any);

    expect(compileStyle).toHaveBeenCalledWith(sfc, "tera-card");
    expect(out).toContain(
      'import { component, applyHMRUpdate, unregisterHMRComponent, renderIRModuleToFragment, Link, RouterView, registerStyle, unregisterStyle } from "@terajs/app";'
    );
    expect(out).toContain('const __terajsStyleId = "tera-style:/components/Styled.tera";');
    expect(out).toContain(".card[data-tera-card] { color: red; }");
    expect(out).toContain("export function __terajsRegisterStyle()");
    expect(out).toContain("unregisterStyle(__terajsStyleId);");
    expect(out).toContain("registerStyle(__terajsStyleId, __terajsCss);");
    expect(out).toContain("import.meta.hot.dispose");
    expect(out).not.toContain("mod.__terajsRegisterStyle");
  });
});
