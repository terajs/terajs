import type { PersistenceAdapter } from "../persistence/types.js";

export type MutationStatus = "pending" | "failed";

/**
 * Persistent mutation record used by the local-first queue.
 *
 * The queue stores retry/backoff metadata so mutation delivery can resume
 * predictably after process restarts.
 */
export interface QueuedMutation {
  id: string;
  /** Storage identity of this edit, independent of the delivery idempotency key. */
  revision?: string;
  idempotencyKey?: string;
  type: string;
  conflictKey?: string;
  payload: unknown;
  createdAt: number;
  attempts: number;
  maxRetries: number;
  nextRetryAt: number;
  status: MutationStatus;
  lastError?: string;
}

/**
 * Optional storage bridge for durable queue persistence.
 */
export interface MutationQueueStorage {
  load(): Promise<QueuedMutation[]>;
  save(mutations: QueuedMutation[]): Promise<void>;
  clear?(): Promise<void>;
  /** Atomically transform the latest queue and return the committed contents. */
  update?(change: (current: QueuedMutation[]) => QueuedMutation[]): Promise<QueuedMutation[]>;
}

/**
 * Adapts a generic persistence adapter into queue-specific durable storage.
 */
export function createMutationQueueStorage(
  adapter: PersistenceAdapter,
  key = "terajs:mutation-queue"
): MutationQueueStorage {
  const storage: MutationQueueStorage = {
    async load() {
      return normalizeMutations(await adapter.getItem<QueuedMutation[]>(key));
    },
    async save(mutations) {
      if (mutations.length === 0) {
        await adapter.removeItem(key);
        return;
      }

      await adapter.setItem(key, mutations);
    },
    async clear() {
      await adapter.removeItem(key);
    }
  };

  if (adapter.updateItem) {
    storage.update = async (change) => {
      const committed = await adapter.updateItem!<QueuedMutation[]>(key, (current) => {
        const next = change(normalizeMutations(current));
        return next.length === 0 ? null : next;
      });
      return committed ?? [];
    };
  }

  return storage;
}

export async function persistQueueChange(
  storage: MutationQueueStorage | undefined,
  snapshot: QueuedMutation[],
  change: (current: QueuedMutation[]) => QueuedMutation[]
): Promise<QueuedMutation[]> {
  if (storage?.update) {
    return storage.update(change);
  }

  const next = change(snapshot);
  if (storage && next !== snapshot) {
    await storage.save(next.map((item) => ({ ...item })));
  }
  return next;
}

// A shared key is not a live subscription. Only hydrate other writers' new work
// on open, never as a side effect of enqueueing or flushing this instance.
export function selectKnownMutations(
  current: QueuedMutation[],
  snapshot: QueuedMutation[]
): QueuedMutation[] {
  const known = new Set(snapshot.map(mutationKey));
  return current.filter((item) => known.has(mutationKey(item)));
}

export function mutationKey(mutation: QueuedMutation): string {
  // Legacy records lack a revision and may reuse an ID across handler types.
  // Payloads can be structured-clone values, so never serialize them for identity.
  const { id, type, revision, createdAt, idempotencyKey, conflictKey } = mutation;
  return revision ?? JSON.stringify([type, id, createdAt, idempotencyKey, conflictKey]);
}

export function normalizeMutations(input: QueuedMutation[] | null): QueuedMutation[] {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .filter((candidate) => typeof candidate?.id === "string" && typeof candidate?.type === "string")
    .map((candidate) => {
      const status: MutationStatus = candidate.status === "failed" ? "failed" : "pending";

      return {
        id: candidate.id,
        ...(typeof candidate.revision === "string" ? { revision: candidate.revision } : {}),
        idempotencyKey: typeof candidate.idempotencyKey === "string" ? candidate.idempotencyKey : undefined,
        type: candidate.type,
        conflictKey: normalizeConflictKey(candidate.conflictKey),
        payload: candidate.payload,
        createdAt: typeof candidate.createdAt === "number" ? candidate.createdAt : Date.now(),
        attempts: typeof candidate.attempts === "number" ? Math.max(0, candidate.attempts) : 0,
        maxRetries: typeof candidate.maxRetries === "number" ? Math.max(0, candidate.maxRetries) : 3,
        nextRetryAt: typeof candidate.nextRetryAt === "number" ? candidate.nextRetryAt : Date.now(),
        status,
        lastError: typeof candidate.lastError === "string" ? candidate.lastError : undefined
      };
    })
    .sort((left, right) => left.createdAt - right.createdAt);
}

export function normalizeConflictKey(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}
