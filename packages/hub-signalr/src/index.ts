import {
  invalidateResources,
  type ServerFunctionCall,
  type ServerFunctionTransport
} from "@terajs/runtime";
import { Debug } from "@terajs/shared";

export type HubRetryPolicy = "none" | "exponential";

export interface HubInvalidationMessage {
  type: "invalidate";
  keys: string[];
}

export type HubConnectionState = "connected" | "reconnecting" | "disconnected";

export interface HubConnectionMessage {
  type: "connection";
  state: HubConnectionState;
  connectionId?: string;
  reason?: string;
}

export interface HubApplicationMessage {
  type: "event";
  event: string;
  payload: unknown;
  version?: number;
}

export type HubMessage = HubInvalidationMessage;
export type HubMessageListener = (message: HubMessage) => void;

export interface HubTransport extends ServerFunctionTransport {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  subscribe(listener: HubMessageListener): () => void;
}

export interface SignalRHubTransport extends HubTransport {
  connectionState(): HubConnectionState;
  subscribeEvents(listener: (message: HubApplicationMessage) => void): () => void;
  subscribeConnection(listener: (message: HubConnectionMessage) => void): () => void;
}

export interface SignalRHttpConnectionOptions {
  accessTokenFactory?: () => string | Promise<string>;
  headers?: Record<string, string>;
  transport?: unknown;
  skipNegotiation?: boolean;
  withCredentials?: boolean;
}

interface SignalRHubConnectionLike {
  start(): Promise<void>;
  stop(): Promise<void>;
  invoke(method: string, ...args: unknown[]): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
  onclose(listener: (error?: unknown) => void): void;
  onreconnecting?(listener: (error?: unknown) => void): void;
  onreconnected?(listener: (connectionId?: string) => void): void;
}

interface SignalRHubConnectionBuilderLike {
  withUrl(url: string, options?: SignalRHttpConnectionOptions): SignalRHubConnectionBuilderLike;
  withAutomaticReconnect?(retryDelays?: number[]): SignalRHubConnectionBuilderLike;
  build(): SignalRHubConnectionLike;
}

export interface SignalRModuleLike {
  HubConnectionBuilder: new () => SignalRHubConnectionBuilderLike;
}

export interface SignalRHubTransportOptions {
  url: string;
  autoConnect?: boolean;
  retryPolicy?: HubRetryPolicy;
  invokeMethod?: string;
  invalidationEvent?: string;
  applicationEvent?: string;
  accessTokenFactory?: () => string | Promise<string>;
  connectionOptions?: SignalRHttpConnectionOptions;
  signalR?: SignalRModuleLike;
}

