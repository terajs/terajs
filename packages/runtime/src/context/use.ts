import { Debug, getCurrentContext, type ComponentContext } from "@terajs/shared";

declare const providedValueType: unique symbol;

export type ProvidingComponent<Provided, Props = any, Output = any> =
  ((props?: Props) => Output) & {
    readonly [providedValueType]: Provided;
  };

export type ProvidedBy<Component> = Component extends ProvidingComponent<infer Provided, any, any>
  ? Provided
  : unknown;

export function use<Component extends ProvidingComponent<any, any, any>>(
  provider: Component
): ProvidedBy<Component>;
export function use<T>(provider: Function): T;
export function use(provider: Function): unknown {
  const consumer = getCurrentContext();
  let owner = consumer?.parent;
  while (owner) {
    if (owner.component === provider && owner.providedScope) {
      emitUseDebug(provider, consumer, owner);
      return owner.providedScope.value;
    }
    owner = owner.parent;
  }

  emitUseDebug(provider, consumer, null);
  throw new Error(
    `Terajs use(): no ancestor <${describeComponent(provider)}> provides a scope. ` +
      "Call provide(value) during that component's setup."
  );
}

function describeComponent(component: Function): string {
  return component.name || "AnonymousComponent";
}

function emitUseDebug(provider: Function, consumer: ComponentContext | null, owner: ComponentContext | null): void {
  if (process.env.NODE_ENV !== "production") {
    Debug.emit("component:context:use", {
      provider: describeComponent(provider),
      consumer: consumer?.name ?? "Unknown",
      owner: owner?.name,
      found: owner !== null
    });
  }
}
