/**
 * @file provide.ts
 * @description
 * Registers a value in the current component's context frame.
 */

import { Debug, getCurrentContext } from "@terajs/shared";
import { contextStack, type ContextKey } from "./contextStack.js";

/**
 * Provide a value under the current component identity or an explicit key.
 */
export function provide<T>(value: T): T;
export function provide<T>(key: ContextKey, value: T): void;
export function provide<T>(keyOrValue: ContextKey | T, explicitValue?: T): T | void {
  const automatic = arguments.length === 1;
  const context = getCurrentContext();

  if (automatic) {
    const component = context?.component;
    if (!context || !component) {
      throw new Error(
        "Terajs provide(): automatic scopes must be created during component setup."
      );
    }

    if (context.providedScope) {
      throw new Error(
        `Terajs provide(): <${context.name}> already provides an automatic scope.`
      );
    }

    context.providedScope = { value: keyOrValue };
    emitContextDebug("context:provide", context.name, component);
    return keyOrValue as T;
  }

  const key = keyOrValue as ContextKey;
  const value = explicitValue as T;

  if (context) {
    const providers = context.provides ??= new Map<unknown, unknown>();
    providers.set(key, value);
    emitContextDebug("context:provide", context.name, key);
    return;
  }

  const frame = contextStack[contextStack.length - 1];

  if (!frame) {
    const root = { map: new Map<ContextKey, unknown>() };
    root.map.set(key, value);
    contextStack.push(root);
    return;
  }

  frame.map.set(key, value);
}

function emitContextDebug(action: string, component: string, key: unknown): void {
  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:provide", { action, component, key });
  }
}
