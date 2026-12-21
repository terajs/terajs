import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build, type Plugin } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import terajsPlugin from "./index";

describe("production bootstrap assets", () => {
  const repositoryRoot = process.cwd();
  let projectRoot: string | null = null;

  afterEach(async () => {
    process.chdir(repositoryRoot);

    if (projectRoot) {
      await rm(projectRoot, { recursive: true, force: true });
      projectRoot = null;
    }
  });

  async function createProject(scripts = "") {
    const root = await mkdtemp(path.join(tmpdir(), "terajs-bootstrap-build-"));
    projectRoot = root;
    await mkdir(path.join(root, "src/pages"), { recursive: true });
    await writeFile(
      path.join(root, "index.html"),
      `<!doctype html><html><body><div id="app"></div>${scripts}</body></html>`
    );
    await writeFile(
      path.join(root, "src/pages/index.tera"),
      "<template><main>Cache-safe bootstrap</main></template>"
    );
    process.chdir(root);
    return root;
  }

  async function buildVersion(version: string, base = "/") {
    if (!projectRoot) {
      throw new Error("Test project was not initialized.");
    }

    const outDir = path.join(projectRoot, `dist-${version}`);
    const versionPlugin: Plugin = {
      name: `bootstrap-version-${version}`,
      transform(code, id) {
        if (id === "\0virtual:terajs-bootstrap") {
          return `${code}\nglobalThis.__TERAJS_BOOTSTRAP_BUILD__ = ${JSON.stringify(version)};`;
        }

        return null;
      }
    };

    const result = await build({
      root: projectRoot,
      base,
      configFile: false,
      logLevel: "silent",
      resolve: {
        alias: {
          "@terajs/app": path.join(repositoryRoot, "packages/terajs/dist/index.js")
        }
      },
      plugins: [terajsPlugin(), versionPlugin],
      build: {
        outDir,
        emptyOutDir: true
      }
    });

    const html = await readFile(path.join(outDir, "index.html"), "utf8");
    expect(html).not.toContain("virtual:");
    if (Array.isArray(result) || !("output" in result)) throw new Error("Expected a single Vite build.");
    const chunks = result.output.filter(output => output.type === "chunk");
    const bootstrap = chunks.find(chunk => chunk.name === "terajs-bootstrap");
    if (!bootstrap) throw new Error("Missing production bootstrap chunk.");
    const bootstrapFile = bootstrap.fileName;
    expect(bootstrapFile).toMatch(/^assets\/terajs-bootstrap-[^/]+\.js$/);
    // A generated chunk alone is insufficient: the HTML must actually load it.
    const doc = new DOMParser().parseFromString(html, "text/html");
    const scripts = Array.from(doc.querySelectorAll('script[type="module"][src]'), tag =>
      chunks.find(chunk => tag.getAttribute("src") === base + chunk.fileName)
    );
    const bootstrapReferences = scripts.filter(chunk =>
      chunk?.fileName === bootstrapFile || chunk?.imports.includes(bootstrapFile)
    ).length;

    const assetsDir = path.join(outDir, "assets");
    const javascript = new Map<string, string>();
    for (const fileName of await readdir(assetsDir)) {
      if (fileName.endsWith(".js")) {
        javascript.set(
          `assets/${fileName}`,
          await readFile(path.join(assetsDir, fileName), "utf8")
        );
      }
    }

    return { bootstrapFile, bootstrapReferences, javascript, scripts };
  }

  it.each([false, true])("respects helper scripts with a custom entry: %s", async customEntry => {
    const root = await createProject(
      '<script type="module" src="/src/helper.ts" data-terajs-ignore-bootstrap="true"></script>' +
      (customEntry ? '<script type="module" src="/src/main.ts"></script>' : "")
    );
    await writeFile(path.join(root, "src/helper.ts"), 'import "./styles.css";');
    await writeFile(path.join(root, "src/styles.css"), "main { display: block; }");
    if (customEntry) {
      await writeFile(path.join(root, "src/main.ts"), "document.title = 'Custom entry';");
    }

    const output = await buildVersion("helper", "/nested/");
    expect(output.scripts.some(chunk => chunk?.isEntry && chunk.fileName !== output.bootstrapFile)).toBe(true);
    expect(output.bootstrapReferences).toBe(customEntry ? 0 : 1);
  });

  it("content-hashes bootstrap entries and keeps each rebuild import graph self-contained", async () => {
    await createProject();
    const first = await buildVersion("first");
    const second = await buildVersion("second");

    expect(first.bootstrapFile).not.toBe(second.bootstrapFile);
    expect(first.javascript.get(first.bootstrapFile)).toContain(
      "__TERAJS_BOOTSTRAP_BUILD__"
    );
    expect(first.javascript.get(first.bootstrapFile)).toContain("first");
    expect(second.javascript.get(second.bootstrapFile)).toContain(
      "__TERAJS_BOOTSTRAP_BUILD__"
    );
    expect(second.javascript.get(second.bootstrapFile)).toContain("second");

    for (const buildOutput of [first, second]) {
      expect(buildOutput.bootstrapReferences).toBe(1);
      expect(Array.from(buildOutput.javascript.keys())).not.toContain(
        "assets/terajs-bootstrap.js"
      );

      for (const [importer, source] of buildOutput.javascript) {
        const relativeImports = source.matchAll(
          /(?:from\s*|import\s*(?:\(\s*)?)[="'`](\.\/[^"'`]+\.js)["'`]/g
        );
        for (const match of relativeImports) {
          const importedFile = path.posix.normalize(
            path.posix.join(path.posix.dirname(importer), match[1])
          );
          expect(
            buildOutput.javascript.has(importedFile),
            `${importer} imports missing build artifact ${importedFile}`
          ).toBe(true);
        }
      }
    }
  });
});
