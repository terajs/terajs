// Build the runtime first. Both pages use the real profile, queue and IndexedDB adapter.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build } from "vite";

const runtime = fileURLToPath(new URL("../../packages/runtime/dist/index.js", import.meta.url));
const bundle = await build({
  configFile: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  logLevel: "error",
  build: { write: false, lib: { entry: runtime, formats: ["es"] } }
});
const code = [bundle].flat()[0].output.find((chunk) => chunk.isEntry).code;
const browser = await chromium.launch({ executablePath: process.env.TERAJS_BROWSER_BENCH_EXECUTABLE });
try {
  const context = await browser.newContext();
  const origin = "http://localhost:4191";
  // Only the test page and module are synthetic. Storage lives in Chromium, not in the runner.
  await context.route(origin + "/**", (route) => route.request().url() === origin + "/runtime.js"
    ? route.fulfill({ contentType: "text/javascript", body: code })
    : route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Queue check</title>" }));
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  const [a, b] = tabs;
  await Promise.all(tabs.map((page) => page.goto(origin)));

  async function open(key) {
    await Promise.all(tabs.map(async (page) => {
      await page.reload();
      await page.evaluate(async (key) => {
        const runtime = await import("/runtime.js");
        const profile = runtime.createLocalFirstProfile({
          storage: { db: runtime.createIndexedDBPersistenceAdapter({ databaseName: "queue-test" }) },
          policies: { edits: { storage: "db", durability: "durable", sync: "queued" } }
        });
        window.queue = await runtime.createMutationQueue({ storage: profile.queueStorage("edits", key) });
      }, key);
    }));
  }

  const enqueue = (page, id, type = id) => page.evaluate(
    ({ id, type }) => window.queue.enqueue({ type, id, payload: id }), { id, type }
  );
  const snapshots = () => Promise.all(tabs.map((page) => page.evaluate(
    () => window.queue.snapshot().map((item) => item.payload).sort()
  )));
  const flush = (page, type) => page.evaluate(async (type) => {
    const sent = [];
    window.queue.register(type, (value) => sent.push(value));
    await window.queue.flush();
    return sent;
  }, type);

  await open("independent");
  await Promise.all([enqueue(a, "A"), enqueue(b, "B")]);
  await open("independent");
  const afterReload = await snapshots();
  const sentA = await flush(a, "A");
  await open("independent");
  const remaining = await snapshots();
  const sentB = await flush(b, "B");
  await open("independent");
  const drained = await snapshots();

  await open("same-type");
  await enqueue(a, "A", "edit");
  await enqueue(b, "B", "edit");
  const sentLastWriter = await flush(b, "edit");
  await open("same-type");
  const firstWriter = await snapshots();

  await open("in-flight");
  await enqueue(a, "first", "edit");
  await a.evaluate(async () => {
    let started;
    const ready = new Promise((resolve) => { started = resolve; });
    window.queue.register("edit", () => new Promise((resolve) => {
      window.finishDelivery = resolve;
      started();
    }));
    window.delivery = window.queue.flush();
    await Promise.race([ready, window.delivery]);
    if (!window.finishDelivery) throw new Error("The first edit was not delivered");
  });
  await enqueue(b, "second", "edit");
  await a.evaluate(async () => {
    window.finishDelivery();
    await window.delivery;
  });
  await open("in-flight");
  const afterDelivery = await snapshots();

  const actual = { afterReload, sentA, remaining, sentB, drained, sentLastWriter, firstWriter, afterDelivery };
  console.log("Chromium", browser.version(), JSON.stringify(actual));
  assert.deepEqual(actual, {
    afterReload: [["A", "B"], ["A", "B"]], sentA: ["A"],
    remaining: [["B"], ["B"]], sentB: ["B"], drained: [[], []],
    sentLastWriter: ["B"], firstWriter: [["A"], ["A"]],
    afterDelivery: [["second"], ["second"]]
  });
} finally {
  await browser.close();
}
