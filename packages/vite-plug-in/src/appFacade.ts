import fs from "node:fs";
import path from "node:path";

export const APP_FACADE_PACKAGE = "@terajs/app";
export const APP_DEVTOOLS_SUBPATH = `${APP_FACADE_PACKAGE}/devtools`;

export function findWorkspaceFacadeEntries(root: string): ReadonlyMap<string, string> | undefined {
  const source = [
    path.resolve(root, "packages/terajs/src"),
    path.resolve(root, "../terajs/src")
  ].find(dir => fs.existsSync(path.join(dir, "index.ts")));
  if (!source) return;

  const entries = new Map([[APP_FACADE_PACKAGE, path.join(source, "index.ts")]]);
  const devtools = path.join(source, "devtools.ts");
  if (fs.existsSync(devtools)) entries.set(APP_DEVTOOLS_SUBPATH, devtools);
  return entries;
}
