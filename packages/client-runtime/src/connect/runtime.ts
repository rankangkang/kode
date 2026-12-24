import type { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { ConnectCatalogStore } from "./catalogStore.ts";
import type { ConnectInstanceView } from "./directory.ts";
import { makeKodeRuntime } from "./kodeRuntime.ts";
import { makeOfficialRuntime } from "./officialRuntime.ts";
import { kodeSessionStore, officialSettings } from "./providerCatalog.ts";

export type {
  ConnectDirectoryConflict,
  ConnectDirectoryView,
  ConnectInstanceView,
  ConnectPendingSelection,
} from "./directory.ts";
export {
  matchesKodeConnectServiceBinding,
  presentKodeConnectHostAccess,
  presentKodeConnectTunnelCaRecovery,
  type KodeConnectHostAccessPresentation,
  type KodeConnectHostAccessTone,
  type KodeConnectHostBindingChannel,
  type KodeConnectHostChannelPresentation,
  type KodeConnectHostRouteChannel,
  type KodeConnectTunnelCaRecovery,
} from "./hostAccess.ts";

export const make = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry;
  const catalog = Option.getOrUndefined(yield* Effect.serviceOption(ConnectCatalogStore));
  const official = yield* makeOfficialRuntime(catalog && officialSettings(catalog));
  const kode = yield* makeKodeRuntime(catalog && kodeSessionStore(catalog));

  const snapshot = Effect.fn("ConnectRuntime.snapshot")(function* () {
    const saved = yield* SubscriptionRef.get(registry.entries);
    const t3 = yield* official.snapshot(saved);
    const instances = yield* kode.snapshot(saved);
    return t3 ? [t3, ...instances] : instances;
  });
  const sources = [
    ...official.changes,
    ...kode.changes,
    SubscriptionRef.changes(registry.entries).pipe(Stream.map(() => undefined)),
  ];
  const changes = Stream.mergeAll(sources, { concurrency: sources.length }).pipe(
    Stream.mapEffect(() => snapshot()),
    Stream.changesWith((left: ReadonlyArray<ConnectInstanceView>, right) =>
      Equal.equals(left, right),
    ),
  );

  const select = Effect.fn("ConnectRuntime.select")(function* (
    input:
      | {
          readonly providerId: "t3";
          readonly environmentId: EnvironmentId;
        }
      | {
          readonly providerId: "kode-connect";
          readonly instanceId: string;
          readonly environmentId: EnvironmentId;
        },
  ) {
    if (input.providerId === "t3") return yield* official.select(input.environmentId);
    return yield* kode.select(input);
  });
  return {
    snapshot,
    changes,
    managementAvailable: kode.managementAvailable,
    t3: official.t3,
    kodeConnect: kode.kodeConnect,
    select,
    removeSelection: kode.removeSelection,
    savedSelections: kode.savedSelections,
    reconnectT3EnvironmentIds: official.reconnectT3EnvironmentIds,
  };
});

export class ConnectRuntime extends Context.Service<ConnectRuntime, Effect.Success<typeof make>>()(
  "@t3tools/client-runtime/connect/runtime/ConnectRuntime",
) {}
export const layer = Layer.effect(ConnectRuntime, make);
