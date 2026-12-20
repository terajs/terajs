import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { registerResourceInvalidation } from "@terajs/runtime";
import { Debug } from "@terajs/shared";
import {
  createSignalRHubTransport,
  type HubInvalidationMessage,
  type HubMessage,
  type HubTransport,
  type SignalRModuleLike
} from "./index";

function createSignalRTestHarness(invokeResult: unknown = { ok: true, result: "ok" }) {
  const eventHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  let closeHandler: ((error?: unknown) => void) | undefined;
  let reconnectingHandler: ((error?: unknown) => void) | undefined;
  let reconnectedHandler: ((connectionId?: string) => void) | undefined;

  const connection = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    invoke: vi.fn(async () => invokeResult),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const handlers = eventHandlers.get(event) ?? [];
      handlers.push(listener);
      eventHandlers.set(event, handlers);
    }),
    onclose: vi.fn((listener: (error?: unknown) => void) => {
      closeHandler = listener;
    }),
    onreconnecting: vi.fn((listener: (error?: unknown) => void) => {
      reconnectingHandler = listener;
    }),
    onreconnected: vi.fn((listener: (connectionId?: string) => void) => {
      reconnectedHandler = listener;
    })
  };

  const withUrl = vi.fn((_url: string, _options?: unknown) => builderApi);
  const withAutomaticReconnect = vi.fn((_retryDelays?: number[]) => builderApi);
  const build = vi.fn(() => connection);

  const builderApi = {
    withUrl,
    withAutomaticReconnect,
    build
  };

  class FakeHubConnectionBuilder {
    withUrl(url: string, options?: unknown) {
      if (options === undefined) {
        withUrl(url);
      } else {
        withUrl(url, options);
      }
      return this;
    }

    withAutomaticReconnect(retryDelays?: number[]) {
      withAutomaticReconnect(retryDelays);
      return this;
    }

    build() {
      return build();
    }
  }

  const module: SignalRModuleLike = {
    HubConnectionBuilder: FakeHubConnectionBuilder
  };

  return {
    module,
    connection,
    withUrl,
    withAutomaticReconnect,
    emit(event: string, ...args: unknown[]) {
      const handlers = eventHandlers.get(event) ?? [];
      for (const handler of handlers) {
        handler(...args);
      }
    },
    close(error?: unknown) {
      closeHandler?.(error);
    },
    reconnecting(error?: unknown) {
      reconnectingHandler?.(error);
    },
    reconnected(connectionId?: string) {
      reconnectedHandler?.(connectionId);
    }
  };
}

