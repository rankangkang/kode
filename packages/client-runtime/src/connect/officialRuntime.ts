import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { type ConnectionCatalogEntry, RelayConnectionRegistration } from "../connection/catalog.ts";
import { ConnectionBlockedError, RelayConnectionTarget } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { hasRelayRoute, RELAY_ROUTE_ID } from "../connection/routes.ts";
import { CloudSession } from "../platform/capabilities.ts";
import { RelayEnvironmentDiscovery } from "../relay/discovery.ts";
import { ManagedRelayClient } from "../relay/managedRelay.ts";
import {
  type ConnectDirectoryView,
  type ConnectInstanceView,
  isLocalPlatformEntry,
  notRegistered,
} from "./directory.ts";
import type { officialSettings } from "./providerCatalog.ts";
import { T3ConnectAccess } from "./t3Access.ts";

export const makeOfficialRuntime = Effect.fn("ConnectRuntime.official")(function* (
  settings: ReturnType<typeof officialSettings> | undefined,
) {
  const registry = yield* EnvironmentRegistry;
  const official = yield* RelayEnvironmentDiscovery;
  const officialClient = yield* ManagedRelayClient;
  const cloud = yield* CloudSession;
  const officialAccess = yield* T3ConnectAccess;
  const officialToggleLock = yield* Semaphore.make(1);

  const snapshot = Effect.fn("ConnectRuntime.officialSnapshot")(function* (
    saved: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
  ): Effect.fn.Return<ConnectInstanceView | undefined> {
    const serviceId = normalizeSecureRelayUrl(officialClient.relayUrl);
    if (serviceId === null) return undefined;
    const identity = Option.getOrUndefined(yield* cloud.identity);
    const officialState = yield* SubscriptionRef.get(official.state);
    const enabled = (yield* SubscriptionRef.get(officialAccess)).enabled;
    const officialCurrent =
      enabled && identity !== undefined && identity.accountId === officialState.accountId;
    return {
      id: "t3",
      name: "T3 Connect",
      providerId: "t3",
      serviceId,
      enabled,
      ...(identity ? { account: { subject: identity.accountId } } : {}),
      ...(officialCurrent && officialState.generation !== undefined
        ? { generation: officialState.generation }
        : {}),
      environments: !officialCurrent
        ? []
        : [...officialState.environments.values()].map(
            ({ environment, availability }): ConnectDirectoryView => {
              const occupied = saved.get(environment.environmentId);
              const local = isLocalPlatformEntry(occupied);
              const conflict =
                occupied !== undefined && !local && !hasRelayRoute(occupied)
                  ? "unverified-legacy-identity"
                  : undefined;
              return {
                environmentId: environment.environmentId,
                label: environment.label,
                endpoint: {
                  httpBaseUrl: environment.endpoint.httpBaseUrl,
                  wsBaseUrl: environment.endpoint.wsBaseUrl,
                },
                availability,
                source: {
                  providerId: "t3",
                  instanceId: "t3",
                  serviceId,
                  accountId: identity.accountId,
                },
                selected: !local && !!occupied && hasRelayRoute(occupied),
                ...(local ? { local: true } : {}),
                ...(conflict ? { conflict } : {}),
                ...(conflict && occupied
                  ? { savedConnection: { target: occupied.target, profile: occupied.profile } }
                  : {}),
              };
            },
          ),
      listed: officialCurrent && officialState.listed,
      refreshing: officialState.refreshing,
      ...(Option.isSome(officialState.error) ? { error: officialState.error.value } : {}),
    };
  });

  // Complete official snapshots are authoritative for official routes only. Preserve drafts on
  // remote loss of access; the existing explicit account logout still owns its archive/cleanup.
  yield* SubscriptionRef.changes(official.state).pipe(
    Stream.filter((state) => state.listed && !state.refreshing && Option.isNone(state.error)),
    Stream.runForEach((state) =>
      Effect.gen(function* () {
        const identity = yield* cloud.identity;
        if (Option.isNone(identity) || identity.value.accountId !== state.accountId) return;
        const saved = yield* SubscriptionRef.get(registry.entries);
        for (const entry of saved.values()) {
          const id = entry.target.environmentId;
          if (!hasRelayRoute(entry) || state.environments.has(id)) continue;
          const isCurrent = Effect.gen(function* () {
            const latest = yield* SubscriptionRef.get(official.state);
            return latest === state && Option.getOrNull(yield* cloud.identity) === identity.value;
          });
          yield* registry
            .removeRoute(id, RELAY_ROUTE_ID, { isCurrent, preserveOwnedData: true })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not remove a lost official Connect registration.", {
                  error,
                }),
              ),
            );
        }
      }),
    ),
    Effect.forkScoped,
  );

  const select = Effect.fn("ConnectRuntime.selectOfficial")(function* (
    environmentId: EnvironmentId,
  ) {
    if (!(yield* SubscriptionRef.get(officialAccess)).enabled) return yield* notRegistered();
    const identity = yield* cloud.identity;
    const state = yield* SubscriptionRef.get(official.state);
    const record = state.environments.get(environmentId);
    if (Option.isNone(identity) || !record || state.accountId !== identity.value.accountId)
      return yield* notRegistered();
    const existing = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
    if (isLocalPlatformEntry(existing)) return false;
    if (existing !== undefined && !hasRelayRoute(existing))
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        detail: "This environment id is already saved without matching verified host identity.",
      });
    return yield* registry.register(
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget({ environmentId, label: record.environment.label }),
      }),
    );
  }, officialToggleLock.withPermit);

  const applyEnabled = Effect.fn("ConnectRuntime.applyOfficialEnabled")(function* (
    enabled: boolean,
  ) {
    yield* SubscriptionRef.update(officialAccess, (value) => ({
      enabled,
      generation: value.generation + 1,
    }));
    if (!enabled) {
      for (const entry of (yield* SubscriptionRef.get(registry.entries)).values()) {
        if (hasRelayRoute(entry))
          yield* registry.removeRoute(entry.target.environmentId, RELAY_ROUTE_ID, {
            preserveOwnedData: true,
          });
      }
      yield* officialClient.resetTokenCache;
    }
    yield* official.refresh;
  });

  const setOfficialEnabled = Effect.fn("ConnectRuntime.setOfficialEnabled")(function* (
    enabled: boolean,
  ) {
    if ((yield* SubscriptionRef.get(officialAccess)).enabled === enabled) return;
    if (settings) yield* settings.setEnabled(enabled);
    yield* applyEnabled(enabled);
  }, officialToggleLock.withPermit);

  // An external change is already durable. Re-read it under the toggle lock rather than
  // writing a stale notification back over a newer choice from another window.
  if (settings) {
    yield* settings.externalChanges.pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const enabled = yield* settings.enabled;
          if ((yield* SubscriptionRef.get(officialAccess)).enabled !== enabled)
            yield* applyEnabled(enabled);
        }).pipe(
          officialToggleLock.withPermit,
          Effect.catch(() => Effect.logWarning("Could not reconcile T3 Connect settings.")),
        ),
      ),
      Effect.forkScoped,
    );
  }

  return {
    snapshot,
    select,
    changes: [
      SubscriptionRef.changes(official.state).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(officialAccess).pipe(Stream.map(() => undefined)),
    ],
    reconnectT3EnvironmentIds: settings?.reconnect ?? Effect.succeed([]),
    t3: {
      providerId: "t3" as const,
      instanceId: "t3" as const,
      serviceId: officialClient.relayUrl,
      state: official.state,
      identity: cloud.identity,
      enabled: SubscriptionRef.get(officialAccess).pipe(Effect.map((state) => state.enabled)),
      enabledChanges: SubscriptionRef.changes(officialAccess).pipe(
        Stream.map((state) => state.enabled),
        Stream.changes,
      ),
      setEnabled: setOfficialEnabled,
      refresh: official.refresh,
    },
  };
});
