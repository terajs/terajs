import { describe, expect, it, vi } from "vitest";
import { createMemoryPersistenceAdapter } from "../persistence/adapters.js";
import { createLocalFirstProfile } from "../localFirst.js";
import {
  createMutationQueue,
  createMutationQueueStorage,
  type MutationConflictResolver,
  type QueuedMutation
} from "./mutationQueue.js";

function sharedQueue() {
  const adapter = createMemoryPersistenceAdapter();
  const storage = () => createMutationQueueStorage(adapter, "edits");
  const open = (resolveConflict?: MutationConflictResolver) =>
    createMutationQueue({ storage: storage(), now: () => 100, resolveConflict });
  const pending = async () => (await storage().load()).map((item) => item.payload);
  return { open, pending, storage };
}

const edit = (id: string) => ({ id, type: "edit", payload: id });

describe("shared mutation queue persistence", () => {
  it.each([0, 1])("retains independent edits when writer %i flushes first", async (first) => {
    const { open, pending } = sharedQueue();
    const queues = await Promise.all([open(), open()]);
    const sent: unknown[] = [];
    const ids = ["a", "b"];
    await Promise.all(queues.map((queue, index) => {
      queue.register("edit", (payload) => sent.push(payload));
      return queue.enqueue(edit(ids[index]));
    }));

    expect((await pending()).sort()).toEqual(ids);
    await queues[first].flush();
    expect(sent).toEqual([ids[first]]);
    expect(await pending()).toEqual([ids[1 - first]]);
    await queues[1 - first].flush();
    expect(sent).toEqual([ids[first], ids[1 - first]]);
    expect(await pending()).toEqual([]);
  });

  it("does not replay or resurrect an edit that another instance already delivered", async () => {
    const { open, pending } = sharedQueue();
    const writer = await open();
    await writer.enqueue(edit("a"));
    const reader = await open();
    const deliver = vi.fn();
    writer.register("edit", deliver);
    reader.register("edit", deliver);

    await writer.flush();
    expect(await reader.flush()).toMatchObject({ flushed: 0, pending: 0 });
    expect(deliver).toHaveBeenCalledTimes(1);
    await reader.enqueue(edit("b"));
    expect(await pending()).toEqual(["b"]);
  });

  it.each(["merge", "replace"] as const)("keeps a newer %s even with identical delivery keys", async (decision) => {
    const { open, pending } = sharedQueue();
    const writer = await open();
    const other = await open(() => decision);
    const initial = { ...edit("same"), conflictKey: "same" };
    await writer.enqueue(initial);
    writer.register("edit", async () => {
      await other.enqueue({ ...initial, payload: "updated" });
    });

    expect(await writer.flush()).toMatchObject({ flushed: 0 });
    expect(await pending()).toEqual(["updated"]);
    const updated = (await open()).snapshot()[0];
    expect(updated).toMatchObject({ id: "same", idempotencyKey: "same", attempts: 0 });
  });

  it("resolves conflicts against the latest stored edit, not the writer's old snapshot", async () => {
    const { open, pending } = sharedQueue();
    const writer = await open();
    const merger = await open((a, b) => ({ decision: "merge", payload: [a.payload, b.payload] }));
    const ignore = await open(() => "ignore");
    await writer.enqueue({ ...edit("first"), conflictKey: "field" });
    await merger.enqueue({ ...edit("second"), conflictKey: "field" });
    const existing = await ignore.enqueue({ ...edit("third"), conflictKey: "field" });
    expect(existing.payload).toEqual(["first", "second"]);
    const deliver = vi.fn();
    writer.register("edit", deliver);
    await writer.flush();
    expect(deliver).not.toHaveBeenCalled();
    expect(await pending()).toEqual([["first", "second"]]);
  });

  it("keeps the retry committed by another writer while an older response is pending", async () => {
    const { open, storage } = sharedQueue();
    const first = await open();
    await first.enqueue(edit("a"));
    const second = await open();
    second.register("edit", () => { throw new Error("offline"); });
    first.register("edit", () => second.flush());

    expect(await first.flush()).toMatchObject({ flushed: 0, pending: 1 });
    expect(await storage().load()).toMatchObject([
      { payload: "a", attempts: 1, nextRetryAt: 1100, lastError: "offline" }
    ]);
    expect(await first.flush()).toMatchObject({ skipped: 1 });
  });

  it("keeps an unrelated enqueue alongside a terminal failure, and respects an explicit clear", async () => {
    const { open, storage, pending } = sharedQueue();
    const first = await open();
    const second = await open();
    await first.enqueue({ ...edit("a"), maxRetries: 1 });
    first.register("edit", async () => {
      await second.enqueue(edit("b"));
      throw new Error("rejected");
    });

    expect(await first.flush()).toMatchObject({ failed: 1 });
    expect(await storage().load()).toMatchObject([
      { payload: "a", attempts: 1, status: "failed", lastError: "rejected" },
      { payload: "b", attempts: 0, status: "pending" }
    ]);
    await first.clear();
    await second.enqueue(edit("c"));
    expect(await pending()).toEqual(["c"]);
  });

  it("loads pre-revision records and preserves edits added during delivery", async () => {
    const { open, storage, pending } = sharedQueue();
    const legacy: QueuedMutation = {
      ...edit("old"), status: "pending", createdAt: 1, attempts: 0, nextRetryAt: 1, maxRetries: 3
    };
    await storage().save([legacy, { ...legacy, type: "other", payload: "unhandled" }]);
    const writer = await open();
    const other = await open();
    writer.register("edit", () => other.enqueue(edit("new")));

    expect(await writer.flush()).toMatchObject({ flushed: 1, skipped: 1 });
    expect(await pending()).toEqual(["unhandled", "new"]);
  });

  it("rejects a failed atomic commit without falling back to overwriting the queue", async () => {
    const { open, storage, pending } = sharedQueue();
    const bridge = storage();
    const queue = await createMutationQueue({ storage: bridge, now: () => 100 });
    await queue.enqueue(edit("first"));
    await (await open()).enqueue(edit("other"));
    const save = vi.spyOn(bridge, "save");
    const update = vi.spyOn(bridge, "update").mockRejectedValue(new Error("write failed"));
    queue.register("edit", vi.fn());

    await expect(queue.enqueue(edit("new"))).rejects.toThrow("write failed");
    await expect(queue.flush()).rejects.toThrow("write failed");
    expect(queue.state()).toMatchObject({ pending: 1, flushing: false });
    expect(save).not.toHaveBeenCalled();
    expect(await pending()).toEqual(["first", "other"]);
    update.mockRestore();
    await queue.flush();
    expect(await pending()).toEqual(["other"]);
  });

  it("checks profile limits on the combined queue and leaves the committed edit intact", async () => {
    const profile = createLocalFirstProfile({
      storage: { memory: createMemoryPersistenceAdapter() },
      policies: { edits: { storage: "memory", sync: "queued", maxBytes: 600 } }
    });
    const open = () => createMutationQueue({ storage: profile.queueStorage("edits") });
    const [first, second] = await Promise.all([open(), open()]);
    await first.enqueue({ ...edit("a"), payload: "a".repeat(200) });
    await expect(second.enqueue({ ...edit("b"), payload: "b".repeat(200) })).rejects.toThrow("maxBytes");
    expect(second.pendingCount()).toBe(0);
    expect((await open()).snapshot().map((item) => item.id)).toEqual(["a"]);
  });
});
