import path from "node:path";
import { build, normalizePath } from "vite";
import { describe, expect, it } from "vitest";

const adapters = [
  { name: "hub-signalr", client: "@microsoft/signalr" },
  { name: "hub-socketio", client: "socket.io-client" }
];

describe("hub client resolution", () => {
  it.each(adapters)("bundles only the $name client as a lazy import", async ({ name, client }) => {
    // A browser cannot resolve a bare package name hidden in a runtime string.
    const result = await build({
      configFile: false,
      logLevel: "silent",
      build: {
        write: false,
        lib: { entry: path.resolve("packages", name, "src/index.ts"), formats: ["es"] },
        rollupOptions: { external: ["@terajs/runtime", "@terajs/shared"] }
      }
    });
    const outputs = Array.isArray(result) ? result : [result];
    const chunks = outputs.flatMap(output => {
      if (!("output" in output)) throw new Error("Expected a browser build.");
      return output.output.filter(item => item.type === "chunk");
    });
    const entry = chunks.find(chunk => chunk.isEntry);
    if (!entry) throw new Error(`Missing entry for ${name}.`);

    const lazyModules = chunks
      .filter(chunk => entry.dynamicImports.includes(chunk.fileName))
      .flatMap(chunk => chunk.moduleIds.map(normalizePath));
    expect(lazyModules).toContainEqual(expect.stringContaining(`/node_modules/${client}/`));

    const allModules = chunks.flatMap(chunk => chunk.moduleIds.map(normalizePath));
    for (const other of adapters.filter(adapter => adapter.name !== name)) {
      expect(allModules).not.toContainEqual(expect.stringContaining(`/node_modules/${other.client}/`));
    }
  });
});
