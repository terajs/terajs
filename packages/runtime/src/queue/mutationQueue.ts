import { Debug } from "@terajs/shared";
import { signal, type Signal } from "@terajs/reactivity";
import {
  mutationKey,
  normalizeConflictKey,
  normalizeMutations,
  persistQueueChange,
  selectKnownMutations,
  type MutationQueueStorage,
  type QueuedMutation
} from "./mutationQueueStorage.js";

export { createMutationQueueStorage } from "./mutationQueueStorage.js";
export type { MutationQueueStorage, MutationStatus, QueuedMutation } from "./mutationQueueStorage.js";

export interface EnqueueMutationInput {
  id?: string;
  idempotencyKey?: string;
  type: string;
  conflictKey?: string;
  payload: unknown;
  maxRetries?: number;
  nextRetryAt?: number;
}

export type MutationConflictDecision = "replace" | "ignore" | "merge";

/**
 * Normalized result returned by conflict resolution strategy hooks.
 */
export interface MutationConflictResolution {
  decision: MutationConflictDecision;
  payload?: unknown;
  maxRetries?: number;
  nextRetryAt?: number;
}

export type MutationConflictResolver = (
  existing: QueuedMutation,
  incoming: QueuedMutation
) => MutationConflictDecision | MutationConflictResolution;

export interface MutationFlushResult {
  /** Number of mutations successfully processed and removed from the queue. */
  flushed: number;
  /** Number of mutations rescheduled for retry with backoff metadata. */
  retried: number;
  /** Number of mutations marked terminally failed after retry exhaustion. */
  failed: number;
  /** Number of mutations skipped for this flush cycle (backoff or missing handler). */
  skipped: number;
  /** Pending mutation count after flush completes. */
  pending: number;
}

export interface MutationRetryPolicy {
  /** Returns true when the mutation should be retried after a failure. */
  shouldRetry(error: unknown, attempts: number, mutation: QueuedMutation): boolean;
  /** Returns the retry backoff delay in milliseconds for the current attempt. */
  nextDelayMs(attempts: number, mutation: QueuedMutation): number;
}

export interface MutationQueueOptions {
  storage?: MutationQueueStorage;
  retryPolicy?: MutationRetryPolicy;
  resolveConflict?: MutationConflictResolver;
  createId?: () => string;
  now?: () => number;
}

export interface MutationHandlerContext {
  id: string;
  idempotencyKey: string;
  type: string;
  attempts: number;
  mutation: Readonly<QueuedMutation>;
}

export type MutationHandler = (
  payload: unknown,
  context: MutationHandlerContext
) => Promise<unknown> | unknown;

export interface MutationQueueSyncState {
  pending: number;
  failed: number;
  flushing: boolean;
  lastFlush?: MutationFlushResult;
}

/**
 * Local-first mutation queue contract.
 */
export interface MutationQueue {
  state: Signal<MutationQueueSyncState>;
  register(type: string, handler: MutationHandler): () => void;
  enqueue(input: EnqueueMutationInput): Promise<QueuedMutation>;
  flush(): Promise<MutationFlushResult>;
  clear(): Promise<void>;
  snapshot(): QueuedMutation[];
  pendingCount(): number;
  failedCount(): number;
}

let fallbackMutationId = 0;

export const defaultMutationRetryPolicy: MutationRetryPolicy = {
  shouldRetry: (_error, attempts, mutation) => attempts < mutation.maxRetries,
  nextDelayMs: (attempts) => Math.min(1_000 * 2 ** Math.max(0, attempts - 1), 30_000)
};

/**
 * Creates a mutation queue with optional durable persistence and conflict hooks.
 *
 * @param options Queue lifecycle options including retry policy, storage, and
 * conflict handling strategy.
 * @returns Mutation queue API for registration, enqueue, flush, and inspection.
 */
