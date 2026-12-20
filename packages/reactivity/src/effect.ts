/**
 * @file effect.ts
 * @description
 * Core reactive effect implementation for Terajs's fine-grained reactivity system.
 *
 * This version includes integration with the component execution context:
 * any effect created while a component is active will automatically register
 * a disposer with that component. When the component is unmounted, all such
 * effects are fully disposed and will no longer run.
 */

import {
    pushEffect,
    popEffect,
    type ReactiveEffect,
    currentEffect
} from "./deps.js";
import { isServer } from "./dx/runtime.js";
import { batch, shouldBatch, queueEffect } from "./dx/batch.js";
import {
    Debug,
    createReactiveMetadata,
    getCurrentComposable,
    getCurrentContext,
    removeDependencyNode
} from "@terajs/shared";
import { debugInstrumentationEnabled, getProductionMetadataPlaceholder } from "./debugRuntime.js";

/**
 * Creates a reactive effect that:
 * - tracks dependencies during execution
 * - re-runs when those dependencies change
 * - cleans up stale subscriptions before each run
 * - disposes nested child effects on re-run
 * - integrates with component lifecycle (auto-disposed on unmount)
 *
 * @param fn - The user-provided reactive function.
 * @param scheduler - Optional scheduler. If provided, the effect will not run immediately.
 *
 * @returns A `ReactiveEffect` function that can be manually disposed.
 */
export function effect(fn: () => void, scheduler?: () => void): ReactiveEffect {
    const ctx = getCurrentContext();
    const parent = currentEffect;
    const owner = debugInstrumentationEnabled && ctx
        ? {
            scope: ctx.name,
            instance: ctx.instance
        }
        : undefined;
    const context = debugInstrumentationEnabled && ctx
        ? {
            name: ctx.name,
            instance: ctx.instance
        }
        : undefined;

    /**
     * Internal reactive wrapper.
     * Handles cleanup, dependency tracking, nested effect disposal,
     * and execution of the user function.
     */
    const effectFn: ReactiveEffect = () => {
        if (debugInstrumentationEnabled) {
            Debug.emit("effect:run", { effect: effectFn, owner, context });
        }

        if (!effectFn.active || isServer()) return;

        // Run user-registered cleanup callbacks
        if (effectFn.cleanups.length) {
            for (const cleanup of effectFn.cleanups) cleanup();
            effectFn.cleanups.length = 0;
        }

        // Remove this effect from all dependency sets
        cleanup(effectFn);

        // Dispose nested child effects from the previous run.
        if (effectFn.children?.length) {
            for (const child of effectFn.children) detachTree(child, "owner");
            finishChildren(effectFn.children);
        }

        // Establish this effect as the active tracking context
        pushEffect(effectFn);

        try {
            fn();
        } finally {
            popEffect();
        }
    };

    // Initialize metadata - ensure arrays ALWAYS exist
    effectFn.deps = [];
    effectFn.cleanups = [];
    effectFn.children = [];
    effectFn.scheduler = scheduler;
    effectFn.active = true;
    effectFn.parent = parent;
    if (parent) {
        parent.children ??= [];
        parent.children.push(effectFn);
    }
    (effectFn as any)._meta = debugInstrumentationEnabled
        ? createReactiveMetadata({
            type: "effect",
            scope: owner?.scope ?? "Effect",
            instance: owner?.instance ?? 0,
            composable: getCurrentComposable() ?? undefined,
        })
        : getProductionMetadataPlaceholder("effect");
    (effectFn as any)._owner = owner;
    (effectFn as any)._context = context;

    /**
     * Component-context integration
     *
     * If a component is currently rendering, register a disposer
     * so this effect is automatically cleaned up on unmount.
     */
    if (ctx) {
        ctx.disposers.push(() => releaseEffect(effectFn, "owner"));
    }

    // Run immediately unless a scheduler is provided
    if (!scheduler) {
        try {
            effectFn();
        } catch (error) {
            // No handle reaches the caller when the first run fails.
            releaseEffect(effectFn, "owner");
            throw error;
        }
    }

    return effectFn;
}

