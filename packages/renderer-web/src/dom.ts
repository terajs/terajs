/**
 * @file dom.ts
 * @description
 * Platform-specific DOM operations for Terajs's renderer.
 *
 * Terajs does NOT use a virtual DOM. These operations directly mutate the DOM
 * to ensure maximum performance and minimal memory overhead.
 */

import { emitRendererDebug, rendererDebugEnabled } from "./debug.js";
import { syncControlValue } from "./formValues.js";
import { clearHotRange, hotRangeEnd, moveHotRange } from "./hotRange.js";
import { unwrap } from "./unwrap.js"; 

type NodeCleanupEntry = (() => void) | Array<() => void>;

const nodeCleanup = new WeakMap<Node, NodeCleanupEntry>();

interface HydrationFrame {
    parent: Node;
    nextChild: ChildNode | null;
}

let hydrationFrames: HydrationFrame[] = [];
let hydrationRoot: HTMLElement | null = null;

export function isHydrating(): boolean {
    return hydrationRoot != null;
}

function currentHydrationFrame(): HydrationFrame | undefined {
    if (hydrationFrames.length === 0) return undefined;
    return hydrationFrames[hydrationFrames.length - 1];
}

function claimHydrationChild(matcher: (candidate: ChildNode) => boolean): ChildNode | null {
    const frame = currentHydrationFrame();
    if (!frame || !frame.nextChild) {
        return null;
    }

    const candidate = frame.nextChild;
    if (!matcher(candidate)) {
        return null;
    }

    frame.nextChild = candidate.nextSibling;
    return candidate;
}

function pruneHydrationRemainder(frame: HydrationFrame): void {
    let node = frame.nextChild;
    while (node) {
        const next = node.nextSibling;
        remove(node);
        node = next;
    }

    frame.nextChild = null;
}

/**
 * Begins hydration mode for a root container.
 *
 * During hydration, creation helpers claim matching existing nodes before
 * allocating new ones.
 */
export function startHydration(root: HTMLElement): void {
    hydrationRoot = root;
    hydrationFrames = [{
        parent: root,
        nextChild: root.firstChild
    }];

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:hydrate:start", () => ({
            root
        }));
    }
}

/**
 * Ends hydration mode and removes any unclaimed server-rendered nodes.
 */
export function finishHydration(): void {
    const root = hydrationRoot;
    if (!root) {
        return;
    }

    const rootFrame = hydrationFrames[0];
    if (rootFrame) {
        pruneHydrationRemainder(rootFrame);
    }

    hydrationFrames = [];
    hydrationRoot = null;

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:hydrate:end", () => ({
            root
        }));
    }
}

/**
 * Executes work under a nested hydration frame.
 *
 * Remaining unclaimed children for the frame parent are pruned after `run`.
 */
export function withHydrationParent<T>(parent: Node, run: () => T): T {
    if (!isHydrating()) {
        return run();
    }

    hydrationFrames.push({
        parent,
        nextChild: parent.firstChild
    });

    try {
        return run();
    } finally {
        const frame = hydrationFrames.pop();
        if (frame) {
            pruneHydrationRemainder(frame);
        }
    }
}

export function addNodeCleanup(node: Node, cleanup: () => void): void {
    const existing = nodeCleanup.get(node);
    if (Array.isArray(existing)) {
        existing.push(cleanup);
        return;
    }

    if (typeof existing === "function") {
        nodeCleanup.set(node, [existing, cleanup]);
        return;
    }

    nodeCleanup.set(node, cleanup);
}

export function removeNodeCleanup(node: Node, cleanup: () => void): void {
    const existing = nodeCleanup.get(node);
    if (!existing) return;

    if (typeof existing === "function") {
        if (existing === cleanup) {
            nodeCleanup.delete(node);
        }
        return;
    }

    const index = existing.indexOf(cleanup);
    if (index !== -1) {
        existing.splice(index, 1);
    }

    if (existing.length === 1) {
        nodeCleanup.set(node, existing[0]);
        return;
    }

    if (existing.length === 0) {
        nodeCleanup.delete(node);
    }
}

function disposeNode(node: Node): void {
    const cleanups = nodeCleanup.get(node);
    if (cleanups) {
        try {
            if (typeof cleanups === "function") {
                cleanups();
            } else {
                for (const cleanup of cleanups) {
                    cleanup();
                }
            }
        } finally {
            nodeCleanup.delete(node);
        }
    }
}

export function disposeNodeTree(node: Node): void {
    disposeNodeChildren(node);
    disposeNode(node);
}

export function disposeNodeChildren(node: Node): void {
    let child = node.firstChild;
    while (child) {
        const next = child.nextSibling;
        disposeNodeTree(child);
        // A structural anchor can remove its own branch during cleanup.
        // In that case the saved sibling no longer leads to the remaining nodes.
        child = next && next.parentNode !== node ? child.nextSibling : next;
    }
}

/**
 * Create a DOM element node.
 */
