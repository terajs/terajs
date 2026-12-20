/**
 * @file inject.ts
 * @description
 * Retrieves a value from the nearest ancestor context frame.
 */

import { Debug, getCurrentContext } from "@terajs/shared";
import { contextStack, type ContextKey } from "./contextStack.js";

/**
 * Inject a value previously provided by an ancestor component.
 * Performs a reverse-order search through the context stack.
 */
export function inject<T>(key: ContextKey, fallback?: T): T {
  let context = getCurrentContext();
  while (context) {
    if (context.provides?.has(key)) {
      const value = context.provides.get(key) as T;
      emitContextDebug("context:inject", context.name, key, true);
      return value;
    }
    context = context.parent ?? null;
  }

  // Compatibility for callers using the setup-only context stack directly.
  for (let i = contextStack.length - 1; i >= 0; i--) {
    const frame = contextStack[i];
    if (frame.map.has(key)) {
      const value = frame.map.get(key) as T;
      return value;
    }
  }

  emitContextDebug("context:inject", "Unknown", key, false);

  // Check if a fallback was actually provided (even if the fallback is undefined)
  if (arguments.length === 2) {
    return fallback as T;
  }

  throw new Error(
    `Terajs inject(): no provider found for key. ` +
      `Either supply a fallback or ensure a matching provide() exists.`
  );
}

function emitContextDebug(action: string, component: string, key: unknown, found: boolean): void {
  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:use", { action, component, key, found });
  }
}
