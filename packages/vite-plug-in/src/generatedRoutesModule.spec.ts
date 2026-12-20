import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouter, prefetchRoute, type RouteDefinition } from "@terajs/router";
import { parseSFC } from "@terajs/sfc";
import { generateRoutesModuleSource } from "./generatedRoutesModule";

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

async function readRoutes(code: string): Promise<RouteDefinition[]> {
  const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return (await import(/* @vite-ignore */ url)).routes;
}

describe("generateRoutesModuleSource", () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("keeps configured guards and settings when a page changes only prerender", async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "terajs-generated-routes-"));
    const filePath = path.join(tempDir, "invoices.tera");
    await writeFile(filePath, `<template><Invoices /></template>
<route>
  prerender: false
</route>
<meta>
  title: Invoices
</meta>`);
    const code = generateRoutesModuleSource({
      routeFiles: [filePath],
      configuredRoutes: [{
        filePath, path: "/billing", layout: "office", mountTarget: "main", middleware: "auth",
        edge: true, hydrate: "visible", prerender: true
      }],
      toProjectImportPath: () => "/src/pages/invoices.tera",
      getManifestAssetPath: () => "/assets/invoices.js"
    });

    const routes = await readRoutes(code);
    expect(routes[0]).toMatchObject({
      id: "invoices", path: "/billing", layout: "office", mountTarget: "main", middleware: ["auth"],
      edge: true, hydrate: "visible", prerender: false, asset: "/assets/invoices.js", meta: { title: "Invoices" }
    });
    const events: string[] = [];
    const router = createRouter(routes, { middleware: { auth: () => { events.push("auth"); return false; } } });
    expect(await prefetchRoute(router, "/billing")).toBeNull();
    expect(events).toEqual([]);
    expect((await router.navigate("/billing")).type).toBe("blocked");
    expect(events).toEqual(["auth"]);
  });

  it.each([
    { setting: "prerender: false", guard: "child-config" },
    { setting: "middleware: child-sfc", guard: "child-sfc" }
  ])("keeps the nested route path and resolves $guard for $setting", async ({ setting, guard }) => {
    tempDir = await mkdtemp(path.join(tmpdir(), "terajs-generated-routes-"));
    const listFile = path.join(tempDir, "src/pages/migrations/index.tera");
    const parentFile = path.join(tempDir, "src/pages/migrations/[id]/index.tera");
    const childFile = path.join(tempDir, "src/pages/migrations/[id]/connect.tera");

    await mkdir(path.dirname(listFile), { recursive: true });
    await mkdir(path.dirname(parentFile), { recursive: true });
    await writeFile(listFile, "<template><MigrationQueue /></template>");
    await writeFile(parentFile, `
<template><MigrationShell><RouterView /></MigrationShell></template>
<script>export default () => null</script>
<route>
  middleware: auth
</route>
`);
    await writeFile(childFile, `
<template><MigrationConnect /></template>
<route>
  ${setting}
</route>
`);

    expect(parseSFC(await readFile(parentFile, "utf8"), parentFile).routeOverride?.middleware).toBe("auth");

    const code = generateRoutesModuleSource({
      routeFiles: [listFile, parentFile, childFile],
      configuredRoutes: [
        {
          filePath: parentFile,
          path: "/migrations/:id",
          middleware: ["configured-parent"],
          children: [
            {
              filePath: childFile,
              path: "connect",
              middleware: ["child-config"]
            }
          ]
        }
      ],
      toProjectImportPath: (filePath) => `/${normalizePath(path.relative(tempDir!, filePath))}`,
      getManifestAssetPath: () => undefined
    });

    expect(code).toContain('path: "/migrations"');
    expect(code).toMatch(/path: "\/migrations\/:id",[\s\S]*?middleware: \["auth"\],[\s\S]*?children: \[/);
    const routes = await readRoutes(code);
    const parent = routes.find(route => route.path === "/migrations/:id");
    expect(parent?.children).toMatchObject([{ path: "connect", middleware: [guard] }]);
    expect(code).not.toContain("configured-parent");
    expect(code).not.toContain('path: "/migrations/:id/connect"');
  });
});