export function createElement(type: string, svg: boolean = false): HTMLElement | SVGElement {
    const expectedTag = type.toLowerCase();
    const expectsSvg = svg || expectedTag === "svg";

    const claimed = claimHydrationChild((candidate) => {
        if (candidate.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }

        const element = candidate as Element;
        const tagMatches = element.tagName.toLowerCase() === expectedTag;
        if (!tagMatches) {
            return false;
        }

        if (expectsSvg) {
            return element.namespaceURI === "http://www.w3.org/2000/svg";
        }

        return element.namespaceURI !== "http://www.w3.org/2000/svg";
    });

    if (claimed) {
        return claimed as HTMLElement | SVGElement;
    }

    const el = expectsSvg
        ? document.createElementNS("http://www.w3.org/2000/svg", type)
        : document.createElement(type);

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:create", () => ({
            kind: "element",
            type,
            node: el
        }));
    }

    return el;
}

/**
 * Create a DOM text node.
 */
export function createText(value: string): Text {
    const claimed = claimHydrationChild((candidate) => candidate.nodeType === Node.TEXT_NODE);
    if (claimed) {
        const text = claimed as Text;
        if (text.data !== value) {
            text.data = value;
        }

        return text;
    }

    const node = document.createTextNode(value);

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:create", () => ({
            kind: "text",
            value,
            node
        }));
    }

    return node;
}

/**
 * Create a DocumentFragment.
 */
export function createFragment(): DocumentFragment {
    const frag = document.createDocumentFragment();

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:create", () => ({
            kind: "fragment",
            node: frag
        }));
    }

    return frag;
}

/**
 * Insert a child node into a parent before an optional anchor.
 */
export function insert(parent: Node, child: Node, anchor: Node | null = null): void {
    if (process.env.NODE_ENV !== "production") {
        const end = hotRangeEnd(child);
        if (end) return moveHotRange(parent, child, end, anchor);
    }
    if (child.parentNode === parent) {
        if (anchor === null && parent.lastChild === child) {
            return;
        }

        if (anchor !== null && child.nextSibling === anchor) {
            return;
        }
    }

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:insert", () => ({
            parent,
            child,
            anchor
        }));
    }

    parent.insertBefore(child, anchor);
}

/**
 * Remove a DOM node from its parent.
 */
export function remove(node: Node): void {
    const parent = node.parentNode;

    if (process.env.NODE_ENV !== "production" && parent) {
        const end = hotRangeEnd(node);
        if (end) {
            clearHotRange(node, end, remove);
            remove(end);
        }
    }

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:remove", () => ({
            node,
            parent
        }));
    }

    disposeNodeTree(node);
    if (parent && node.parentNode === parent) {
        parent.removeChild(node);
    }
}

export function clear(node: Node): void {
    while (node.firstChild) {
        remove(node.firstChild);
    }
}

/**
 * Update the text content of a Text node.
 */
export function setText(node: Text, value: any): void {
    setTextValue(node, unwrap(value));
}

export function setTextValue(node: Text, value: any): void {
    const v = String(value);

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "text",
            node,
            value: v
        }));
    }

    node.data = v;
}

/**
 * Set or update a property on an HTMLElement.
 */
export function setProp(el: Element, name: string, value: any): void {
    setPropValue(el, name, unwrap(value));
}

export function setPropValue(el: Element, name: string, value: any): void {
    const v = value;

    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "prop",
            el,
            name,
            value: v
        }));
    }

    const present = v != null && v !== false;
    const serialized = present ? (v === true ? "" : String(v)) : null;
    if (serialized !== null) {
        el.setAttribute(name, serialized);
    } else {
        el.removeAttribute(name);
    }

    // After an edit, updating an input's reset default no longer updates its live state.
    if (name === "checked" && el instanceof HTMLInputElement
        && (el.type === "checkbox" || el.type === "radio") && el.checked !== present) {
        el.checked = present;
    }
    if (name === "value") syncControlValue(el, serialized ?? "");
}

/**
 * Apply a style object to an Element.
 */
export function setStyle(el: Element, style: Record<string, string>): void {
    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "style",
            el,
            style
        }));
    }

    const styleTarget = (el as HTMLElement | SVGElement).style;
    for (const key in style) {
        styleTarget[key as any] = style[key];
    }
}

/**
 * Set the class attribute on an element.
 */
export function setClass(el: Element, className: string): void {
    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "class",
            el,
            className
        }));
    }

    el.setAttribute("class", className);
}

/**
 * Add an event listener to an element.
 */
export function addEvent(el: Element, name: string, handler: EventListener): void {
    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "event:add",
            el,
            name,
            handler
        }));
    }

    el.addEventListener(name, handler);
}

/**
 * Remove an event listener from an element.
 */
export function removeEvent(el: Element, name: string, handler: EventListener): void {
    if (rendererDebugEnabled) {
        emitRendererDebug("dom:update", () => ({
            kind: "event:remove",
            el,
            name,
            handler
        }));
    }

    el.removeEventListener(name, handler);
}
