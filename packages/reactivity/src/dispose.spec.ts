/**
 * @file dispose.test.ts
 * @group Reactivity
 * @description
 * Test suite validating the behavior of the `dispose()` function, which
 * terminates reactive effects and executes any registered cleanup
 * callbacks. Ensures that disposed effects no longer respond to state
 * changes and that cleanup functions run exactly once.
 */

import { describe, it, expect } from "vitest";
import { state } from "./state";
import { effect } from "./effect";
import { dispose } from "./dx/dispose";
import { onEffectCleanup } from "./dx/cleanup";
import { batch, signal, watch, watchEffect } from "./index.js";

describe("dispose()", () => {
    it("does not restart a watcher stopped while a notification is queued", () => {
        const source = signal(0);
        const reads: number[] = [];
        const changes: number[] = [];
        const stopEffect = watchEffect(() => reads.push(source()));
        const stopWatch = watch(source, value => changes.push(value));

        batch(() => {
            source.set(1);
            stopEffect();
            stopWatch();
        });
        source.set(2);
        expect(reads).toEqual([0]);
        expect(changes).toEqual([]);
        expect(source._dep.size).toBe(0);
    });

    it("disposes nested work once, even when another cleanup fails", () => {
        const value = signal(0);
        const reads: number[] = [];
        let cleanups = 0;
        const parent = effect(() => {
            onEffectCleanup(() => { throw new Error("failed cleanup"); });
            effect(() => {
                reads.push(value());
                onEffectCleanup(() => { cleanups++; });
            });
        });
        dispose(parent);
        dispose(parent);
        value.set(1);
        expect(reads).toEqual([0]);
        expect(cleanups).toBe(1);
        expect(value._dep.size).toBe(0);
    });

    it("cannot re-enter an effect by writing its source during disposal", () => {
        const source = signal(0);
        const seen: number[] = [];
        const runner = effect(() => {
            seen.push(source());
            onEffectCleanup(() => source.set(1));
        });
        dispose(runner);
        expect(source()).toBe(1);
        expect(seen).toEqual([0]);
    });

    it("detaches the whole tree before running cleanups in registration order", () => {
        const source = signal(0);
        const events: string[] = [];
        const parent = effect(() => {
            onEffectCleanup(() => {
                events.push("parent");
                source.set(1);
            });
            for (const label of ["first", "second"]) {
                effect(() => {
                    events.push(label + ":" + source());
                    onEffectCleanup(() => events.push(label));
                });
            }
        });
        dispose(parent);
        expect(events).toEqual(["first:0", "second:0", "parent", "first", "second"]);
        expect(parent.children).toHaveLength(0);
    });

    it("unlinks independently stopped children without skipping their siblings", () => {
        const source = signal(0);
        const stops: Array<() => void> = [];
        const parent = effect(() => {
            for (let i = 0; i < 3; i++) stops.push(watchEffect(() => source()));
        });
        stops[1]();
        expect(parent.children).toHaveLength(2);
        dispose(parent);
        expect(source._dep.size).toBe(0);
    });

    it("does not leave a subscription when the first run throws before returning a handle", () => {
        const source = signal(0);
        const error = new Error("failed setup");
        let cleanups = 0;
        expect(() => watchEffect(() => {
            source();
            onEffectCleanup(() => { cleanups++; });
            throw error;
        })).toThrow(error);
        expect(source._dep.size).toBe(0);
        expect(cleanups).toBe(1);
        source.set(1);
    });

    it("skips a scheduler canceled by an earlier subscriber in the same notification", () => {
        const source = signal(0);
        let calls = 0;
        const first = effect(() => source(), () => dispose(second));
        const second = effect(() => source(), () => { calls++; });
        first();
        second();
        source.set(1);
        expect(calls).toBe(0);
        dispose(first);
    });


    /**
     * @test Effect Termination
     * @description
     * Ensures that calling `dispose()` on an effect prevents it from
     * re-running when its dependencies change. This is essential for
     * avoiding memory leaks and stopping reactive computations that are
     * no longer needed.
     */
    it("stops an effect from running again", () => {
        const count = state(0);
        let calls = 0;

        const runner = effect(() => {
            calls++;
            count.get();
        });

        // Effect runs once immediately
        expect(calls).toBe(1);

        // Dispose the effect
        dispose(runner);

        // Changing state should NOT trigger the effect again
        count.set(1);
        expect(calls).toBe(1);
    });

    /**
     * @test Cleanup Execution
     * @description
     * Ensures that cleanup functions registered via `onEffectCleanup()` inside
     * an effect are executed when the effect is disposed. This mirrors
     * the behavior of cleanup in component unmounting and dynamic
     * dependency switching.
     */
    it("runs cleanup functions on dispose", () => {
        const count = state(0);
        let cleanupCalls = 0;

        const runner = effect(() => {
            onEffectCleanup(() => cleanupCalls++);
            count.get();
        });

        // Cleanup should not run until disposal
        expect(cleanupCalls).toBe(0);

        dispose(runner);

        // Cleanup should run exactly once
        expect(cleanupCalls).toBe(1);
    });

});
