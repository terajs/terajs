import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// Use the planner bundled with the release CLI without writing version files.
const fromCli = createRequire(createRequire(import.meta.url).resolve("@changesets/cli"));
const { getPackages } = fromCli("@manypkg/get-packages");
const { read } = fromCli("@changesets/config");
const { default: assembleReleasePlan } = fromCli("@changesets/assemble-release-plan");

async function planSignalRRelease(type: "minor" | "major") {
  const root = process.cwd();
  const packages = await getPackages(root);
  const config = await read(root, packages);
  const changes = [{
    id: "signalr-only",
    summary: "Test peer version handling",
    releases: [{ name: "@terajs/hub-signalr", type }]
  }];
  return assembleReleasePlan(changes, packages, config).releases;
}

describe("SignalR optional peer releases", () => {
  it("leaves the plugin group alone for a compatible minor update", async () => {
    expect(await planSignalRRelease("minor")).toEqual([
      expect.objectContaining({ name: "@terajs/hub-signalr", type: "minor" })
    ]);
  });

  it("still bumps the plugin when its declared peer range is exceeded", async () => {
    expect(await planSignalRRelease("major")).toContainEqual(
      expect.objectContaining({ name: "@terajs/vite-plugin", type: "major" })
    );
  });
});
