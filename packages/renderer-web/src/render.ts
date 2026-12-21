/**
 * @file render.ts
 * @description
 * Core component execution pipeline for Terajs.
 *
 * Components run inside a ComponentContext, which tracks disposers.
 * Components may return:
 * - A DOM Node (static component)
 * - A TemplateFn (reactive component)
 * - An AST (from SFC compiler)
 *
 * Reactive components are wrapped with `template()` to produce a DOM node
 * that updates automatically when dependencies change.
 */

import { insert, clear, remove, addNodeCleanup, disposeNodeTree } from "./dom.js";
import { clearHotRange, createHotRange } from "./hotRange.js";
import type { ComponentContext, HMRContext } from "@terajs/runtime";
import { template, type TemplateFn } from "./template.js";
import { emitRendererDebug } from "./debug.js";
import { createRenderContext, disposeRenderContext, renderInContext } from "./renderContext.js";

// AST to JSX adapter
import { renderAst } from "./astToJsx.js";
import type { ASTNode } from "@terajs/renderer";

const COMPONENT_SCOPE_ATTR = "data-terajs-component-scope";
const COMPONENT_INSTANCE_ATTR = "data-terajs-component-instance";

type InspectableComponentElement = Element & {
    __terajsComponentContext?: ComponentContext;
};

/**
 * A framework component.
 * It may return either:
 * - a DOM Node (static component)
 * - a TemplateFn (reactive component)
 * - an AST (SFC compiler output)
 */
export type FrameworkComponent = (props?: any) =>
    Node | TemplateFn | ASTNode;

/**
 * Result of rendering a component.
 */
export interface RenderResult {
    /** The DOM node produced by the component. */
    node: Node;
    /** The component's execution context. */
    ctx: ComponentContext;
}

export interface RenderComponentOptions {
    prepareContext?: (ctx: ComponentContext) => void;
}

function isDomNode(value: unknown): value is Node {
    if (!value || typeof value !== "object") {
        return false;
    }

    const ownerView = (value as Node & { ownerDocument?: Document | null }).ownerDocument?.defaultView;
    if (ownerView?.Node && value instanceof ownerView.Node) {
        return true;
    }

    return typeof Node !== "undefined" && value instanceof Node;
}

function isDomElement(value: unknown): value is Element {
    if (!value || typeof value !== "object") {
        return false;
    }

    const ownerView = (value as Node & { ownerDocument?: Document | null }).ownerDocument?.defaultView;
    if (ownerView?.Element && value instanceof ownerView.Element) {
        return true;
    }

    return typeof Element !== "undefined" && value instanceof Element;
}

function isDomDocumentFragment(value: unknown): value is DocumentFragment {
    if (!value || typeof value !== "object") {
        return false;
    }

    const ownerView = (value as Node & { ownerDocument?: Document | null }).ownerDocument?.defaultView;
    if (ownerView?.DocumentFragment && value instanceof ownerView.DocumentFragment) {
        return true;
    }

    return typeof DocumentFragment !== "undefined" && value instanceof DocumentFragment;
}

/**
 * Executes a component inside a fresh component context.
 *
 * @param component - The component function to execute.
 * @param props - Optional props passed to the component.
 * @returns The rendered DOM node and the component context.
 */
export function renderComponent(
    component: FrameworkComponent,
    props?: any,
    options: RenderComponentOptions = {}
): RenderResult {
    const ctx: HMRContext = createRenderContext(component);
    options.prepareContext?.(ctx);

    emitRendererDebug("component:render:start", () => ({
        component,
        props,
        parentContext: ctx.parent
    }));

    const node = renderInContext(ctx, () => {
        const value = component(props);
        if (process.env.NODE_ENV !== "production" && ctx.hot) {
            return renderHotOutput(component, value, ctx, ctx.hot);
        }
        const output = renderOutput(component, value, ctx);
        if (process.env.NODE_ENV !== "production") {
            attachComponentIdentity(output, ctx);
        }
        return output;
    });

    emitRendererDebug("component:render:end", () => ({
        component,
        node,
        context: ctx
    }));

    return { node, ctx };
}

function renderHotOutput(
    component: FrameworkComponent,
    initial: ReturnType<FrameworkComponent>,
    ctx: ComponentContext,
    hot: NonNullable<HMRContext["hot"]>
): DocumentFragment {
    // Template effects belong to this render, not to the longer-lived setup.
    function stage(value: unknown) {
        const owner = ctx.disposers;
        const disposers: ComponentContext["disposers"] = [];
        ctx.disposers = disposers;
        try {
            const node = renderInContext(ctx, () =>
                renderOutput(component, value as ReturnType<FrameworkComponent>, ctx)
            );
            attachComponentIdentity(node, ctx);
            return { value, node, dispose: () => disposeRenderContext(ctx, disposers) };
        } finally {
            ctx.disposers = owner;
        }
    }

    let current = stage(initial);
    const { start, end, fragment } = createHotRange(current.node);
    addNodeCleanup(start, () => current.dispose());
    hot.prepare = refresh => {
        const next = stage(refresh(current.value));
        return {
            commit() {
                current.dispose();
                clearHotRange(start, end, remove);
                end.parentNode?.insertBefore(next.node, end);
                current = next;
            },
            discard() {
                next.dispose();
                disposeNodeTree(next.node);
            }
        };
    };
    return fragment;
}

