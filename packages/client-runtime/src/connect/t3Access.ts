import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ConnectCatalogStore } from "./catalogStore.ts";
import { officialSettings } from "./providerCatalog.ts";

/** Runtime enablement of the one official connection adapter. Clerk owns sign-in/out. */
export class T3ConnectAccess extends Context.Service<
  T3ConnectAccess,
  SubscriptionRef.SubscriptionRef<{ readonly enabled: boolean; readonly generation: number }>
>()("@t3tools/client-runtime/connect/t3Access/T3ConnectAccess") {}
export const layer = Layer.effect(
  T3ConnectAccess,
  Effect.gen(function* () {
    const catalog = yield* Effect.serviceOption(ConnectCatalogStore);
    const enabled = Option.isSome(catalog) ? yield* officialSettings(catalog.value).enabled : true;
    return yield* SubscriptionRef.make<{ readonly enabled: boolean; readonly generation: number }>({
      enabled,
      generation: 0,
    });
  }),
);
