/**
 * @file context.ts
 * Shared component execution context contract.
 */

import { Debug } from "./debug/events.js";
import type { ComponentErrorBoundaryHandler } from "./errorBoundary.js";

export type Disposer = () => void;

export interface ComponentContext {
  disposers: Disposer[];
  props: any;
  frame: any;
  name: string;
  instance: number;
  parent?: ComponentContext | null;
  component?: Function;
  // A component scope can contain undefined. Explicit library keys are independent.
  providedScope?: { value: unknown };
  provides?: Map<unknown, unknown>;
  meta?: unknown;
  ai?: unknown;
  route?: unknown;
  errorBoundary?: ComponentErrorBoundaryHandler;

  mounted?: Array<() => void>;
  updated?: Array<() => void>;
  unmounted?: Array<() => void>;
}

let currentContext: ComponentContext | null = null;

export function getCurrentContext(): ComponentContext | null {
  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:get", { context: currentContext });
  }

  return currentContext;
}

export function setCurrentContext(ctx: ComponentContext | null): void {
  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:set", { context: ctx });
  }

  currentContext = ctx;
}

export function runWithCurrentContext<T>(ctx: ComponentContext | null, run: () => T): T {
  const previous = currentContext;
  currentContext = ctx;

  try {
    return run();
  } finally {
    currentContext = previous;
  }
}

export function createComponentContext(): ComponentContext {
  const ctx: ComponentContext = {
    disposers: [],
    props: null,
    frame: null,
    name: "Unknown",
    instance: 0,
    parent: null,
    component: undefined,
    providedScope: undefined,
    provides: undefined,
    meta: undefined,
    ai: undefined,
    route: undefined,
    errorBoundary: undefined,
    mounted: [],
    updated: [],
    unmounted: []
  };

  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:create", { context: ctx });
  }

  return ctx;
}

