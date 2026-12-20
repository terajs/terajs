import { getCurrentEffect } from "@terajs/reactivity";
import { onCleanup, type ComponentContext } from "@terajs/runtime";
import { emitRendererDebug } from "./debug.js";
import { addNodeCleanup } from "./dom.js";
import { createRenderContext, disposeRenderContext, renderInContext } from "./renderContext.js";
import { template, type TemplateFn } from "./template.js";

export function renderJsxComponent(
    component: (props: Record<string, unknown>) => Node | TemplateFn,
    props: Record<string, unknown>
): Node {
    const ctx = createRenderContext(component);
    const node = renderInContext(ctx, () => {
        const output = component(props);
        return typeof output === "function" ? template(output) : output;
    });

    const effect = getCurrentEffect();
    if (!effect && ctx.parent) {
        // A static child mounts in the same pass as the containing component.
        const parent = ctx.parent;
        if (ctx.mounted?.length) (parent.mounted ??= []).push(...ctx.mounted);
        if (ctx.updated?.length) (parent.updated ??= []).push(...ctx.updated);
        if (ctx.unmounted?.length) (parent.unmounted ??= []).push(...ctx.unmounted);
        if (ctx.disposers.length) parent.disposers.push(() => disposeRenderContext(ctx));
    } else if (ctx.mounted?.length || ctx.unmounted?.length || ctx.disposers.length) {
        // A template can recreate this child without remounting its parent.
        let active = true;
        if (ctx.mounted?.length) {
            queueMicrotask(() => {
                if (active) runHooks(ctx, ctx.mounted);
            });
        }
        const dispose = () => {
            active = false;
            runHooks(ctx, ctx.unmounted);
            disposeRenderContext(ctx);
        };
        if (effect) onCleanup(dispose);
        else addNodeCleanup(node, dispose);
    }
    return node;
}

function runHooks(ctx: ComponentContext, hooks?: Array<() => void>): void {
    if (!hooks) return;
    for (const hook of hooks) {
        try {
            hook();
        } catch (error) {
            emitRendererDebug("error:component", () => ({ name: ctx.name, error }));
        }
    }
}
