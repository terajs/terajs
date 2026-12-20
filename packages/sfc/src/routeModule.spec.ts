import { describe, expect, it } from "vitest";
import { compileScript } from "./compileScript";

// Load the emitted JavaScript as a real ES module, without a renderer or a router.
async function compilePage(script: string) {
  const compiled = compileScript(script);
  const code = [compiled.setupCode, compiled.moduleCode, "export { __ssfc };"].join("\n");
  const page = await import(/* @vite-ignore */ "data:text/javascript," + encodeURIComponent(code));
  return { compiled, page };
}

describe("route module compilation", () => {
  it("resolves just the loader's helper chain without running component setup", async () => {
    const { compiled, page } = await compilePage(`
      const prefix = "order:";
      const format = id => prefix + id.toUpperCase();
      export async function load({ params }) {
        return { key: makeKey(params.id) };
      }
      function makeKey(id) { return format(id); }
      const title = props.title;
    `);
    expect(await page.load({ params: { id: "abc" } })).toEqual({ key: "order:ABC" });
    expect(compiled.moduleCode).not.toContain("props.title");
    expect(compiled.exposed).toEqual(["prefix", "format", "makeKey", "title"]);
    const setup = page.__ssfc({ props: { title: "Orders" } });
    expect(setup.makeKey("x")).toBe("order:X");
    expect(setup.title).toBe("Orders");
  });

  it("keeps type imports out of JavaScript and preserves nested bindings", async () => {
    const { compiled, page } = await compilePage(`
      import type { RouteLoadContext } from "context-types";
      export async function load({ params: { id: key } }: RouteLoadContext): Promise<Result> {
        return { id: key };
      }
    `);
    expect(compiled.importedBindings).toEqual([]);
    expect(await page.load({ params: { id: "ok" } })).toEqual({ id: "ok" });
  });

  it("retains value aliases and side effects in mixed TypeScript imports", () => {
    const compiled = compileScript(`
      import { type Context, type Item as Row, format as fmt } from "./values";
      import { type Other } from "./types";
      import "./init";
      export const load = ({ params }: Context) => fmt(params.id);
    `);
    expect(compiled.importedBindings).toEqual(["fmt"]);
    expect(compiled.setupCode).toContain("format as fmt");
    expect(compiled.setupCode).toContain('import "./init"');
    expect(compiled.setupCode).not.toMatch(/\btype\b|\.\/types/);
  });

  it("handles an annotated arrow loader, including destructuring and a return type", async () => {
    const { page } = await compilePage(`
      export const load = async ({ params: { id } }: Context): Promise<Result> => ({ id })
      const title = "Next declaration"
    `);
    expect(await page.load({ params: { id: "ok" } })).toEqual({ id: "ok" });
    expect(page.__ssfc({})).toEqual({ title: "Next declaration" });
  });

  it.each([
    "export function load({ id }) { return /[}]/.test(id) ? 12 / 3 : 0; }",
    "export function load({ id }) { return /* marker */ /[}]/.test(id) ? 12 / 3 : 0; }",
    "export const load = ({ id }) => /[};]/.test(id) ? 12 / 3 : 0;",
    "export const load = ({ id }) => { return /\\}/.test(id) ? 12 / 3 : 0; }"
  ])("preserves regular expressions and division in %s", async (loader) => {
    const { page } = await compilePage(loader + '\nconst label = "Next";');
    expect(page.load({ id: "}" })).toBe(4);
    expect(page.load({ id: "a" })).toBe(0);
    expect(page.__ssfc({})).toEqual({ label: "Next" });
  });

  it("does not promote component state shadowed by parameters, locals or keys", async () => {
    const { page, compiled } = await compilePage(`
      const id = props.id;
      const name = props.name;
      const total = props.total;
      export function load({ params: { id } }) {
        const total = id.length;
        return { name: id, total };
      }
    `);
    expect(compiled.moduleCode).not.toContain("props");
    expect(page.load({ params: { id: "abc" } })).toEqual({ name: "abc", total: 3 });
  });

  it("follows template expressions and recursive helpers but not strings or comments", async () => {
    const { compiled, page } = await compilePage([
      'const prefix = "order";',
      'const title = props.title;',
      'function format(n) { return n > 1 ? format(n - 1) : `${prefix}:${n}`; }',
      'export const load = () => `title ${format(2)}`; // title',
    ].join("\n"));
    expect(page.load()).toBe("title order:1");
    expect(compiled.moduleCode).not.toContain("props.title");
  });

  it("does not treat a loader-like regex or a local load function as a route export", async () => {
    const { compiled, page } = await compilePage(`
      const pattern = /export const load = 1;/;
      function load() { return pattern.test("export const load = 1;"); }
    `);
    expect(compiled.moduleCode).toBe("");
    expect(page.__ssfc({}).load()).toBe(true);
  });

  it("keeps a helper's internal function name private", async () => {
    const { page, compiled } = await compilePage(`
      const key = function normalize(id) { return id.trim(); };
      export const load = ({ id }) => key(id);
    `);
    expect(page.load({ id: " x " })).toBe("x");
    expect(compiled.exposed).toEqual(["key"]);
    expect(page.__ssfc({}).key(" y ")).toBe("y");
  });

  it("prevents other declarations from being moved with the loader", () => {
    expect(() => compileScript("export const load = () => 1, other = createState();"))
      .toThrow(/load.*separate/i);
  });

  it.each([
    ["props.title", "props"],
    ["slots.default()", "slots"],
    ["emit('update')", "emit"],
    ["label()", "title"],
    ["counter", "counter"],
    ["localId", "localId"],
    ["cache", "cache"],
    ["count()", "count"],
  ])("rejects invalid setup capture %s before navigation", (expression, binding) => {
    expect(() => compileScript(`
      const title = props.title;
      function label() { return title; }
      let counter = 0;
      const { item: { id: localId } } = props;
      const cache = {};
      const count = signal(0);
      export function load() { return ${expression}; }
    `)).toThrow(new RegExp("load.*" + binding));
  });
});
