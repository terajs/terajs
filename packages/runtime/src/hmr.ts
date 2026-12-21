/**
 * @file hmr.ts
 * @description
 * Hot Module Replacement runtime for Terajs.
 *
 * Tracks live component instances and supports hot-swapping
 * setup functions and IR modules without full reload.
 */

import { Debug } from "@terajs/shared";
import type { ComponentContext } from "./component/context.js";

interface PreparedUpdate {
  commit(): void;
  discard(): void;
}

type RefreshOutput = (previous: unknown) => unknown;

/** A renderer may stage new output without exposing its host to the runtime. */
export interface HMRContext extends ComponentContext {
  hot?: { prepare?: (refresh: RefreshOutput) => PreparedUpdate };
}

export interface HMRInstance {
  ctx: ComponentContext;
  prepare?: (refresh?: RefreshOutput) => PreparedUpdate;
  remount: () => void;
  dispose: () => void;
  updateIR: (nextIR: any) => void;
}

export interface HMRComponentHandle {
  name: string;
  getSetup: () => (props: any) => any;
  getIR: () => any;
  setSetup: (fn: (props: any) => any) => void;
  setIR: (ir: any) => void;
  instances: Set<HMRInstance>;
}

const registry = new Map<string, HMRComponentHandle>();

/**
 * Register a component for HMR tracking.
 */
export function registerHMRComponent(handle: HMRComponentHandle): void {
  registry.set(handle.name, handle);

  Debug.emit("hmr:register", {
    name: handle.name
  });
}

function captureScope(ctx: ComponentContext) {
  const { frame, providedScope, provides, mounted, updated, unmounted, disposers } = ctx;
  return { frame, providedScope, provides, mounted, updated, unmounted, disposers };
}

function runHooks(ctx: ComponentContext, hooks?: Array<() => void>): void {
  for (const hook of hooks ?? []) {
    try {
      hook();
    } catch (error) {
      Debug.emit("error:component", { name: ctx.name, error, during: "hmr" });
    }
  }
}

/** Track a live setup only until its owner disposes it. */
export function trackHMRInstance(
  handle: HMRComponentHandle,
  ctx: HMRContext,
  runSetup: (context: ComponentContext, setup: ReturnType<HMRComponentHandle["getSetup"]>) => unknown,
  hmrId?: string
): void {
  if (hmrId) ctx.hot = {};

  const instance: HMRInstance = {
    ctx,
    updateIR: handle.setIR,
    dispose() {
      runHooks(ctx, ctx.disposers);
      ctx.disposers.length = 0;
    },
    remount() {
      prepare().commit();
    },
    prepare
  };

  // Keep context identity for children and the renderer, but don't release the
  // working scope until every live copy has successfully rendered the edit.
  function prepare(refresh?: RefreshOutput): PreparedUpdate {
    if (refresh && ctx.hot?.prepare) return ctx.hot.prepare(refresh);

    const previous = captureScope(ctx);
    ctx.providedScope = undefined;
    ctx.provides = undefined;
    ctx.mounted = [];
    ctx.updated = [];
    ctx.unmounted = [];
    ctx.disposers = [];
    try {
      const output = runSetup(ctx, handle.getSetup());
      const render = ctx.hot?.prepare?.(() => output);
      const next = captureScope(ctx);
      return {
        commit() {
          if (render) runHooks(ctx, previous.unmounted);
          instance.dispose();
          Object.assign(ctx, next);
          attach();
          render?.commit();
          if (render) runHooks(ctx, next.mounted);
        },
        discard() {
          runHooks(ctx, next.disposers);
          render?.discard();
        }
      };
    } catch (error) {
      runHooks(ctx, ctx.disposers);
      throw error;
    } finally {
      Object.assign(ctx, previous);
    }
  }

  function attach(): void {
    handle.instances.add(instance);
    ctx.disposers.push(() => handle.instances.delete(instance));
  }
  attach();
}

/**
 * Unregister a component from HMR tracking.
 */
export function unregisterHMRComponent(name: string): void {
  registry.delete(name);

  Debug.emit("hmr:update:component", {
    name,
    action: "unregister"
  });
}

/**
 * Apply a hot update to a component by name.
 *
 * - If `nextSetup` is provided, the component's setup function is replaced.
 * - If `nextIR` is provided, the component's IR is replaced.
 * - A compatible output refresh can reuse setup state in mounted renderers.
 */
export function applyHMRUpdate(
  name: string,
  nextSetup: ((props: any) => any) | null,
  nextIR: any | null,
  refresh?: RefreshOutput
): void {
  const handle = registry.get(name);
  if (!handle) {
    Debug.emit("hmr:update:component", {
      name,
      missing: true
    });
    return;
  }

  Debug.emit("hmr:update:component", {
    name,
    start: true
  });

  const prevSetup = handle.getSetup();
  const prevIR = handle.getIR();

  // Swap setup
  if (nextSetup) {
    handle.setSetup(nextSetup);
    Debug.emit("hmr:update:setup", { name });
  }

  // Swap IR
  if (nextIR !== null) {
    handle.setIR(nextIR);
    Debug.emit("hmr:update:ir", { name });
  }

  const pending = new Map<HMRInstance, PreparedUpdate>();
  try {
    for (const instance of Array.from(handle.instances)) {
      if (!handle.instances.has(instance)) continue;
      Debug.emit("hmr:update:instance", {
        name,
        instance: instance.ctx.instance
      });
      if (instance.prepare) {
        pending.set(instance, instance.prepare(refresh));
      } else {
        // Existing handles registered by consumers use the original contract.
        instance.dispose();
        if (nextIR !== null) instance.updateIR(nextIR);
        instance.remount();
      }
    }
  } catch (error) {
    handle.setSetup(prevSetup);
    handle.setIR(prevIR);
    for (const update of pending.values()) update.discard();
    Debug.emit("error:component", { name, error, during: "hmr" });
    throw error;
  }

  // A parent update can already have removed the previous child instance.
  for (const [instance, update] of pending) {
    if (handle.instances.has(instance)) update.commit();
    else update.discard();
  }

  Debug.emit("hmr:update:component", {
    name,
    complete: true
  });
}

