# @terajs/runtime

Runtime contracts for Terajs components, lifecycle, context, async data, validation, server functions, and local-first queues.

Most application code reaches these APIs through `@terajs/app`, but this package is the right direct dependency for adapters, renderers, libraries, and lower-level framework work.

## Install

```bash
npm install @terajs/runtime
```

## Core areas

- component helpers: `component`, `onCleanup`
- lifecycle hooks: `onMounted`, `onUpdated`, `onUnmounted`
- component scopes and dependency injection: `provide`, `use`, `inject`
- async data: `createAction`, `createResource`
- local-first queues: `createMutationQueue`, `createMutationQueueStorage`, `defaultMutationRetryPolicy`
- local-first storage policy: `createLocalFirstProfile`, `createIndexedDBPersistenceAdapter`, `createOPFSBucket`
- invalidation and validation: `invalidateResources`, `registerResourceInvalidation`, `createSchemaValidator`
- server-function transport: `server`, `executeServerFunction`, `setServerFunctionTransport`, `createFetchServerFunctionTransport`
- primitives: `Portal`, `Suspense`

## Component scopes

Use props for direct parent-to-child input. For state and actions needed by deep descendants,
provide one component-owned scope and resolve it by the provider component's identity:

```ts
interface WorkspaceScope {
  activeStep: Signal<string>;
  navigate(step: string): void;
}

const WorkspaceShell = component<WorkspaceProps, WorkspaceScope>(
  { name: "WorkspaceShell" },
  (props) => {
    const activeStep = signal("connect");
    provide({
      activeStep,
      navigate(step) {
        activeStep.set(step);
        props.router.navigate(`/workspace/${step}`);
      }
    });

    return () => renderWorkspace();
  }
);

const WorkspaceAction = component({ name: "WorkspaceAction" }, () => {
  const workspace = use(WorkspaceShell);
  return () => renderAction(workspace.activeStep(), workspace.navigate);
});
```

Lookup uses the component function identity, not its display name. Nested instances resolve the
nearest matching provider, sibling roots remain isolated, and duplicate automatic scopes in one
component fail closed. `use()` throws when the matching ancestor is absent so missing ownership
cannot silently degrade into partially initialized UI.

For imported `.tera` components whose generated declaration does not yet expose a scope type,
use the explicit TypeScript form `use<WorkspaceScope>(WorkspaceShell)`. Explicit keyed
`provide(key, value)` and `inject(key)` remain available for library contexts whose provider is
not one specific component.

## Queue-aware action example

```ts
import { createAction, createMutationQueue } from "@terajs/runtime";

const queue = await createMutationQueue();

const saveProfile = createAction(async (payload: { name: string }) => {
	return payload.name;
});

await saveProfile.runQueued(
	{
		queue,
		type: "profile:save",
		conflictKey: "current-user"
	},
	{ name: "Ada" }
);
```

## Adaptive local-first storage

Tera provides local-first contracts and adapters, but applications own the storage policy. Use profiles to map data classes to the right persistence layer instead of forcing every workflow through `localStorage`.

```ts
import {
	createIndexedDBPersistenceAdapter,
	createLocalFirstProfile,
	createOPFSBucket,
	localStorageAdapter
} from "@terajs/runtime";

const durableStorage = createIndexedDBPersistenceAdapter({
	databaseName: "app-local-first"
});

const localFirst = createLocalFirstProfile({
	storage: {
		ui: localStorageAdapter,
		queue: durableStorage
	},
	buckets: {
		uploads: createOPFSBucket({
			directory: "app-uploads",
			manifestAdapter: durableStorage,
			manifestKey: "app-upload-manifest"
		})
	},
	policies: {
		uiState: { storage: "ui", sensitivity: "low" },
		decisions: { storage: "queue", sensitivity: "business", durability: "durable", sync: "queued" },
		uploads: { bucket: "uploads", sensitivity: "financial", durability: "durable", sync: "queued" },
		credentials: { local: false, sensitivity: "secret" }
	}
});
```

Profiles fail closed for unsafe combinations, such as secret or financial data being assigned to `localStorage`. OPFS requires a durable adapter with atomic `updateItem()` support so file manifests remain recoverable and concurrent writers cannot lose entries. The built-in IndexedDB adapter provides that capability. Queues should store intents and manifests; larger file bytes should live in an app-selected bucket such as OPFS or a custom adapter.

For a queue shared by tabs, use `profile.queueStorage()` with IndexedDB or another adapter with atomic `updateItem()`. Each instance keeps its own view; reopen the queue to load edits added by other writers. A flush preserves unrelated edits and newer versions of in-flight work. This protects stored changes, not exclusive delivery: if two instances already loaded the same edit they can both start its handler. Use the handler's `idempotencyKey` for retry-safe delivery. Adapters without atomic updates require one writer per key.

## Server-function transport example

```ts
import {
	setServerFunctionTransport,
	type ServerFunctionCall,
	type ServerFunctionTransport
} from "@terajs/runtime";

const transport: ServerFunctionTransport = {
	async invoke(call: ServerFunctionCall) {
		return invokeOverSocket(call);
	}
};

setServerFunctionTransport(transport);
```

If you want first-party adapters instead of a custom transport, use `@terajs/hub-signalr`, `@terajs/hub-socketio`, or `@terajs/hub-websockets`.

## DevTools integration

The runtime is designed to be inspectable. Queue state, route invalidation, server transport activity, and related debug events can feed the DevTools overlay without application-specific glue.

For best realtime diagnostics, adapters should emit structured `hub:*` debug events through the app's debug/event pipeline, such as:

- `hub:connect`
- `hub:disconnect`
- `hub:error`
- `hub:push:received`
- `hub:sync:start`
- `hub:sync:complete`

## Notes

- Browser-specific behavior belongs in renderer packages, not here.
- App-facing docs should generally point new users at `@terajs/app`.
- `API_REFERENCE.md` at the repository root remains the canonical source for the shipped runtime surface.

