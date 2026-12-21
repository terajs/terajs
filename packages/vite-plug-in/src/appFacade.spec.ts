import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, normalizePath, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import terajsPlugin from "./index";

describe("development app resolution", () => {
  let root: string;
  let server: ViteDevServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it.each(["installed", "alias", "workspace"])("shares the %s facade with compiled components", async mode => {
    root = await mkdtemp(path.join(tmpdir(), "terajs-facade-"));
    const workspace = path.join(root, "packages/terajs/src");
    const installed = path.join(root, "node_modules/@terajs/app");
    const alias = path.join(root, "custom");
    const selected = mode === "alias" ? alias : mode === "workspace" ? workspace : installed;
    // A nearby workspace must not win over an installed package or the app's own alias.
    for (const dir of new Set([workspace, selected])) {
      const ext = dir === workspace ? "ts" : "js";
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "index." + ext), "export const component = Symbol();");
      await writeFile(path.join(dir, "devtools." + ext), "export const mountDevtoolsOverlay = Symbol();");
    }
    if (mode === "installed") {
      await writeFile(path.join(installed, "package.json"), JSON.stringify({
        name: "@terajs/app",
        type: "module",
        exports: { ".": "./index.js", "./devtools": "./devtools.js" }
      }));
    }
    await writeFile(path.join(root, "page.tera"), "<template><main>Test</main></template>");
    await writeFile(path.join(root, "app.js"), 'import "@terajs/app"; import "@terajs/app/devtools";');

    server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [terajsPlugin({ devtools: { enabled: true } })],
      resolve: { alias: mode === "alias" ? { "@terajs/app": alias } : {} },
      optimizeDeps: {
        noDiscovery: true,
        include: mode === "installed" ? ["@terajs/app", "@terajs/app/devtools"] : []
      },
      server: { middlewareMode: true, hmr: false, watch: null }
    });
    const { client } = server.environments;
    const importsFor = async (url: string) => {
      await client.transformRequest(url);
      const mod = await client.moduleGraph.getModuleByUrl(url);
      if (!mod) throw new Error(`Missing module: ${url}`);
      return mod.importedModules;
    };

    const startup = await importsFor("virtual:terajs-app");
    const page = await importsFor("/page.tera");
    const app = await importsFor("/app.js");
    expect(app.size).toBe(2);
    for (const dependency of app) {
      expect(startup.has(dependency), dependency.url).toBe(true);
      if (mode === "installed") {
        expect(dependency.file).not.toContain(normalizePath(workspace));
      } else {
        expect(dependency.file).toContain(normalizePath(selected) + "/");
      }
    }
    expect([...page].some(dependency => app.has(dependency))).toBe(true);
  });
});
