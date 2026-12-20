import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { RouteDefinition } from "@terajs/router";
import { parseSFC } from "@terajs/sfc";
import { executeServerRoute } from "@terajs/renderer-ssr";
import { compileSfcToComponent } from "../packages/vite-plug-in/src/compileSfcToComponent";

// A data URL needs an absolute import for the same app runtime as the mounted view.
const appUrl = pathToFileURL(resolve("packages/terajs/dist/index.js")).href;

async function compile(name: string, source: string) {
  const code = compileSfcToComponent(parseSFC(source, `/routes/${name}.tera`))
    .replace('"@terajs/app"', JSON.stringify(appUrl));
  const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(/* @vite-ignore */ url);
}

describe("compiled route loader handoff", () => {
  it.each([false, true])("renders the same data before and after hydration (layout: %s)", async (withLayout) => {
    const app = await import(/* @vite-ignore */ appUrl);
    const page = await compile("orders", `
      <script>
        export function load({ params }) { return { title: "Order " + params.id }; }
        const label = props.data.title + ":" + props.query.view + ":" + props.hash;
      </script>
      <template><article>{{ label }}|{{ props.data.title }}</article></template>
    `);
    const load = vi.fn(page.load);
    const layout = await compile("layout", "<template><main>{{ props.params.id }}:<slot /></main></template>");
    const route: RouteDefinition = {
      id: "orders", path: "/orders/:id", filePath: "/routes/orders.tera",
      component: async () => ({ ...page, load }),
      layouts: withLayout ? [{ id: "layout", filePath: "/routes/layout.tera", component: async () => layout }] : [],
      middleware: [], meta: {}, hydrate: "eager", prerender: true, edge: false
    };
    const target = "/orders/42?view=list#top";
    const rendered = await executeServerRoute([route], target);
    if (rendered.type !== "success") throw new Error("Expected a rendered route");
    const expected = (withLayout ? "42:" : "") + "Order 42:list:top|Order 42";
    const root = document.createElement("div");
    root.innerHTML = rendered.ssr.html;
    expect(root.querySelector(withLayout ? "main" : "article")?.textContent).toBe(expected);
    const router = app.createRouter([route], { history: app.createMemoryHistory(target) });
    document.body.append(root);
    try {
      app.web.hydrateRoot(app.createRouteView(router, { applyMeta: false }), root);
      await vi.waitFor(() => expect(root.querySelector("[data-tera-route-content]")?.textContent).toBe(expected));
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      app.unmount(root);
      root.remove();
      app.setHydrationState({});
      router.stop();
    }
  });
});