function renderOutput(
    component: FrameworkComponent,
    out: ReturnType<FrameworkComponent>,
    ctx: ComponentContext
): Node {
    // AST support
    if (isAst(out)) {
        emitRendererDebug("component:render:template", () => ({
            component,
            templateFn: "AST"
        }));

        // TemplateFn MUST be () => Node
        // So we close over ctx instead of passing it
        const fn: TemplateFn = () => {
            const jsx = renderAst(out, ctx); // AST -> JSX
            return jsx;                      // JSX -> DOM happens in template()
        };

        return template(fn);
    }
    else if (isDomNode(out)) {
        emitRendererDebug("component:render:static", () => ({
            component,
            node: out
        }));
        return out;
    }
    else if (typeof out === "function") {
        emitRendererDebug("component:render:template", () => ({
            component,
            templateFn: out
        }));

        return template(out);
    }
    else {
        const componentName = describeComponentName(component);
        const returnType = describeReturnValue(out);

        emitRendererDebug("error:renderer", () => ({
            message: "Invalid component return value.",
            component: componentName,
            returnType,
            value: out
        }));

        throw new Error(`Invalid component return value for ${componentName} (${returnType}).`);
    }
}

function describeComponentName(component: FrameworkComponent): string {
    return typeof component === "function" && component.name
        ? component.name
        : "anonymous component";
}

function describeReturnValue(value: unknown): string {
    if (value === null) {
        return "null";
    }

    if (value === undefined) {
        return "undefined";
    }

    if (isDomNode(value)) {
        return value.nodeName;
    }

    if (typeof value === "function") {
        return "function";
    }

    if (typeof value === "object") {
        const constructorName = (value as { constructor?: { name?: string } }).constructor?.name;
        return constructorName ? `object:${constructorName}` : "object";
    }

    return typeof value;
}

function attachComponentIdentity(node: Node, ctx: ComponentContext): void {
    if (
        !ctx.name
        || ctx.name === "Unknown"
        || !Number.isFinite(ctx.instance)
        || ctx.instance <= 0
    ) {
        return;
    }

    const scope = String(ctx.name);
    const instance = String(ctx.instance);

    if (isDomElement(node)) {
        applyComponentIdentity(node, scope, instance, ctx);
        return;
    }

    if (isDomDocumentFragment(node)) {
        for (const child of Array.from(node.childNodes)) {
            if (!isDomElement(child)) {
                continue;
            }

            applyComponentIdentity(child, scope, instance, ctx);
        }
    }
}

function applyComponentIdentity(node: Element, scope: string, instance: string, ctx: ComponentContext): void {
    const element = node as InspectableComponentElement;

    if (element.hasAttribute(COMPONENT_SCOPE_ATTR) || element.hasAttribute(COMPONENT_INSTANCE_ATTR) || element.__terajsComponentContext) {
        return;
    }

    element.setAttribute(COMPONENT_SCOPE_ATTR, scope);
    element.setAttribute(COMPONENT_INSTANCE_ATTR, instance);
    element.__terajsComponentContext = ctx;
}

/**
 * Renders a component into a root element.
 * Clears the root, renders the component, and stores its context.
 *
 * @param component - The component to render.
 * @param root - The DOM element to render into.
 * @param props - Optional props passed to the component.
 * @returns The component context.
 */
export function renderIntoRoot(
    component: FrameworkComponent,
    root: HTMLElement,
    props?: any
): ComponentContext {
    emitRendererDebug("component:render:root", () => ({
        component,
        root,
        props
    }));

    // Clear root and notify debug
    emitRendererDebug("dom:clear", () => ({ el: root }));
    clear(root);

    const { node, ctx } = renderComponent(component, props);

    (root as any).__ctx = ctx;

    insert(root, node);

    return ctx;
}

/** Type guard for AST nodes */
function isAst(value: any): value is ASTNode {
    if (!value || typeof value !== "object" || isDomNode(value)) {
        return false;
    }

    return value.type === "element"
        || value.type === "text"
        || value.type === "interp"
        || value.type === "if"
        || value.type === "for"
        || value.type === "portal"
        || value.type === "slot"
        || value.type === "slot-template";
}

