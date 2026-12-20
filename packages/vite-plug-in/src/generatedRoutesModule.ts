import fs from "node:fs";
import { buildRouteManifest, type RouteConfigInput } from "@terajs/router-manifest";
import type { RouteDefinition } from "@terajs/router";

interface GenerateRoutesModuleSourceOptions {
  routeFiles: string[];
  configuredRoutes: RouteConfigInput[];
  manifest?: Record<string, any>;
  toProjectImportPath(filePath: string): string;
  getManifestAssetPath(filePath: string, manifest?: Record<string, any>): string | undefined;
}

export function generateRoutesModuleSource(options: GenerateRoutesModuleSourceOptions): string {
  // Use the same project-relative identifiers for discovered files and config.
  // Absolute filesystem paths and page source must stay out of the browser module.
  function toProjectRoute(config: RouteConfigInput): RouteConfigInput {
    return {
      ...config,
      filePath: options.toProjectImportPath(config.filePath),
      children: config.children?.map(toProjectRoute)
    };
  }

  const inputs = options.routeFiles.map(filePath => ({
    filePath: options.toProjectImportPath(filePath),
    source: fs.readFileSync(filePath, "utf8"),
    asset: options.getManifestAssetPath(filePath, options.manifest)
  }));
  const routes = buildRouteManifest(inputs, {
    routeConfigs: options.configuredRoutes.map(toProjectRoute)
  });
  return serializeRoutes(routes);
}

function serializeRoutes(routes: RouteDefinition[]): string {
  function serializeRouteEntry(route: RouteDefinition, indent = "  "): string {
    const children = route.children ?? [];
    const propertyIndent = `${indent}  `;
    const nestedIndent = `${indent}    `;
    const routeLines = [
      `${indent}{`,
      `${propertyIndent}id: ${JSON.stringify(route.id)},`,
      `${propertyIndent}path: ${JSON.stringify(route.path)},`,
      `${propertyIndent}filePath: ${JSON.stringify(route.filePath)},`,
      `${propertyIndent}component: () => import(${JSON.stringify(route.filePath)}),`,
      route.asset ? `${propertyIndent}asset: ${JSON.stringify(route.asset)},` : null,
      `${propertyIndent}layout: ${route.layout === null ? "null" : JSON.stringify(route.layout)},`,
      route.mountTarget ? `${propertyIndent}mountTarget: ${JSON.stringify(route.mountTarget)},` : null,
      `${propertyIndent}middleware: ${JSON.stringify(route.middleware)},`,
      `${propertyIndent}prerender: ${JSON.stringify(route.prerender)},`,
      `${propertyIndent}hydrate: ${JSON.stringify(route.hydrate)},`,
      `${propertyIndent}edge: ${JSON.stringify(route.edge)},`,
      `${propertyIndent}meta: ${JSON.stringify(route.meta)},`,
      route.ai ? `${propertyIndent}ai: ${JSON.stringify(route.ai)},` : null,
      `${propertyIndent}layouts: [`,
      route.layouts.map((layout) => [
        `${nestedIndent}{`,
        `${nestedIndent}  id: ${JSON.stringify(layout.id)},`,
        `${nestedIndent}  filePath: ${JSON.stringify(layout.filePath)},`,
        `${nestedIndent}  component: () => import(${JSON.stringify(layout.filePath)})`,
        `${nestedIndent}}`
      ].join("\n")).join(",\n"),
      `${propertyIndent}]${children.length > 0 ? "," : ""}`,
      children.length > 0
        ? [
          `${propertyIndent}children: [`,
          children.map((child) => serializeRouteEntry(child, `${propertyIndent}  `)).join(",\n"),
          `${propertyIndent}]`
        ].join("\n")
        : null,
      `${indent}}`
    ].filter((line): line is string => line !== null);

    return routeLines.join("\n");
  }

  return [
    "const routes = [",
    routes.map((entry) => serializeRouteEntry(entry)).join(",\n"),
    "];",
    "export { routes };",
    "export default routes;"
  ].join("\n");
}
