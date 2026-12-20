import { Debug, type RouteOverride } from "@terajs/shared";
import { parseSFC, type ParsedSFC } from "@terajs/sfc";
import type { RouteDefinition, RouteLayoutDefinition } from "@terajs/router";
import { buildRouteFromSFC } from "./builder.js";

export interface RouteConfigInput extends RouteOverride {
  filePath: string;
  children?: RouteConfigInput[];
}

export interface RouteManifestOptions {
  routeConfigs?: RouteConfigInput[];
}

export interface RouteSourceInput {
  filePath: string;
  source?: string;
  parsedSFC?: ParsedSFC;
  component?: () => Promise<unknown>;
  asset?: string;
}

function normalizeFilePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function createComponentLoader(filePath: string): () => Promise<unknown> {
  return () => import(/* @vite-ignore */ filePath);
}

function getLayoutDirectory(filePath: string): string {
  const relative = normalizeFilePath(filePath).replace(/^(?:.*\/)?(?:pages|routes)\//, "");
  const lastSlash = relative.lastIndexOf("/");
  if (lastSlash < 0) return "";

  // Only layout keys ignore a leading slash. Keep network roots and import paths intact.
  const start = relative.startsWith("/") && !relative.startsWith("//") ? 1 : 0;
  return relative.slice(start, lastSlash);
}

function isLayoutFile(filePath: string): boolean {
  return /(^|\/)layout\.tera$/i.test(normalizeFilePath(filePath));
}

function resolveLayouts(
  pageFilePath: string,
  layoutsByDirectory: Map<string, RouteLayoutDefinition>
): RouteLayoutDefinition[] {
  const directory = getLayoutDirectory(pageFilePath);
  const root = layoutsByDirectory.get("");
  const layouts = root ? [root] : [];

  // Visit nonempty directory prefixes in order, without rebuilding a segment array.
  for (let end = 1; end <= directory.length; end += 1) {
    if (end !== directory.length && directory[end] !== "/") continue;
    const layout = layoutsByDirectory.get(directory.slice(0, end));
    if (layout) {
      layouts.push(layout);
    }
  }

  return layouts;
}

function parseRouteSource(input: RouteSourceInput): ParsedSFC {
  if (input.parsedSFC) {
    return input.parsedSFC;
  }

  if (typeof input.source !== "string") {
    throw new Error(`Route source is missing SFC content for ${input.filePath}`);
  }

  return parseSFC(input.source, input.filePath);
}

function mergeRouteOverride(
  parsedSFC: ParsedSFC,
  routeConfig?: RouteConfigInput
): ParsedSFC {
  if (!routeConfig) {
    return parsedSFC;
  }

  // Parsed pages may include undefined keys. Only explicit settings override
  // configuration; leave inference and defaults to buildRouteFromSFC.
  const page = parsedSFC.routeOverride;
  return {
    ...parsedSFC,
    routeOverride: {
      path: page?.path ?? routeConfig.path,
      layout: page?.layout ?? routeConfig.layout,
      mountTarget: page?.mountTarget ?? routeConfig.mountTarget,
      middleware: page?.middleware ?? routeConfig.middleware,
      prerender: page?.prerender ?? routeConfig.prerender,
      hydrate: page?.hydrate ?? routeConfig.hydrate,
      edge: page?.edge ?? routeConfig.edge
    }
  };
}

function collectRouteConfigs(
  routeConfigs: RouteConfigInput[],
  visitor: (routeConfig: RouteConfigInput, parent: RouteConfigInput | null) => void,
  parent: RouteConfigInput | null = null
): void {
  for (const routeConfig of routeConfigs) {
    visitor(routeConfig, parent);
    collectRouteConfigs(routeConfig.children ?? [], visitor, routeConfig);
  }
}

export function buildRouteManifest(
  inputs: RouteSourceInput[],
  options: RouteManifestOptions = {}
): RouteDefinition[] {
  const normalizedInputs = [...inputs].sort((left, right) =>
    normalizeFilePath(left.filePath).localeCompare(normalizeFilePath(right.filePath))
  );
  const routeConfigs = options.routeConfigs ?? [];
  const routeConfigMap = new Map<string, RouteConfigInput>();
  const nestedRouteConfigFiles = new Set<string>();

  collectRouteConfigs(routeConfigs, (routeConfig, parent) => {
    const key = normalizeFilePath(routeConfig.filePath);
    routeConfigMap.set(key, routeConfig);
    if (parent) {
      nestedRouteConfigFiles.add(key);
    }
  });
  const inputsByFilePath = new Map(
    normalizedInputs.map((input) => [normalizeFilePath(input.filePath), input])
  );

  const layoutsByDirectory = new Map<string, RouteLayoutDefinition>();

  for (const input of normalizedInputs) {
    if (!isLayoutFile(input.filePath)) {
      continue;
    }

    const directory = getLayoutDirectory(input.filePath);
    layoutsByDirectory.set(directory, {
      id: directory || "root",
      filePath: input.filePath,
      component: input.component ?? createComponentLoader(input.filePath)
    });
  }

  const buildConfiguredRoute = (routeConfig: RouteConfigInput): RouteDefinition => {
    const normalizedFilePath = normalizeFilePath(routeConfig.filePath);
    const input = inputsByFilePath.get(normalizedFilePath);
    if (!input) {
      throw new Error(`Configured route file is missing from route inputs: ${routeConfig.filePath}`);
    }

    const parsedSFC = mergeRouteOverride(
      parseRouteSource(input),
      routeConfig
    );
    const route = buildRouteFromSFC(parsedSFC);

    return {
      ...route,
      component: input.component ?? route.component,
      asset: input.asset,
      layouts: resolveLayouts(input.filePath, layoutsByDirectory),
      children: routeConfig.children?.map(buildConfiguredRoute)
    };
  };

  const manifest = normalizedInputs
    .filter((input) => !isLayoutFile(input.filePath))
    .filter((input) => !nestedRouteConfigFiles.has(normalizeFilePath(input.filePath)))
    .map((input) => {
      const configuredRoute = routeConfigMap.get(normalizeFilePath(input.filePath));
      if (configuredRoute) {
        return buildConfiguredRoute(configuredRoute);
      }

      const route = buildRouteFromSFC(parseRouteSource(input));

      return {
        ...route,
        component: input.component ?? route.component,
        asset: input.asset,
        layouts: resolveLayouts(input.filePath, layoutsByDirectory)
      };
    });

  const pathOwners = new Map<string, string>();
  for (const route of manifest) {
    const existing = pathOwners.get(route.path);
    if (existing) {
      Debug.emit("route:warn", {
        message: `Duplicate route path detected for ${route.path}`,
        path: route.path,
        firstFile: existing,
        duplicateFile: route.filePath
      });
      continue;
    }

    pathOwners.set(route.path, route.filePath);
  }

  return manifest;
}
