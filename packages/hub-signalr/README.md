# @terajs/hub-signalr

SignalR transport adapter for Terajs sync hub workflows.

This is a first-party realtime adapter. The `socket.io` and `websockets` packages use the same runtime transport contract and expose the same high-level transport shape.

## Install

```bash
npm install @terajs/hub-signalr @microsoft/signalr
```

## Usage

```ts
import { createSignalRHubTransport } from "@terajs/hub-signalr";
import { invalidateResources, setServerFunctionTransport } from "@terajs/runtime";

const hub = await createSignalRHubTransport({
  url: "https://api.example.com/chat-hub",
  autoConnect: true,
  retryPolicy: "exponential",
  accessTokenFactory: async () => {
    const response = await fetch("/api/realtime/token", { credentials: "include" });
    if (!response.ok) throw new Error("Could not obtain a realtime token.");
    return response.text();
  }
});

const stopInvalidations = hub.subscribe(({ keys }) => {
  void invalidateResources(keys);
});

const stopEvents = hub.subscribeEvents(({ event, payload }) => {
  console.log(event, payload);
});

const stopConnection = hub.subscribeConnection(({ state }) => {
  console.log(state);
});

setServerFunctionTransport(hub);
```

## Transport shape

The original `HubTransport` contract is unchanged: `invoke()`, `connect()`, `disconnect()`, `isConnected()` and `subscribe(listener)`. Subscribers receive only `{ type: "invalidate", keys }` from `terajs:invalidate`.

`createSignalRHubTransport()` returns a `SignalRHubTransport` with three additional methods:

- `subscribeEvents(listener)` receives `terajs:event` messages with an event name, optional version and opaque payload. Use `applicationEvent` to change the wire event name.
- `subscribeConnection(listener)` receives future connection changes, including reconnects. Use `autoConnect: false` and subscribe before calling `connect()` to observe the initial connection.
- `connectionState()` returns the current state: `connected`, `reconnecting` or `disconnected`.

Each subscription returns its own unsubscribe function. Calling one leaves the other subscriptions active.

Use `connectionOptions` for additional SignalR HTTP connection options. `accessTokenFactory` is also available as a top-level option for Azure SignalR negotiation and token renewal. Tera does not interpret application payloads or make them authoritative.

## Diagnostics

The adapter emits structured `hub:*` debug events for DevTools and diagnostics, including connect, disconnect, push, sync-start, sync-complete, and error flows.
