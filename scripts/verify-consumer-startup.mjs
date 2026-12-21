import { strict as assert } from "node:assert";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

async function verifyHotReload(appRoot, page) {
  const file = join(appRoot, "src/components/StarterHero.tera");
  const original = await readFile(file, "utf8");
  const heading = page.locator("#app main h1");
  const initial = await heading.innerText();
  const shell = await page.locator("#app main").elementHandle();
  const instrumented = original.replace("<script>", `<script>
    import { signal, onCleanup } from "@terajs/app"
    const count = signal(0)
    window.liveCount = count
    onCleanup(() => { window.disposals++ })
  `);
  async function edit(label, expectedCount) {
    const next = instrumented.replace("{{ title() }}", label + " {{ count() }}");
    assert.notEqual(next, instrumented, "Missing starter heading binding");
    await writeFile(file, next);
    const expected = label + " " + expectedCount;
    await heading.filter({ hasText: expected }).waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await heading.innerText(), expected);
    assert.ok(await shell.evaluate(node => node.isConnected), "Component edit replaced its parent");
    // Model distinct saves outside the file watcher's 50 ms event throttle.
    await delay(100);
  }
  try {
    await page.evaluate(() => { window.disposals = 0; });
    await edit("Counter", 0);
    await page.evaluate(() => window.liveCount.set(42));
    await heading.filter({ hasText: "Counter 42" }).waitFor({ state: "visible", timeout: 5000 });
    await edit("First live edit", 42);
    await edit("Second live edit", 42);
    assert.equal(await page.evaluate(() => window.disposals), 0);
  } finally {
    await writeFile(file, original);
  }
  await heading.filter({ hasText: initial }).waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await heading.innerText(), initial);
  assert.equal(await page.evaluate(() => window.disposals), 1);
}

async function verifyStartup(appRoot, dev) {
  const require = createRequire(join(appRoot, "package.json"));
  const { createServer, preview } = await import(pathToFileURL(require.resolve("vite")).href);
  const listen = { host: "127.0.0.1", port: 0, open: false };
  const options = { root: appRoot, logLevel: "error" };
  const mode = dev ? "Development" : "Production";
  const server = dev
    ? await createServer({ ...options, server: listen })
    : await preview({ ...options, configFile: false, preview: listen });
  let browser;
  try {
    if (dev) await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    // The starter can render with system fonts even when the font CDN is unavailable.
    await page.route("https://fonts.googleapis.com/**", route =>
      route.fulfill({ contentType: "text/css", body: "" })
    );
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });

    const { port } = server.httpServer.address();
    await page.goto(`http://127.0.0.1:${port}/`, { timeout: 15000 });
    const heading = page.locator("#app main").getByRole("heading", { level: 1, name: /\S/ });
    try {
      await heading.waitFor({ state: "visible", timeout: 10000 });
    } catch (cause) {
      const details = errors.length ? `\n${errors.join("\n")}` : "";
      throw new Error(`${mode} starter did not render its heading inside #app.${details}`, { cause });
    }
    if (dev) await verifyHotReload(appRoot, page);
    if (errors.length) {
      throw new Error(`${mode} starter reported browser errors:\n${errors.join("\n")}`);
    }
  } finally {
    await Promise.all([browser?.close(), server.close()]);
  }
}

await verifyStartup(process.cwd(), process.argv.includes("--dev"));
