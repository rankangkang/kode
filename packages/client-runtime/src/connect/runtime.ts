import { EnvironmentId } from "@t3tools/contracts";
import { selectKodeConnectVersion } from "@t3tools/contracts/kode-connect";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import * as Equal from "effect/Equal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { CloudSession } from "../platform/capabilities.ts";
import { RelayEnvironmentDiscovery } from "../relay/discovery.ts";
import { ManagedRelayClient } from "../relay/managedRelay.ts";
import { hasRelayRoute, RELAY_ROUTE_ID } from "../connection/routes.ts";
import type { KodeConnectSource } from "./source.ts";
import {
  RelayConnectionRegistration,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "../connection/catalog.ts";
import {
  ConnectionBlockedError,
  RelayConnectionTarget,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { KodeConnectInstances, type KodeConnectLogin } from "./instances.ts";
import { T3ConnectAccess } from "./t3Access.ts";
import {
  ConnectCatalogStore,
  type StoredConnectSelection,
  type StoredConnectInstance,
  type ConnectPlatform,
  setOfficialConnectEnabled,
} from "./catalogStore.ts";
import { ConnectProofKeyStore } from "./proofKeys.ts";
import {
  makePersistentConnectSessions,
  type PersistentConnectLogin,
} from "./persistentSessions.ts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

export type ConnectDirectoryConflict = "unverified-legacy-identity" | "host-key-mismatch";
export interface ConnectDirectoryView {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly endpoint: { readonly httpBaseUrl: string; readonly wsBaseUrl: string };
  readonly availability: "checking" | "online" | "offline" | "error";
  readonly source:
    | {
        readonly providerId: "t3";
        readonly instanceId: "t3";
        readonly serviceId: string;
        readonly accountId: string;
      }
    | ({ readonly providerId: "kode-connect" } & KodeConnectSource);
  readonly local?: boolean;
  readonly conflict?: ConnectDirectoryConflict;
  readonly savedConnection?: ConnectionRoute;
  readonly selected?: boolean;
  readonly transport?: "direct" | "relay";
}

const isLocalPlatformEntry = (entry: ConnectionCatalogEntry | undefined) =>
  entry !== undefined &&
  (entry.platformManaged === true || entry.target._tag === "PrimaryConnectionTarget");
export interface ConnectInstanceView {
  readonly id: string;
  readonly name: string;
  readonly providerId: "t3" | "kode-connect";
  readonly serviceId: string;
  readonly enabled: boolean;
  readonly account?: { readonly subject: string; readonly issuer?: string };
  readonly generation?: string | number;
  readonly signingKeyId?: string;
  readonly hostTunnelUrl?: string;
  readonly scopes?: ReadonlyArray<string>;
  readonly issuer?: string;
  readonly loginPending?: boolean;
  readonly environments: ReadonlyArray<ConnectDirectoryView>;
  readonly listed: boolean;
  readonly refreshing: boolean;
  readonly error?: ConnectionAttemptError;
}

/** Only these two built-in providers exist; official account/push/Chat operations remain in Relay. */
export const make = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry;
  const official = yield* RelayEnvironmentDiscovery;
  const officialClient = yield* ManagedRelayClient;
  const cloud = yield* CloudSession;
  const officialAccess = yield* T3ConnectAccess;
  const officialToggleLock = yield* Semaphore.make(1);
  const instances = yield* KodeConnectInstances;
  const catalog = Option.getOrUndefined(yield* Effect.serviceOption(ConnectCatalogStore));
  const keys = Option.getOrUndefined(yield* Effect.serviceOption(ConnectProofKeyStore));
  const persistent =
    catalog && keys ? yield* makePersistentConnectSessions(catalog, keys) : undefined;
  const lifecycle = yield* KeyedLock.make<string>();
  const keyLifecycle = yield* KeyedLock.make<string>();
  const random = yield* SecureRandom.SecureRandom;
  const storageUnavailable = () =>
    new ConnectionBlockedError({
      reason: "configuration",
      detail: "Secure multi-Connect storage is unavailable on this client.",
    });

  const notRegistered = () =>
    new ConnectionBlockedError({
      reason: "configuration",
      detail: "The selected Connect registration is unavailable.",
    });

  const managementVersion = yield* SubscriptionRef.make(0);
  const notifyManagement = SubscriptionRef.update(managementVersion, (value) => value + 1);
  const snapshot = Effect.fn("ConnectRuntime.snapshot")(function* () {
    const rows: ConnectInstanceView[] = [];
    const saved = yield* SubscriptionRef.get(registry.entries);
    const document = catalog ? yield* catalog.read.pipe(Effect.option) : Option.none();
    const durable = Option.getOrUndefined(document);
    const now = yield* Clock.currentTimeMillis;
    const identity = Option.getOrUndefined(yield* cloud.identity);
    const serviceId = normalizeSecureRelayUrl(officialClient.relayUrl);
    const officialState = yield* SubscriptionRef.get(official.state);
    const enabled = (yield* SubscriptionRef.get(officialAccess)).enabled;
    const officialCurrent =
      enabled && identity !== undefined && identity.accountId === officialState.accountId;
    if (serviceId !== null)
      rows.push({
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
      });
    const live = yield* SubscriptionRef.get(instances.state);
    const durableInstances = durable
      ? new Map(durable.instances.map((value) => [value.instanceId, value]))
      : undefined;
    for (const instance of live.values()) {
      const stored = durableInstances?.get(instance.instanceId);
      if (durableInstances && !stored) continue;
      const version =
        stored &&
        selectKodeConnectVersion(stored.discovery, stored.discovery.serviceId, stored.platform);
      const account = instance.account ?? stored?.account;
      rows.push({
        id: instance.instanceId,
        name: stored?.name ?? instance.name,
        providerId: "kode-connect",
        serviceId: instance.serviceId,
        enabled: stored?.enabled ?? instance.enabled,
        ...(stored
          ? {
              signingKeyId: stored.discovery.signingIdentity.keyId,
              ...(version ? { issuer: version.authentication.issuer } : {}),
              ...(version?.hostTunnelUrl ? { hostTunnelUrl: version.hostTunnelUrl } : {}),
              loginPending:
                durable?.pendingLogins?.some(
                  (login) => login.instanceId === stored.instanceId && login.expiresAt > now,
                ) ?? false,
            }
          : {}),
        ...(account ? { account: { subject: account.subject, issuer: account.issuer } } : {}),
        ...(instance.generation ? { generation: instance.generation } : {}),
        ...(instance.scopes ? { scopes: instance.scopes } : {}),
        listed: instance.listed,
        refreshing: instance.refreshing,
        ...(instance.error ? { error: instance.error } : {}),
        environments: [...instance.environments.values()].map(
          ({ target, availability }): ConnectDirectoryView => {
            const occupiedEntry = saved.get(target.environmentId);
            const local = isLocalPlatformEntry(occupiedEntry);
            const occupied = occupiedEntry?.target;
            const selected =
              !local &&
              occupied?._tag === "KodeConnectConnectionTarget" &&
              Equal.equals(occupied.source, target.source);
            const conflict =
              occupied === undefined || local
                ? undefined
                : occupied._tag !== "KodeConnectConnectionTarget"
                  ? "unverified-legacy-identity"
                  : occupied.source.hostKeyId !== target.source.hostKeyId
                    ? "host-key-mismatch"
                    : undefined;
            return {
              environmentId: target.environmentId,
              label: target.label,
              endpoint: target.endpoint,
              availability,
              source: { providerId: "kode-connect", ...target.source },
              selected,
              ...(selected && occupied.transport ? { transport: occupied.transport } : {}),
              ...(local ? { local: true } : {}),
              ...(conflict ? { conflict } : {}),
              ...(conflict === "unverified-legacy-identity" && occupiedEntry
                ? {
                    savedConnection: {
                      target: occupiedEntry.target,
                      profile: occupiedEntry.profile,
                    },
                  }
                : {}),
            };
          },
        ),
      });
    }
    return rows as ReadonlyArray<ConnectInstanceView>;
  });
  const changes = Stream.mergeAll(
    [
      SubscriptionRef.changes(official.state).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(instances.state).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(registry.entries).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(officialAccess).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(managementVersion).pipe(Stream.map(() => undefined)),
      ...(catalog ? [catalog.externalChanges] : []),
    ],
    { concurrency: 6 },
  ).pipe(
    Stream.mapEffect(() => snapshot()),
    Stream.changesWith((left: ReadonlyArray<ConnectInstanceView>, right) =>
      Equal.equals(left, right),
    ),
  );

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

  const removeInactiveKodeConnections = Effect.fn("ConnectRuntime.removeInactiveKodeConnections")(
    function* () {
      const entries = yield* SubscriptionRef.get(registry.entries);
      for (const entry of entries.values()) {
        if (
          entry.target._tag === "KodeConnectConnectionTarget" &&
          !(yield* instances.isCurrent(entry.target))
        ) {
          yield* registry.remove(entry.target.environmentId, entry.target);
        }
      }
    },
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
    if (input.providerId === "t3") {
      const identity = yield* cloud.identity;
      const state = yield* SubscriptionRef.get(official.state);
      const record = state.environments.get(input.environmentId);
      if (Option.isNone(identity) || !record || state.accountId !== identity.value.accountId)
        return yield* notRegistered();
      const existing = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
      if (isLocalPlatformEntry(existing)) return false;
      if (existing !== undefined && !hasRelayRoute(existing))
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          detail: "This environment id is already saved without matching verified host identity.",
        });
      return yield* registry.register(
        new RelayConnectionRegistration({
          target: new RelayConnectionTarget({
            environmentId: input.environmentId,
            label: record.environment.label,
          }),
        }),
      );
    }
    const directory = (yield* SubscriptionRef.get(instances.state)).get(input.instanceId);
    const record = directory?.environments.get(input.environmentId);
    if (!record) return yield* notRegistered();
    const existing = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
    if (isLocalPlatformEntry(existing)) return false;
    return yield* registry.register({
      _tag: "KodeConnectConnectionRegistration",
      target: record.target,
    });
  });

  const setOfficialEnabled = Effect.fn("ConnectRuntime.setOfficialEnabled")(function* (
    enabled: boolean,
  ) {
    if ((yield* SubscriptionRef.get(officialAccess)).enabled === enabled) return;
    if (catalog) yield* catalog.update((document) => setOfficialConnectEnabled(document, enabled));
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
  }, officialToggleLock.withPermit);

  const publishConfiguration = (instance: StoredConnectInstance, error?: ConnectionAttemptError) =>
    instances.restoreConfiguration(
      {
        instanceId: instance.instanceId,
        name: instance.name,
        serviceId: instance.discovery.serviceId,
        enabled: instance.enabled,
      },
      error,
    );

  const restoreInstance = (id: string) =>
    lifecycle.withLock(
      id,
      Effect.gen(function* () {
        if (!catalog || !persistent) return;
        const instance = (yield* catalog.read).instances.find((value) => value.instanceId === id);
        if (!instance) return;
        const current = (yield* SubscriptionRef.get(instances.state)).get(id);
        if (current?.generation !== undefined) return yield* instances.refresh(id);
        yield* publishConfiguration(instance);
        if (!instance.enabled || !instance.account) return;
        const login = yield* persistent
          .restore(instance)
          .pipe(Effect.tapError((error) => publishConfiguration(instance, error)));
        yield* instances.signIn(login);
      }),
    );

  const sameSelection = (
    selection: StoredConnectSelection,
    target: {
      readonly source: KodeConnectSource;
      readonly endpoint: StoredConnectSelection["endpoint"];
    },
  ) =>
    Equal.equals(selection.source, target.source) &&
    Equal.equals(selection.endpoint, target.endpoint);

  // A saved selection expresses intent, not authority. Fresh directory, host proof and grant
  // are needed again; old environment credentials and runtime generations never reach disk.
  const restoreSelections = Effect.fn("ConnectRuntime.restoreSelections")(function* () {
    if (!catalog) return;
    const document = yield* catalog.read;
    const states = yield* SubscriptionRef.get(instances.state);
    for (const selection of document.selections) {
      const state = states.get(selection.source.instanceId);
      if (!state?.listed || state.refreshing || state.error) continue;
      const record = state.environments.get(selection.environmentId);
      const denied =
        record?.error?._tag === "ConnectionBlockedError" && record.error.reason === "permission";
      if (!record || denied || !sameSelection(selection, record.target)) {
        yield* catalog.update((latest) => ({
          ...latest,
          selections: latest.selections.filter((value) => !Equal.equals(value, selection)),
        }));
        continue;
      }
      if (record.availability !== "online") continue;
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(selection.environmentId);
      if (entry !== undefined) continue;
      yield* registry
        .register(
          { _tag: "KodeConnectConnectionRegistration", target: record.target },
          { restoreSelection: selection },
        )
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not restore a saved Connect selection.", {
              reason: error._tag,
            }),
          ),
        );
    }
  });

  if (catalog && persistent) {
    yield* SubscriptionRef.changes(instances.state).pipe(
      Stream.runForEach(() =>
        restoreSelections().pipe(
          Effect.catch(() => Effect.logWarning("Could not restore saved Connect selections.")),
        ),
      ),
      Effect.forkScoped,
    );
    yield* catalog.externalChanges.pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          yield* instances.invalidatePersisted();
          yield* removeInactiveKodeConnections();
          const document = yield* catalog.read;
          if ((yield* SubscriptionRef.get(officialAccess)).enabled !== document.official.enabled)
            yield* setOfficialEnabled(document.official.enabled);
          for (const instance of document.instances) {
            yield* publishConfiguration(instance);
            const state = (yield* SubscriptionRef.get(instances.state)).get(instance.instanceId);
            if (instance.enabled && instance.account && !instance.account.refreshClaim) {
              if (state?.generation === undefined)
                yield* restoreInstance(instance.instanceId).pipe(
                  Effect.catch((error) => publishConfiguration(instance, error)),
                  Effect.forkScoped,
                );
              else if (
                state.error?._tag === "ConnectionTransientError" &&
                state.error.reason === "session-pending"
              )
                yield* instances.refresh(instance.instanceId);
            }
          }
          for (const selection of document.selections) {
            const entry = (yield* SubscriptionRef.get(registry.entries)).get(
              selection.environmentId,
            );
            if (
              entry?.target._tag === "KodeConnectConnectionTarget" &&
              sameSelection(selection, entry.target) &&
              entry.enabled !== selection.enabled
            )
              yield* registry.setEnabled(selection.environmentId, selection.enabled);
          }
          yield* restoreSelections();
        }).pipe(
          Effect.catch(() => Effect.logWarning("Could not reconcile Connect storage changes.")),
        ),
      ),
      Effect.forkScoped,
    );
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* persistent.cancelPending((login) => login.expiresAt <= now);
      const document = yield* catalog.read;
      yield* Effect.forEach(
        document.instances,
        (instance) =>
          restoreInstance(instance.instanceId).pipe(
            Effect.catch((error) => publishConfiguration(instance, error)),
          ),
        { concurrency: 4, discard: true },
      );
    }).pipe(
      Effect.catch(() => Effect.logWarning("Could not restore the saved Connect catalog.")),
      Effect.forkScoped,
    );
  }

  const changeInstance = (id: string, action: "sign-out" | "disable" | "enable" | "remove") =>
    lifecycle.withLock(
      id,
      Effect.gen(function* () {
        const expected = catalog
          ? (yield* catalog.read).instances.find((instance) => instance.instanceId === id)
          : undefined;
        const activeLogin = yield* instances.persistedLoginId(id);
        const stale =
          activeLogin !== undefined &&
          (expected?.account?.loginId ?? expected?.account?.keyId) !== activeLogin;
        if (stale) {
          yield* instances.invalidatePersisted();
          return yield* new ConnectionBlockedError({
            reason: "authentication",
            detail: "This Connect account changed in another client. Refresh before changing it.",
          });
        }
        if (action !== "enable" && persistent)
          yield* persistent.cancelPending((login) => login.instanceId === id);
        const endOutcome = yield* Effect.gen(function* () {
          switch (action) {
            case "sign-out":
              yield* instances.signOut(id);
              break;
            case "remove":
              yield* instances.remove(id);
              break;
            case "enable":
              yield* instances.setEnabled(id, true);
              break;
            case "disable":
              yield* instances.setEnabled(id, false);
              break;
          }
        }).pipe(Effect.result);
        // Persist catalog change even if remote logout timed out so removed/disabled instances do not resurrect on reload.
        if (persistent)
          yield* persistent.end(expected, action, {
            revokeFallback: endOutcome._tag === "Failure",
          });
        if (endOutcome._tag === "Failure") {
          return yield* endOutcome.failure;
        }
      }).pipe(
        Effect.ensuring(removeInactiveKodeConnections().pipe(Effect.ignore)),
        Effect.ensuring(notifyManagement),
      ),
    );

  const activateLogin = Effect.fn("ConnectRuntime.activateLogin")(
    function* ({
      login,
      retirePrevious,
    }: Effect.Success<ReturnType<NonNullable<typeof persistent>["completeLogin"]>>) {
      if (login.checkCurrent && !(yield* login.checkCurrent())) {
        yield* retirePrevious.pipe(Effect.ignore);
        return yield* notRegistered();
      }
      // Do not revoke the in-memory previous login here: it may already be this newly saved key
      // restored concurrently, and `retirePrevious` handles revoking the superseded key safely.
      return yield* instances.signIn(login, { revokePrevious: false }).pipe(
        Effect.tap(() => retirePrevious),
        Effect.tapError(() => retirePrevious.pipe(Effect.ignore)),
      );
    },
    Effect.ensuring(removeInactiveKodeConnections().pipe(Effect.ignore)),
  );

  return {
    snapshot,
    changes,
    managementAvailable: persistent !== undefined,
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
    kodeConnect: {
      providerId: "kode-connect" as const,
      state: instances.state,
      linkHost: instances.linkHost,
      unlinkHost: instances.unlinkHost,
      signIn: (input: KodeConnectLogin) =>
        persistent
          ? Effect.fail(storageUnavailable())
          : instances
              .signIn(input)
              .pipe(Effect.ensuring(removeInactiveKodeConnections().pipe(Effect.ignore))),
      createProofKey: keys?.create ?? Effect.fail(storageUnavailable()),
      discardProofKey: (keyId: string) =>
        persistent
          ? keyLifecycle.withLock(keyId, persistent.discardUnusedKey(keyId))
          : Effect.fail(storageUnavailable()),
      discover: (origin: string, platform: ConnectPlatform) =>
        persistent ? persistent.discover(origin, platform) : Effect.fail(storageUnavailable()),
      configure: (input: Parameters<NonNullable<typeof persistent>["configure"]>[0]) =>
        persistent
          ? lifecycle.withLock(
              input.instanceId,
              persistent.configure(input).pipe(Effect.tap(publishConfiguration)),
            )
          : Effect.fail(storageUnavailable()),
      add: (
        input: Omit<Parameters<NonNullable<typeof persistent>["configure"]>[0], "instanceId">,
      ) =>
        persistent
          ? Effect.gen(function* () {
              const instance = yield* persistent.configure({
                ...input,
                instanceId: yield* random.uuidV4(),
              });
              yield* publishConfiguration(instance);
              return instance.instanceId;
            })
          : Effect.fail(storageUnavailable()),
      rename: (id: string, name: string) =>
        persistent
          ? lifecycle.withLock(
              id,
              persistent
                .rename(id, name)
                .pipe(Effect.tap(publishConfiguration), Effect.ensuring(notifyManagement)),
            )
          : Effect.fail(storageUnavailable()),
      beginLogin: (input: Parameters<NonNullable<typeof persistent>["beginLogin"]>[0]) =>
        persistent
          ? lifecycle.withLock(
              input.instanceId,
              persistent.beginLogin(input).pipe(Effect.ensuring(notifyManagement)),
            )
          : Effect.fail(storageUnavailable()),
      cancelLogin: (id: string, ownerId?: string, state?: string) =>
        persistent
          ? persistent
              .cancelPending(
                (login) =>
                  login.instanceId === id &&
                  (ownerId === undefined || login.ownerId === ownerId) &&
                  (state === undefined || login.state === state),
              )
              .pipe(Effect.ensuring(notifyManagement))
          : Effect.fail(storageUnavailable()),
      finishLogin: (input: Parameters<NonNullable<typeof persistent>["finishLogin"]>[0]) =>
        persistent
          ? persistent.finishLogin(input).pipe(
              Effect.flatMap(({ login, retirePrevious }) =>
                lifecycle.withLock(login.instanceId, activateLogin({ login, retirePrevious })),
              ),
              Effect.ensuring(notifyManagement),
            )
          : Effect.fail(storageUnavailable()),
      completeLogin: (input: PersistentConnectLogin) =>
        persistent
          ? lifecycle.withLock(
              input.instanceId,
              keyLifecycle.withLock(
                input.keyId,
                persistent.completeLogin(input).pipe(Effect.flatMap(activateLogin)),
              ),
            )
          : Effect.fail(storageUnavailable()),
      refresh: (id: string) => (persistent ? restoreInstance(id) : instances.refresh(id)),
      signOut: (id: string) => changeInstance(id, "sign-out"),
      remove: (id: string) => changeInstance(id, "remove"),
      setEnabled: (id: string, enabled: boolean) =>
        changeInstance(id, enabled ? "enable" : "disable"),
    },
    select,
    savedSelections:
      catalog?.read.pipe(Effect.map((document) => document.selections)) ?? Effect.succeed([]),
    reconnectT3EnvironmentIds:
      catalog?.read.pipe(Effect.map((document) => document.reconnectT3EnvironmentIds)) ??
      Effect.succeed([]),
  };
});

export class ConnectRuntime extends Context.Service<ConnectRuntime, Effect.Success<typeof make>>()(
  "@t3tools/client-runtime/connect/runtime/ConnectRuntime",
) {}
export const layer = Layer.effect(ConnectRuntime, make);
