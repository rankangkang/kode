import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KODE_CONNECT_CAPABILITIES,
  selectKodeConnectVersion,
} from "@t3tools/contracts/kode-connect";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import {
  type StoredConnectSelection,
  type StoredConnectInstance,
  type ConnectPlatform,
  ownsConnectSource,
} from "./catalogStore.ts";
import {
  type ConnectDirectoryView,
  type ConnectInstanceView,
  isLocalPlatformEntry,
  notRegistered,
} from "./directory.ts";
import { KodeConnectInstances, type KodeConnectLogin } from "./instances.ts";
import {
  makePersistentConnectSessions,
  type PersistentConnectLogin,
} from "./persistentSessions.ts";
import { ConnectProofKeyStore } from "./proofKeys.ts";
import type { kodeSessionStore } from "./providerCatalog.ts";
import type { KodeConnectSource } from "./source.ts";

export const makeKodeRuntime = Effect.fn("ConnectRuntime.kodeConnect")(function* (
  catalog: ReturnType<typeof kodeSessionStore> | undefined,
) {
  const registry = yield* EnvironmentRegistry;
  const instances = yield* KodeConnectInstances;
  const keys = Option.getOrUndefined(yield* Effect.serviceOption(ConnectProofKeyStore));
  const lifecycle = yield* KeyedLock.make<string>();
  const keyLifecycle = yield* KeyedLock.make<string>();
  const random = yield* SecureRandom.SecureRandom;
  const managementVersion = yield* SubscriptionRef.make(0);
  const notifyManagement = SubscriptionRef.update(managementVersion, (value) => value + 1).pipe(
    Effect.asVoid,
  );
  const storageUnavailable = () =>
    new ConnectionBlockedError({
      reason: "configuration",
      detail: "Secure multi-Connect storage is unavailable on this client.",
    });
  const persistent =
    catalog && keys
      ? yield* makePersistentConnectSessions(catalog, keys, notifyManagement)
      : undefined;

  const snapshot = Effect.fn("ConnectRuntime.kodeSnapshot")(function* (
    saved: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
  ) {
    const rows: ConnectInstanceView[] = [];
    const document = catalog ? yield* catalog.read.pipe(Effect.option) : Option.none();
    const durable = Option.getOrUndefined(document);
    const now = yield* Clock.currentTimeMillis;
    const live = yield* SubscriptionRef.get(instances.state);
    const durableInstances = durable
      ? new Map(durable.instances.map((value) => [value.instanceId, value]))
      : undefined;
    const ids = new Set<string>([
      ...live.keys(),
      ...(durable ? durable.instances.map((value) => value.instanceId) : []),
    ]);
    for (const id of ids) {
      const instance = live.get(id);
      const stored = durableInstances?.get(id);
      if (durableInstances && !stored) continue;
      if (!instance && !stored) continue;
      const version =
        stored &&
        selectKodeConnectVersion(stored.discovery, stored.discovery.serviceId, stored.platform);
      const peerRelaySupported =
        instance?.peerRelaySupported ??
        version?.capabilities.includes(KODE_CONNECT_CAPABILITIES.peerRelay) === true;
      const account = instance?.account ?? stored?.account;
      const pendingSelections =
        durable && stored
          ? durable.selections
              .filter((selection) => {
                if (
                  selection.source.instanceId !== stored.instanceId ||
                  !ownsConnectSource(stored, selection.source)
                )
                  return false;
                const active = saved.get(selection.environmentId)?.target;
                return !(
                  active?._tag === "KodeConnectConnectionTarget" &&
                  Equal.equals(active.source, selection.source)
                );
              })
              .map(({ environmentId, label, enabled, source }) => ({
                environmentId,
                label,
                enabled,
                source,
              }))
          : undefined;
      rows.push({
        id,
        name: stored?.name ?? instance!.name,
        providerId: "kode-connect",
        serviceId: instance?.serviceId ?? stored!.discovery.serviceId,
        enabled: stored?.enabled ?? instance!.enabled,
        ...(peerRelaySupported ? { peerRelaySupported: true } : {}),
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
        ...(stored?.reauthAccount
          ? {
              reauthAccount: {
                subject: stored.reauthAccount.subject,
                issuer: stored.reauthAccount.issuer,
              },
            }
          : {}),
        ...(stored?.enabled && !stored.account && stored.reauthAccount
          ? { reauthRequired: true }
          : {}),
        ...(pendingSelections !== undefined ? { pendingSelections } : {}),
        ...(instance?.generation ? { generation: instance.generation } : {}),
        ...(instance?.scopes ? { scopes: instance.scopes } : {}),
        listed: instance?.listed ?? false,
        refreshing: instance?.refreshing ?? false,
        ...(instance?.error ? { error: instance.error } : {}),
        environments: instance
          ? [...instance.environments.values()].map(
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
            )
          : [],
      });
    }
    return rows as ReadonlyArray<ConnectInstanceView>;
  });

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

  const select = Effect.fn("ConnectRuntime.selectKode")(function* (input: {
    readonly instanceId: string;
    readonly environmentId: EnvironmentId;
  }) {
    const directory = (yield* SubscriptionRef.get(instances.state)).get(input.instanceId);
    const record = directory?.environments.get(input.environmentId);
    if (!directory?.enabled || !record) return yield* notRegistered();
    const existing = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
    if (isLocalPlatformEntry(existing)) return false;
    return yield* registry.register({
      _tag: "KodeConnectConnectionRegistration",
      target: record.target,
    });
  });

  const removeSelection = Effect.fn("ConnectRuntime.removeSelection")(function* (selection: {
    readonly environmentId: EnvironmentId;
    readonly source: KodeConnectSource;
  }) {
    if (!persistent) return yield* storageUnavailable();
    yield* persistent.removeSelection(selection).pipe(Effect.ensuring(notifyManagement));
  });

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
        yield* notifyManagement;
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
    select,
    removeSelection,
    changes: [
      SubscriptionRef.changes(instances.state).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(managementVersion).pipe(Stream.map(() => undefined)),
      ...(catalog ? [catalog.externalChanges] : []),
    ],
    managementAvailable: persistent !== undefined,
    kodeConnect: {
      providerId: "kode-connect" as const,
      state: instances.state,
      linkHost: instances.linkHost,
      unlinkHost: instances.unlinkHost,
      issueTunnelCa: instances.issueTunnelCa,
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
    savedSelections:
      catalog?.read.pipe(Effect.map((document) => document.selections)) ?? Effect.succeed([]),
  };
});