function createNotifications<T extends HubApplicationMessage | HubConnectionMessage>(url: string) {
  const listeners = new Set<(message: T) => void>();
  return {
    subscribe(listener: (message: T) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(message: T) {
      for (const listener of listeners) {
        try {
          listener(message);
        } catch {
          // An observer must not turn a successful connection into a failed one.
          Debug.emit("hub:error", {
            transport: "signalr",
            url,
            message: `SignalR ${message.type} listener failed.`
          });
        }
      }
    }
  };
}

function normalizeApplicationMessage(
  eventOrEnvelope: unknown,
  payload: unknown
): HubApplicationMessage | null {
  if (typeof eventOrEnvelope === "string" && eventOrEnvelope.trim().length > 0) {
    return {
      type: "event",
      event: eventOrEnvelope.trim(),
      payload
    };
  }

  if (!eventOrEnvelope || typeof eventOrEnvelope !== "object") {
    return null;
  }

  const envelope = eventOrEnvelope as Record<string, unknown>;
  if (typeof envelope.event !== "string" || envelope.event.trim().length === 0) {
    return null;
  }

  return {
    type: "event",
    event: envelope.event.trim(),
    payload: envelope.payload,
    ...(Number.isFinite(Number(envelope.version))
      ? { version: Number(envelope.version) }
      : {})
  };
}

function normalizeInvalidationKeys(payload: unknown): string[] {
  if (Array.isArray(payload)) {
    return payload.filter((key): key is string => typeof key === "string" && key.length > 0);
  }

  if (typeof payload === "string" && payload.length > 0) {
    return [payload];
  }

  if (payload && typeof payload === "object") {
    const objectPayload = payload as Record<string, unknown>;
    const keys = objectPayload.keys;
    if (Array.isArray(keys)) {
      return keys.filter((key): key is string => typeof key === "string" && key.length > 0);
    }
  }

  return [];
}

function normalizeInvocationResult(payload: unknown): {
  result: unknown;
  invalidated: string[];
} {
  if (!payload || typeof payload !== "object") {
    return {
      result: payload,
      invalidated: []
    };
  }

  const response = payload as {
    ok?: boolean;
    result?: unknown;
    invalidated?: unknown;
    error?: { message?: unknown };
  };

  if (response.ok === false) {
    const message = typeof response.error?.message === "string"
      ? response.error.message
      : "SignalR server function invocation failed.";
    throw new Error(message);
  }

  const invalidated = normalizeInvalidationKeys(response.invalidated);
  if (response.ok === true || "result" in response) {
    return {
      result: response.result,
      invalidated
    };
  }

  return {
    result: payload,
    invalidated
  };
}

function getDisconnectReason(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return "connection closed";
}

function resolveRetryDelays(policy: HubRetryPolicy): number[] {
  if (policy === "none") {
    return [];
  }

  return [0, 1000, 2000, 5000, 10000];
}

async function loadSignalRModule(): Promise<SignalRModuleLike> {
  const dynamicImport = new Function("specifier", "return import(specifier);") as (
    specifier: string
  ) => Promise<unknown>;

  try {
    const module = await dynamicImport("@microsoft/signalr");
    if (module && typeof module === "object" && "HubConnectionBuilder" in module) {
      return module as SignalRModuleLike;
    }

    throw new Error("SignalR module is missing HubConnectionBuilder.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown SignalR module load error.";
    throw new Error(
      `Failed to load @microsoft/signalr (${message}). Install it in your app to use sync.hub type \"signalr\".`
    );
  }
}

export async function createSignalRHubTransport(
  options: SignalRHubTransportOptions
): Promise<SignalRHubTransport> {
  const url = options.url.trim();
  if (!url) {
    throw new Error("SignalR hub transport requires a non-empty url.");
  }

  const retryPolicy = options.retryPolicy ?? "exponential";
  const invokeMethod = options.invokeMethod ?? "InvokeServerFunction";
  const invalidationEvent = options.invalidationEvent ?? "terajs:invalidate";
  const applicationEvent = options.applicationEvent ?? "terajs:event";
  const signalR = options.signalR ?? await loadSignalRModule();
  const connectionOptions = {
    ...options.connectionOptions,
    ...(options.accessTokenFactory ? { accessTokenFactory: options.accessTokenFactory } : {})
  };
  const hasConnectionOptions = Object.keys(connectionOptions).length > 0;
  const connectionBuilder = new signalR.HubConnectionBuilder();
  const builder = hasConnectionOptions
    ? connectionBuilder.withUrl(url, connectionOptions)
    : connectionBuilder.withUrl(url);

  if (retryPolicy === "exponential" && typeof builder.withAutomaticReconnect === "function") {
    builder.withAutomaticReconnect(resolveRetryDelays(retryPolicy));
  }

  const connection = builder.build();
  const listeners = new Set<HubMessageListener>();
  const events = createNotifications<HubApplicationMessage>(url);
  const connections = createNotifications<HubConnectionMessage>(url);
  let state: HubConnectionState = "disconnected";

  const updateConnectionState = (
    nextState: HubConnectionState,
    details: { connectionId?: string; reason?: string } = {}
  ): boolean => {
    if (state === nextState) {
      return false;
    }

    state = nextState;
    connections.publish({
      type: "connection",
      state: nextState,
      ...details
    });
    return true;
  };

  connection.onclose((error) => {
    const reason = getDisconnectReason(error);
    if (updateConnectionState("disconnected", { reason })) {
      Debug.emit("hub:disconnect", { transport: "signalr", url, reason });
    }
  });

  connection.onreconnecting?.((error) => {
    const reason = getDisconnectReason(error);
    if (updateConnectionState("reconnecting", { reason })) {
      Debug.emit("hub:disconnect", { transport: "signalr", url, reason, reconnecting: true });
    }
  });

  connection.onreconnected?.((connectionId) => {
    if (updateConnectionState("connected", connectionId ? { connectionId } : {})) {
      Debug.emit("hub:connect", { transport: "signalr", url, connectionId, reconnected: true });
    }
  });

  connection.on(invalidationEvent, (payload: unknown) => {
    const keys = normalizeInvalidationKeys(payload);
    if (keys.length === 0) {
      return;
    }

    Debug.emit("hub:push:received", {
      transport: "signalr",
      url,
      type: "invalidate",
      keys
    });

    for (const listener of listeners) {
      listener({ type: "invalidate", keys });
    }
  });

  connection.on(applicationEvent, (eventOrEnvelope: unknown, payload: unknown) => {
    const message = normalizeApplicationMessage(eventOrEnvelope, payload);
    if (!message) {
      return;
    }

    Debug.emit("hub:push:received", {
      transport: "signalr",
      url,
      type: "event",
      event: message.event,
      version: message.version
    });
    events.publish(message);
  });

  const transport: SignalRHubTransport = {
    async connect() {
      if (state !== "disconnected") {
        return;
      }

      try {
        await connection.start();
        updateConnectionState("connected");
        Debug.emit("hub:connect", {
          transport: "signalr",
          url,
          retryPolicy
        });
      } catch (error) {
        Debug.emit("hub:error", {
          transport: "signalr",
          url,
          message: error instanceof Error ? error.message : "Failed to connect signalr hub."
        });
        throw error;
      }
    },
    async disconnect() {
      if (state === "disconnected") {
        return;
      }

      await connection.stop();
      if (updateConnectionState("disconnected", { reason: "manual" })) {
        Debug.emit("hub:disconnect", { transport: "signalr", url, reason: "manual" });
      }
    },
    isConnected() {
      return state === "connected";
    },
    connectionState() {
      return state;
    },
    subscribeEvents: events.subscribe,
    subscribeConnection: connections.subscribe,
    subscribe(listener: HubMessageListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async invoke(call: ServerFunctionCall): Promise<unknown> {
      if (state === "disconnected") {
        await transport.connect();
      }

      Debug.emit("hub:sync:start", {
        transport: "signalr",
        url,
        call: call.id
      });

      try {
        const rawResponse = await connection.invoke(invokeMethod, call);
        const normalized = normalizeInvocationResult(rawResponse);

        if (normalized.invalidated.length > 0) {
          await invalidateResources(normalized.invalidated);
        }

        Debug.emit("hub:sync:complete", {
          transport: "signalr",
          url,
          call: call.id,
          invalidated: normalized.invalidated.length
        });

        return normalized.result;
      } catch (error) {
        Debug.emit("hub:error", {
          transport: "signalr",
          url,
          call: call.id,
          message: error instanceof Error ? error.message : "SignalR invoke failed"
        });
        throw error;
      }
    }
  };

  if (options.autoConnect !== false) {
    await transport.connect();
  }

  return transport;
}