export async function createMutationQueue(
  options: MutationQueueOptions = {}
): Promise<MutationQueue> {
  const handlers = new Map<string, MutationHandler>();
  const retryPolicy = options.retryPolicy ?? defaultMutationRetryPolicy;
  const createId = options.createId ?? defaultCreateId;
  const now = options.now ?? (() => Date.now());
  const { storage } = options;
  let items = storage ? normalizeMutations(await storage.load()) : [];
  const state = signal<MutationQueueSyncState>(summarizeQueueState(items, false));
  let flushPromise: Promise<MutationFlushResult> | null = null;
  let operationTail: Promise<void> = Promise.resolve();

  const runOperation = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = operationTail.then(operation);
    operationTail = result.then(() => undefined, () => undefined);
    return result;
  };

  // Without an atomic adapter, local object identity already distinguishes edits.
  const deliveryKey = (item: QueuedMutation) => storage?.update ? mutationKey(item) : item;

  const updateState = (flushing = state().flushing, lastFlush = state().lastFlush) => {
    state.set(summarizeQueueState(items, flushing, lastFlush));
  };

  const performFlush = async (): Promise<MutationFlushResult> => {
    const selection = await runOperation(async () => {
      const eligible = storage?.update ? selectKnownMutations(await storage.load(), items) : items;
      const current = now();
      let skipped = 0;
      updateState(true);
      const deliveries: Array<{ mutation: QueuedMutation; handler: MutationHandler }> = [];

      for (const mutation of eligible) {
        if (mutation.status !== "pending") continue;
        if (mutation.nextRetryAt > current) {
          skipped += 1;
          Debug.emit("queue:skip:backoff", { id: mutation.id, type: mutation.type, attempts: mutation.attempts, nextRetryAt: mutation.nextRetryAt, remainingMs: mutation.nextRetryAt - current, reason: "backoff" });
          continue;
        }
        const handler = handlers.get(mutation.type);
        if (!handler) {
          skipped += 1;
          Debug.emit("queue:skip:missing-handler", { id: mutation.id, type: mutation.type, attempts: mutation.attempts, reason: "missing-handler", handlerCount: handlers.size, missingType: mutation.type });
          continue;
        }
        deliveries.push({ mutation, handler });
      }

      return { current, skipped, deliveries };
    });
    const outcomes = new Map<
      string | QueuedMutation,
      | { mutation: QueuedMutation; success: true }
      | { mutation: QueuedMutation; success: false; error: unknown }
    >();

    try {
      for (const { mutation, handler } of selection.deliveries) {
        try {
          await handler(mutation.payload, {
            id: mutation.id,
            idempotencyKey: mutation.idempotencyKey ?? mutation.id,
            type: mutation.type,
            attempts: mutation.attempts,
            mutation: { ...mutation }
          });
          outcomes.set(deliveryKey(mutation), { mutation, success: true });
        } catch (error) {
          outcomes.set(deliveryKey(mutation), { mutation, success: false, error });
        }
      }

      return await runOperation(async () => {
        let flushed = 0;
        let retried = 0;
        let failed = 0;
        const retryEvents: Array<Record<string, unknown>> = [];
        const failureEvents: Array<Record<string, unknown>> = [];

        // Delivery runs outside the transaction. A replacement, retry or removal
        // committed while the handler was running takes precedence over its reply.
        const committed = await persistQueueChange(storage, items, (current) => {
          const next: QueuedMutation[] = [];
          for (const mutation of current) {
            const outcome = outcomes.get(deliveryKey(mutation));
            if (!outcome || mutation.status !== "pending" || mutation.attempts !== outcome.mutation.attempts) {
              next.push(mutation);
              continue;
            }
            if (outcome.success) {
              flushed += 1;
              continue;
            }

            const updated: QueuedMutation = {
              ...mutation,
              attempts: mutation.attempts + 1,
              lastError: normalizeError(outcome.error)
            };
            if (retryPolicy.shouldRetry(outcome.error, updated.attempts, updated)) {
              const delayMs = Math.max(0, retryPolicy.nextDelayMs(updated.attempts, updated));
              updated.nextRetryAt = selection.current + delayMs;
              retried += 1;
              retryEvents.push({ id: updated.id, type: updated.type, attempts: updated.attempts, nextRetryAt: updated.nextRetryAt, delayMs, reason: "retry", error: updated.lastError });
            } else {
              updated.status = "failed";
              failed += 1;
              failureEvents.push({ id: updated.id, type: updated.type, attempts: updated.attempts, error: updated.lastError });
            }
            next.push(updated);
          }
          return next;
        });

        items = storage?.update ? selectKnownMutations(committed, items) : committed;
        const pending = items.filter((item) => item.status === "pending").length;

        const result = { flushed, retried, failed, skipped: selection.skipped, pending };
        updateState(false, result);
        for (const event of retryEvents) {
          Debug.emit("queue:backoff", event);
          Debug.emit("queue:retry", event);
        }
        for (const event of failureEvents) {
          Debug.emit("queue:fail", event);
        }
        Debug.emit("queue:flush", result);
        if (pending === 0 && (flushed > 0 || failed > 0)) Debug.emit("queue:drained", { flushed, failed });
        return result;
      });
    } finally {
      await runOperation(async () => {
        if (state().flushing) updateState(false);
      });
    }
  };

  return {
    state,
    register(type, handler) {
      handlers.set(type, handler);

      return () => {
        const existing = handlers.get(type);
        if (existing === handler) {
          handlers.delete(type);
        }
      };
    },
    async enqueue(input) {
      return runOperation(async () => {
        const id = input.id ?? createId();
        const mutation: QueuedMutation = {
          id,
          ...(storage?.update ? { revision: defaultCreateId() } : {}),
          idempotencyKey: input.idempotencyKey ?? id,
          type: input.type,
          conflictKey: normalizeConflictKey(input.conflictKey),
          payload: input.payload,
          createdAt: now(),
          attempts: 0,
          maxRetries: Math.max(0, input.maxRetries ?? 3),
          nextRetryAt: input.nextRetryAt ?? now(),
          status: "pending",
          lastError: undefined
        };

        let queued = mutation;
        let decision: MutationConflictDecision | undefined;
        const committed = await persistQueueChange(storage, items, (current) => {
          const conflict = mutation.conflictKey && current.find((item) =>
            item.status === "pending"
            && item.type === mutation.type
            && item.conflictKey === mutation.conflictKey
          );
          if (!conflict) {
            return [...current, mutation].sort((left, right) => left.createdAt - right.createdAt);
          }

          const resolution = resolveMutationConflict(conflict, mutation, options.resolveConflict);
          decision = resolution.decision;
          if (decision === "ignore") {
            queued = conflict;
            return current;
          }

          queued = decision === "merge"
            ? {
              ...conflict,
              ...(storage?.update ? { revision: mutation.revision } : {}),
              payload: resolution.payload ?? mutation.payload,
              maxRetries: resolution.maxRetries ?? Math.max(conflict.maxRetries, mutation.maxRetries),
              nextRetryAt: resolution.nextRetryAt ?? Math.min(conflict.nextRetryAt, mutation.nextRetryAt),
              lastError: undefined
            }
            : { ...mutation, id: conflict.id, createdAt: conflict.createdAt };
          return current.map((item) => item === conflict ? queued : item);
        });

        items = storage?.update ? selectKnownMutations(committed, [...items, queued]) : committed;
        updateState();
        const pending = state().pending;
        if (decision) {
          Debug.emit("queue:conflict", {
            type: queued.type,
            id: queued.id,
            conflictKey: queued.conflictKey,
            decision,
            ...(decision === "ignore" ? {} : { pending })
          });
        } else {
          Debug.emit("queue:enqueue", { id: queued.id, type: queued.type, pending });
        }
        return { ...queued };
      });
    },
    flush() {
      if (!flushPromise) {
        flushPromise = performFlush().finally(() => {
          flushPromise = null;
        });
      }
      return flushPromise;
    },
    async clear() {
      return runOperation(async () => {
        if (storage?.clear) {
          await storage.clear();
        } else {
          await persistQueueChange(storage, items, () => []);
        }
        items = [];
        updateState();
      });
    },
    snapshot() {
      return items.map((item) => ({ ...item }));
    },
    pendingCount() {
      return items.filter((item) => item.status === "pending").length;
    },
    failedCount() {
      return items.filter((item) => item.status === "failed" && item.lastError !== undefined).length;
    }
  };
}

function summarizeQueueState(
  items: QueuedMutation[],
  flushing: boolean,
  lastFlush?: MutationFlushResult
): MutationQueueSyncState {
  return {
    pending: items.filter((item) => item.status === "pending").length,
    failed: items.filter((item) => item.status === "failed" && item.lastError !== undefined).length,
    flushing,
    lastFlush
  };
}

function resolveMutationConflict(
  existing: QueuedMutation,
  incoming: QueuedMutation,
  resolver: MutationConflictResolver | undefined
): MutationConflictResolution {
  if (!resolver) {
    return { decision: "replace" };
  }

  const resolved = resolver(existing, incoming);
  if (typeof resolved === "string") {
    return { decision: resolved };
  }

  return resolved;
}

function defaultCreateId(): string {
  if (typeof globalThis === "object" && globalThis && "crypto" in globalThis) {
    const cryptoLike = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (cryptoLike?.randomUUID) {
      return cryptoLike.randomUUID();
    }
  }

  fallbackMutationId += 1;
  // Independent writers may have the same clock and counter without randomUUID.
  return `mutation-${Date.now()}-${fallbackMutationId}-${Math.random().toString(36).slice(2)}`;
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  return "Unknown mutation error";
}