describe("createSignalRHubTransport", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("connects immediately by default and emits hub:connect", async () => {
    const harness = createSignalRTestHarness();
    const debugSpy = vi.spyOn(Debug, "emit");

    const transport = await createSignalRHubTransport({
      url: "https://api.example.com/chat-hub",
      signalR: harness.module
    });

    expect(harness.withUrl).toHaveBeenCalledWith("https://api.example.com/chat-hub");
    expect(harness.connection.start).toHaveBeenCalledTimes(1);
    expect(transport.isConnected()).toBe(true);
    expect(debugSpy).toHaveBeenCalledWith(
      "hub:connect",
      expect.objectContaining({ transport: "signalr" })
    );
  });

  it("invokes server calls and applies invalidation keys from invocation response", async () => {
    const harness = createSignalRTestHarness({
      ok: true,
      result: "saved",
      invalidated: ["chat:messages"]
    });

    const invalidationSpy = vi.fn(async () => undefined);
    const cleanup = registerResourceInvalidation("chat:messages", invalidationSpy);

    try {
      const transport = await createSignalRHubTransport({
        url: "https://api.example.com/chat-hub",
        signalR: harness.module
      });

      const result = await transport.invoke({
        id: "saveMessage",
        args: ["hello"]
      });

      expect(result).toBe("saved");
      expect(harness.connection.invoke).toHaveBeenCalledWith("InvokeServerFunction", {
        id: "saveMessage",
        args: ["hello"]
      });
      expect(invalidationSpy).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("publishes invalidation push events to subscribers", async () => {
    const harness = createSignalRTestHarness();
    const debugSpy = vi.spyOn(Debug, "emit");

    const transport = await createSignalRHubTransport({
      url: "https://api.example.com/chat-hub",
      autoConnect: false,
      signalR: harness.module
    });

    const listener = vi.fn();
    const unsubscribe = transport.subscribe(listener);

    harness.emit("terajs:invalidate", { keys: ["chat:messages"] });

    expect(listener).toHaveBeenCalledWith({
      type: "invalidate",
      keys: ["chat:messages"]
    });
    expect(debugSpy).toHaveBeenCalledWith(
      "hub:push:received",
      expect.objectContaining({ type: "invalidate" })
    );

    unsubscribe();
  });

  it("keeps the original transport contract and delivers only invalidations to subscribe", async () => {
    const harness = createSignalRTestHarness();
    const hub = await createSignalRHubTransport({
      url: "https://api.example.com/realtime",
      autoConnect: false,
      signalR: harness.module
    });
    expectTypeOf<HubMessage>().toEqualTypeOf<HubInvalidationMessage>();
    const legacy: HubTransport = {
      connect: hub.connect,
      disconnect: hub.disconnect,
      isConnected: hub.isConnected,
      subscribe: hub.subscribe,
      invoke: hub.invoke
    };
    const keys: string[] = [];
    const unsubscribe = legacy.subscribe((message) => keys.push(...message.keys));

    await legacy.connect();
    harness.emit("terajs:event", "record.changed", { revision: 1 });
    harness.reconnecting(new Error("offline"));
    harness.reconnected("second");
    harness.emit("terajs:invalidate", ["records"]);
    await legacy.disconnect();
    unsubscribe();
    harness.emit("terajs:invalidate", "ignored");
    expect(keys).toEqual(["records"]);
  });

  it("passes access tokens and connection options to SignalR", async () => {
    const harness = createSignalRTestHarness();
    const accessTokenFactory = vi.fn(async () => "azure-client-token");

    await createSignalRHubTransport({
      url: "https://api.example.com/realtime",
      accessTokenFactory,
      connectionOptions: {
        headers: { "x-client": "test-client" },
        withCredentials: false
      },
      signalR: harness.module
    });

    expect(harness.withUrl).toHaveBeenCalledWith(
      "https://api.example.com/realtime",
      {
        accessTokenFactory,
        headers: { "x-client": "test-client" },
        withCredentials: false
      }
    );
  });

  it("keeps application events and connection updates independent and optional", async () => {
    const harness = createSignalRTestHarness();
    const transport = await createSignalRHubTransport({
      url: "https://api.example.com/realtime",
      autoConnect: false,
      signalR: harness.module
    });
    const events = vi.fn();
    const connections = vi.fn();
    const stopEvents = transport.subscribeEvents(events);
    const stopConnection = transport.subscribeConnection(connections);
    expect(transport.connectionState()).toBe("disconnected");
    await transport.connect();
    const payload = { revision: 12 };
    harness.emit("terajs:invalidate", ["records"]);
    harness.emit("terajs:event", { event: "record.changed", version: 4, payload });
    harness.emit("terajs:event", "record.removed", payload);
    harness.emit("terajs:event", { event: " ", payload });
    stopEvents();
    harness.emit("terajs:event", "ignored", payload);
    await transport.disconnect();
    stopConnection();
    await transport.connect();

    expect(events.mock.calls).toEqual([
      [{ type: "event", event: "record.changed", version: 4, payload }],
      [{ type: "event", event: "record.removed", payload }]
    ]);
    expect(connections.mock.calls).toEqual([
      [{ type: "connection", state: "connected" }],
      [{ type: "connection", state: "disconnected", reason: "manual" }]
    ]);
  });

  it("tracks reconnect lifecycle and allows disconnect while reconnecting", async () => {
    const harness = createSignalRTestHarness();
    const transport = await createSignalRHubTransport({
      url: "https://api.example.com/realtime",
      signalR: harness.module
    });
    const listener = vi.fn();
    transport.subscribeConnection(listener);

    harness.reconnecting(new Error("network unavailable"));
    expect(transport.isConnected()).toBe(false);
    expect(transport.connectionState()).toBe("reconnecting");
    expect(listener).toHaveBeenCalledWith({
      type: "connection",
      state: "reconnecting",
      reason: "network unavailable"
    });

    harness.reconnected("connection-2");
    expect(transport.isConnected()).toBe(true);
    expect(listener).toHaveBeenCalledWith({
      type: "connection",
      state: "connected",
      connectionId: "connection-2"
    });

    harness.reconnecting();
    await transport.disconnect();
    expect(harness.connection.stop).toHaveBeenCalledTimes(1);
    expect(transport.connectionState()).toBe("disconnected");
  });

  it("keeps a failed observer from rejecting a connection or blocking other listeners", async () => {
    const harness = createSignalRTestHarness();
    const transport = await createSignalRHubTransport({
      url: "https://api.example.com/realtime",
      autoConnect: false,
      signalR: harness.module
    });
    const debug = vi.spyOn(Debug, "emit");
    const listener = vi.fn();
    transport.subscribeConnection(() => { throw new Error("observer failed"); });
    transport.subscribeConnection(listener);

    await transport.connect();
    expect(transport.isConnected()).toBe(true);
    expect(listener).toHaveBeenCalledWith({ type: "connection", state: "connected" });
    expect(debug).toHaveBeenCalledWith("hub:error", expect.objectContaining({
      message: "SignalR connection listener failed."
    }));
  });

  it("fails when url is missing", async () => {
    const harness = createSignalRTestHarness();

    await expect(
      createSignalRHubTransport({
        url: "",
        signalR: harness.module
      })
    ).rejects.toThrow("SignalR hub transport requires a non-empty url.");
  });

  it("emits hub:disconnect when connection closes", async () => {
    const harness = createSignalRTestHarness();
    const debugSpy = vi.spyOn(Debug, "emit");

    await createSignalRHubTransport({
      url: "https://api.example.com/chat-hub",
      signalR: harness.module
    });

    harness.close(new Error("network"));

    expect(debugSpy).toHaveBeenCalledWith(
      "hub:disconnect",
      expect.objectContaining({ reason: "network" })
    );
  });
});
