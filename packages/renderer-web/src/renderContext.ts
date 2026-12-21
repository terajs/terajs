import {
    createComponentContext,
    getCurrentContext,
    runWithCurrentContext,
    type ComponentContext
} from "@terajs/runtime";
import { emitRendererDebug } from "./debug.js";
import { inheritRouteOutletRenderContext } from "./routeOutletContext.js";

export function createRenderContext(component: Function): ComponentContext {
    const parent = getCurrentContext();
    const ctx = createComponentContext();
    ctx.parent = parent;
    ctx.component = component;
    ctx.errorBoundary = parent?.errorBoundary;
    inheritRouteOutletRenderContext(parent, ctx);
    return ctx;
}

export function renderInContext<T>(ctx: ComponentContext, render: () => T): T {
    try {
        return runWithCurrentContext(ctx, render);
    } catch (error) {
        // A failed render has no mounted root to own its remaining cleanup.
        disposeRenderContext(ctx);
        throw error;
    }
}

export function disposeRenderContext(ctx: ComponentContext, disposers = ctx.disposers): void {
    for (const dispose of disposers) {
        try {
            dispose();
        } catch (error) {
            emitRendererDebug("error:component", () => ({ name: ctx.name, error }));
        }
    }
    disposers.length = 0;
}