/**
 * Removes an effect from all dependency sets it is subscribed to.
 *
 * @param effectFn - The effect to clean up.
 */
function cleanup(effectFn: ReactiveEffect): void {
    if (debugInstrumentationEnabled) {
        Debug.emit("effect:cleanup", {
            effect: effectFn,
            owner: (effectFn as any)._owner,
            context: (effectFn as any)._context,
            composable: (effectFn as any)._meta?.composable
        });
    }

    const meta = (effectFn as any)._meta;
    if (debugInstrumentationEnabled && meta) {
        removeDependencyNode(meta.rid);
    }

    const { deps } = effectFn;
    for (let i = 0; i < deps.length; i++) {
        deps[i].delete(effectFn);
    }

    deps.length = 0;
}

/** Shared by component teardown, explicit disposal and watcher cancellation. */
export function releaseEffect(effectFn: ReactiveEffect, source: "owner" | "explicit" = "explicit"): void {
    if (effectFn.active === false) return;
    const siblings = effectFn.parent?.children;
    if (siblings) {
        const index = siblings.indexOf(effectFn);
        if (index !== -1) siblings.splice(index, 1);
    }
    // Detach the entire tree before a user cleanup can write to a child's source.
    detachTree(effectFn, source);
    finishDisposal(effectFn);
}

function detachTree(effectFn: ReactiveEffect, source: "owner" | "explicit"): void {
    effectFn.active = false;
    effectFn.parent = null;
    if (debugInstrumentationEnabled && source === "owner") {
        Debug.emit("effect:dispose", {
            effect: effectFn,
            owner: (effectFn as any)._owner,
            context: (effectFn as any)._context,
            composable: (effectFn as any)._meta?.composable
        });
    }

    cleanup(effectFn);
    if (effectFn.children?.length) {
        for (const child of effectFn.children) detachTree(child, "owner");
    }
}

function finishDisposal(effectFn: ReactiveEffect): void {
    if (effectFn.cleanups.length) {
        for (const fn of effectFn.cleanups) {
            try {
                fn();
            } catch {
                // A failed user callback must not strand other cleanups or child effects.
            }
        }
        effectFn.cleanups.length = 0;
    }

    if (effectFn.children?.length) finishChildren(effectFn.children);
}

function finishChildren(children: ReactiveEffect[]): void {
    for (const child of children) finishDisposal(child);
    children.length = 0;
}

/**
 * Schedules an effect to run, respecting batching.
 *
 * @param effectFn - The effect to schedule.
 */
export function scheduleEffect(effectFn: ReactiveEffect): void {
    if (effectFn === currentEffect || !effectFn.active) return;

    if (debugInstrumentationEnabled) {
        Debug.emit("effect:schedule", {
            effect: effectFn,
            owner: (effectFn as any)._owner,
            context: (effectFn as any)._context,
            composable: (effectFn as any)._meta?.composable
        });
    }

    if (effectFn.scheduler) {
        effectFn.scheduler();
        return;
    }

    if (shouldBatch()) {
        queueEffect(effectFn);
    } else {
        effectFn();
    }
}

/**
 * Invalidates a dependency snapshot as one synchronous transaction.
 *
 * Computed schedulers still run immediately so dirtiness propagates through
 * the graph before ordinary effects flush. Ordinary effects are deduplicated
 * by the batch queue and still complete before the originating write returns.
 */
export function notifyEffects(effects: ReadonlySet<ReactiveEffect>): void {
    // A single ordinary subscriber has no competing paths to deduplicate.
    // scheduleEffect still honors an outer batch. Schedulers need a transaction.
    if (!debugInstrumentationEnabled && effects.size <= 1) {
        if (effects.size === 0) return;
        const only = effects.values().next().value!;
        if (!only.scheduler) return scheduleEffect(only);
    }

    batch(() => {
        for (const effectFn of Array.from(effects)) {
            if (effectFn.active === false) continue;
            if (effectFn.scheduler) {
                effectFn.scheduler();
            } else {
                scheduleEffect(effectFn);
            }
        }
    });
}
