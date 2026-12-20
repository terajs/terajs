/**
 * @file dispose.ts
 * @description
 * Disposes of a reactive effect, unsubscribing it from all dependencies
 * and preventing future executions.
 *
 * This is essential for:
 * - component unmounting
 * - stopping watchers
 * - preventing ghost updates
 * - avoiding memory leaks
 */

import { type ReactiveEffect } from "../deps.js";
import { releaseEffect } from "../effect.js";
import { Debug } from "@terajs/shared";
import { debugInstrumentationEnabled } from "../debugRuntime.js";

/**
 * Stops an effect and releases its subscriptions, cleanups and child effects.
 *
 * @param effectFn - The ReactiveEffect to dispose.
 */
export function dispose(effectFn: ReactiveEffect): void {
    if (effectFn.active === false) return;
    if (debugInstrumentationEnabled) {
        Debug.emit("effect:dispose:start", {
            effect: effectFn
        });
        if (effectFn.cleanups.length) {
            Debug.emit("effect:dispose:cleanup", {
                effect: effectFn,
                count: effectFn.cleanups.length
            });
        }
        if (effectFn.deps.length) {
            Debug.emit("effect:dispose:deps", {
                effect: effectFn,
                count: effectFn.deps.length
            });
        }
    }

    releaseEffect(effectFn);

    if (debugInstrumentationEnabled) {
        Debug.emit("effect:dispose:end", {
            effect: effectFn
        });
    }
}
