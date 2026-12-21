/**
 * @file component.ts
 * @description
 * High-level component wrapper for Terajs.
 * Now includes optional HMR integration (dev-only).
 */

import { emitDebug as emit, Debug } from "@terajs/shared";
import { getCurrentEffect } from "@terajs/reactivity";
import {
  pushContextFrame,
  popContextFrame,
  contextStack
} from "../context/contextStack.js";
import {
  type Disposer,
  type ComponentContext,
  createComponentContext,
  getCurrentContext,
  runWithCurrentContext,
  setCurrentContext
} from "./context.js";

import { registerHMRComponent, trackHMRInstance, type HMRComponentHandle } from "../hmr.js";
import type { ProvidingComponent } from "../context/use.js";

/** Global instance counter per component name */
const instanceCounters = new Map<string, number>();

/**
 * Register a cleanup function to run when the component unmounts.
 */
export function onCleanup(fn: Disposer): void {
  const effect = getCurrentEffect();
  const context = getCurrentContext();

  if (effect) {
    effect.cleanups.push(fn);
    return;
  }

  if (context) {
    context.disposers.push(fn);
    return;
  }

  Debug.emit("lifecycle:warn", { message: "onCleanup called without context" });
}

/**
 * Create a Terajs component wrapper.
 *
 * This is the primary runtime entry point for components.
 * It wires the setup function into Terajs's context system and,
 * in development, registers the component for HMR.
 */
export function component<P = any, Provided = unknown>(
  options: { name?: string; meta?: any; ai?: any; route?: any; hmrId?: string },
  setup: (props: P) => Node | (() => Node)
): ProvidingComponent<Provided, P, Node | (() => Node)> {
  const name = options.name ?? "AnonymousComponent";

  let currentSetup = setup;
  let hot: HMRComponentHandle | undefined;
  if (process.env.NODE_ENV !== "production") {
    let currentIR: unknown = null;
    hot = {
      name: options.hmrId ?? name,
      getSetup: () => currentSetup,
      getIR: () => currentIR,
      setSetup: (fn) => { currentSetup = fn; },
      setIR: (ir) => { currentIR = ir; },
      instances: new Set()
    };
    registerHMRComponent(hot);
  }

  function ComponentWrapper(props?: P) {
    const instance = (instanceCounters.get(name) ?? 0) + 1;
    instanceCounters.set(name, instance);

    emit({
      type: "component:mounted",
      scope: name,
      instance,
      timestamp: Date.now()
    });

    const previousContext = getCurrentContext();
    // A renderer supplies a fresh context. A recursive call has the same
    // component identity but its parent's setup frame is already in use.
    const prepared = previousContext?.component === ComponentWrapper && previousContext.frame == null;
    const ctx = prepared ? previousContext : createComponentContext();
    if (!prepared) {
      ctx.parent = previousContext;
      ctx.component = ComponentWrapper;
      ctx.errorBoundary = previousContext?.errorBoundary;
    }
    ctx.props = props;
    ctx.name = name;
    ctx.instance = instance;
    ctx.meta = options.meta;
    ctx.ai = options.ai;
    ctx.route = options.route;
    const out = runSetup(ctx, currentSetup, previousContext);
    if (hot) {
      trackHMRInstance(hot, ctx, runSetup, options.hmrId);
    }

    if (!prepared) {
      if (previousContext) bindDirectChild(previousContext, ctx);
      if (typeof out === "function") return () => runWithCurrentContext(ctx, out);
    }
    return out;
  }
  Object.defineProperty(ComponentWrapper, "name", { value: name, configurable: true });
  // Attach meta/ai/route to the wrapper for runtime/devtools access (agnostic, not web-specific)
  Object.defineProperty(ComponentWrapper, "meta", { value: options.meta, enumerable: false });
  Object.defineProperty(ComponentWrapper, "ai", { value: options.ai, enumerable: false });
  Object.defineProperty(ComponentWrapper, "route", { value: options.route, enumerable: false });
  return ComponentWrapper as ProvidingComponent<Provided, P, Node | (() => Node)>;
}

function runSetup<T>(
  ctx: ComponentContext,
  setup: (props: any) => T,
  previous: ComponentContext | null = getCurrentContext()
): T {
  pushContextFrame();
  ctx.frame = contextStack[contextStack.length - 1];
  setCurrentContext(ctx);
  try {
    return setup(ctx.props);
  } catch (err) {
    disposeSetup(ctx);
    console.error(`[Terajs] Error in component <${ctx.name} />:`, err);
    throw err;
  } finally {
    setCurrentContext(previous);
    popContextFrame();
  }
}

// Directly composed children have their own scope but no separate renderer
// mount. Forward their lifecycle to the owner without sharing its providers.
function bindDirectChild(owner: ComponentContext, child: ComponentContext): void {
  if (child.mounted?.length) (owner.mounted ??= []).push(...child.mounted);
  if (child.updated?.length) (owner.updated ??= []).push(...child.updated);
  if (child.unmounted?.length) (owner.unmounted ??= []).push(...child.unmounted);
  if (child.disposers.length) onCleanup(() => disposeSetup(child));
}

function disposeSetup(ctx: ComponentContext): void {
  for (const dispose of ctx.disposers) {
    try {
      dispose();
    } catch (error) {
      Debug.emit("error:component", { name: ctx.name, error, during: "cleanup" });
    }
  }
  ctx.disposers.length = 0;
}

