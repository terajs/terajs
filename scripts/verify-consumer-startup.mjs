import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

async function verifyProductionStartup(appRoot) {
  // Serve the consumer's output as built, without running the TeraJS plugin again.
  const require = createRequire(join(appRoot, "package.json"));
  const { preview } = await import(pathToFileURL(require.resolve("vite")).href);
  const server = await preview({
    root: appRoot,
    configFile: false,
    logLevel: "error",
    preview: { host: "127.0.0.1", port: 0, open: false }
  });
  let browser;
  try {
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
      throw new Error(`Production starter did not render its heading inside #app.${details}`, { cause });
    }
    if (errors.length) {
      throw new Error(`Production starter reported browser errors:\n${errors.join("\n")}`);
    }
  } finally {
    await Promise.all([browser?.close(), server.close()]);
  }
}

await verifyProductionStartup(process.cwd());
