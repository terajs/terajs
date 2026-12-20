import { describe, expect, it } from "vitest";
import { matchRoute } from "@terajs/router";
import { parseSFC } from "@terajs/sfc";
import { buildRouteManifest } from "./manifest";

const pageSource = `
<template><div /></template>
<script>export default () => null</script>
`;

describe("buildRouteManifest", () => {
  it("supports routes directories and ignores layout files as pages", () => {
    const manifest = buildRouteManifest([
      {
        filePath: "/src/routes/layout.tera",
        source: pageSource
      },
      {
        filePath: "/src/routes/dashboard/layout.tera",
        source: pageSource
      },
      {
        filePath: "/src/routes/dashboard/index.tera",
        source: pageSource
      },
      {
        filePath: "/src/routes/blog/[slug].tera",
        source: `
<template><article /></template>
<script>export default () => null</script>
<route>
  middleware: auth
</route>
`
      }
    ]);

    expect(manifest).toHaveLength(2);
    expect(manifest.map((entry) => entry.path)).toEqual(["/blog/:slug", "/dashboard"]);
    expect(manifest[1].layouts.map((layout) => layout.id)).toEqual(["root", "dashboard"]);
    expect(manifest[0].middleware).toEqual(["auth"]);
  });

  it.each([
    "src/features/tools/Editor.tera",
    "/src/features/tools/Editor.tera",
    "src\\features\\tools\\Editor.tera",
    "\\src\\features\\tools\\Editor.tera"
  ])("resolves the root and each enclosing layout once for %s", (filePath) => {
    const parent = "/src/pages/tools/index.tera";
    const layouts = [
      "/src/pages/layout.tera",
      "src/features/layout.tera",
      "/src/features/tools/layout.tera"
    ];
    const [route] = buildRouteManifest(
      [...layouts, parent, filePath].map(path => ({ filePath: path, source: pageSource })),
      {
        routeConfigs: [{
          filePath: parent, path: "/tools",
          children: [{ filePath, path: "edit" }]
        }]
      }
    );

    const child = route.children?.[0];
    expect(child).toMatchObject({ filePath, path: "edit" });
    expect(child?.layouts.map(layout => layout.filePath)).toEqual(layouts);
    expect(route.layouts.map(layout => layout.id)).toEqual(["root"]);
  });

  it.each(["pages", "routes"])("supports a top-level %s directory with either prefix", (dir) => {
    const [route] = buildRouteManifest([
      { filePath: `${dir}/layout.tera`, source: pageSource },
      { filePath: `${dir}/team/layout.tera`, source: pageSource },
      { filePath: `/${dir}/team/index.tera`, source: pageSource }
    ]);
    expect(route.layouts.map(layout => layout.id)).toEqual(["root", "team"]);
  });

  it("keeps a network layout distinct from the same project-relative directory", () => {
    const network = "\\\\host\\share\\layout.tera";
    const local = "host/share/layout.tera";
    const [route] = buildRouteManifest([
      { filePath: "/src/pages/layout.tera", source: pageSource },
      { filePath: network, source: pageSource },
      { filePath: local, source: pageSource },
      { filePath: "//host/share/detail.tera", source: pageSource }
    ]);
    expect(route.layouts.map(layout => layout.filePath)).toEqual(["/src/pages/layout.tera", network]);
  });

  it("preserves explicit route path overrides while attaching file layouts", () => {
    const manifest = buildRouteManifest([
      {
        filePath: "/src/pages/admin/layout.tera",
        source: pageSource
      },
      {
        filePath: "/src/pages/admin/users.tera",
        source: `
<template><section /></template>
<script>export default () => null</script>
<route>
  path: /team
  layout: control
</route>
`
      }
    ]);

    expect(manifest[0].path).toBe("/team");
    expect(manifest[0].layout).toBe("control");
    expect(manifest[0].layouts.map((layout) => layout.id)).toEqual(["admin"]);
  });

  it("applies config-defined routes when the component does not define a route block", () => {
    const manifest = buildRouteManifest(
      [
        {
          filePath: "/src/pages/docs/getting-started.tera",
          source: pageSource
        }
      ],
      {
        routeConfigs: [
          {
            filePath: "/src/pages/docs/getting-started.tera",
            path: "/learn/start",
            mountTarget: "docs-root",
            middleware: ["docs"],
            prerender: false
          }
        ]
      }
    );

    expect(manifest[0].path).toBe("/learn/start");
    expect(manifest[0].mountTarget).toBe("docs-root");
    expect(manifest[0].middleware).toEqual(["docs"]);
    expect(manifest[0].prerender).toBe(false);
  });

  it("lets the component route block override config route values", () => {
    const manifest = buildRouteManifest(
      [
        {
          filePath: "/src/pages/account/profile.tera",
          source: `
<template><section /></template>
<script>export default () => null</script>
<route>
  path: /me
  mountTarget: profile-root
  middleware: secure
</route>
`
        }
      ],
      {
        routeConfigs: [
          {
            filePath: "/src/pages/account/profile.tera",
            path: "/account/profile",
            layout: "settings",
            mountTarget: "account-root",
            middleware: ["auth"],
            prerender: false
          }
        ]
      }
    );

    expect(manifest[0].path).toBe("/me");
    expect(manifest[0].layout).toBe("settings");
    expect(manifest[0].mountTarget).toBe("profile-root");
    expect(manifest[0].middleware).toEqual(["secure"]);
    expect(manifest[0].prerender).toBe(false);
  });

  it("keeps configured settings when a parsed page has undefined overrides", () => {
    const filePath = "/src/pages/invoices.tera";
    const parsedSFC = parseSFC(pageSource, filePath);
    parsedSFC.routeOverride = {
      path: undefined, layout: undefined, middleware: undefined, mountTarget: undefined,
      hydrate: undefined, prerender: false, edge: false
    };
    const config = {
      filePath, path: "/billing", layout: "office", mountTarget: "main", middleware: "auth",
      hydrate: "visible" as const, prerender: true, edge: true
    };
    const [route] = buildRouteManifest([{ filePath, parsedSFC }], { routeConfigs: [config] });

    expect(route).toMatchObject({ ...config, middleware: ["auth"], prerender: false, edge: false });
    expect(parsedSFC.routeOverride.middleware).toBeUndefined();
    expect(config.middleware).toBe("auth");
  });

  it("preserves an explicit empty middleware list on a page", () => {
    const filePath = "/src/pages/public.tera";
    const parsedSFC = parseSFC(pageSource, filePath);
    parsedSFC.routeOverride = { middleware: [] };
    const [route] = buildRouteManifest([{ filePath, parsedSFC }], {
      routeConfigs: [{ filePath, middleware: ["auth"] }]
    });
    expect(route.middleware).toEqual([]);
  });

  it("preserves config-defined child routes without promoting prefix siblings to parents", () => {
    const manifest = buildRouteManifest(
      [
        {
          filePath: "/src/pages/migrations/index.tera",
          source: pageSource
        },
        {
          filePath: "/src/pages/migrations/[id]/index.tera",
          source: `
<template><div /></template>
<script>export default () => null</script>
<route>
  middleware: auth
</route>
`
        },
        {
          filePath: "/src/pages/migrations/[id]/connect.tera",
          source: pageSource
        }
      ],
      {
        routeConfigs: [
          {
            filePath: "/src/pages/migrations/[id]/index.tera",
            path: "/migrations/:id",
            middleware: ["configured"],
            children: [
              {
                filePath: "/src/pages/migrations/[id]/connect.tera",
                path: "connect",
                middleware: ["child-config"]
              }
            ]
          }
        ]
      }
    );

    expect(manifest).toHaveLength(2);
    expect(manifest.map((entry) => entry.path).sort()).toEqual([
      "/migrations",
      "/migrations/:id"
    ]);
    expect(manifest.find((entry) => entry.path === "/migrations")?.children).toBeUndefined();
    const workspace = manifest.find((entry) => entry.path === "/migrations/:id");
    expect(workspace?.middleware).toEqual(["auth"]);
    expect(workspace?.children?.map((entry) => entry.path)).toEqual(["connect"]);
    expect(workspace?.children?.[0].middleware).toEqual(["child-config"]);

    const matched = matchRoute(manifest, "/migrations/123/connect");
    expect(matched?.branch?.map((entry) => entry.route.path)).toEqual([
      "/migrations/:id",
      "/migrations/:id/connect"
    ]);
  });
});
