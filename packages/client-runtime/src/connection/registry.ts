import { routineSpan } from "@t3tools/shared/routineSpan";
import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  type ConnectionProfile,
  type RuntimeConnectionRegistration,
  type ConnectionRoute,
  type PlatformConnectionRegistration,
  SshConnectionProfile,
  connectionRegistrationCatalogEntry,
} from "./catalog.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import * as Connectivity from "./connectivity.ts";
import type {
  ConnectionAttemptError,
  ConnectionTarget,
  NetworkStatus,
  PersistedConnectionTarget,
  KodeConnectConnectionTarget,
  SupervisorConnectionState,
} from "./model.ts";
import { ConnectionBlockedError } from "./model.ts";
import { KodeConnectInstances } from "../connect/instances.ts";
import {
  ConnectCatalogStore,
  type StoredConnectSelection,
  ownsConnectSource,
} from "../connect/catalogStore.ts";
import { T3ConnectAccess } from "../connect/t3Access.ts";
import { makeEphemeralEnvironmentCache, scopeLegacyCache } from "../connect/ephemeralCache.ts";
import { EnvironmentQueryStore } from "../state/queryPersistence.ts";
import * as Persistence from "../platform/persistence.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionDriver from "./driver.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import {
  PullRequestRoutingPermissions,
  pullRequestRoutingConnectionKey,
} from "./pullRequestRoutingPermissions.ts";
import {
  RELAY_ROUTE_ID,
  connectionRouteId,
  connectionRoutes,
  credentialConnectionId,
  entryWithLabel,
  entryWithRoutes,
  findRouteToSameAddress,
  hasSavedBearerRoute,
  isRelayLearnedRoute,
  mergeLearnedRoutes,
  routeAuthorizationKey,
  selectedAuthorizationKey,
  prioritizeAuthorization,
  usableRoutes,
  routesAfterRemoving,
  routesAfterSignOut,
  routesWithLabel,
  upsertRoute,
  type ReportedEndpoint,
} from "./routes.ts";

const isSshConnectionProfile = Schema.is(SshConnectionProfile);

function unsupportedState(
  entry: ConnectionCatalogEntry,
): Pick<ConnectionCatalogEntry, "unsupportedReason" | "serverUpdateRequired"> {
  return {
    ...(entry.unsupportedReason === undefined
      ? {}
      : { unsupportedReason: entry.unsupportedReason }),
    ...(entry.serverUpdateRequired === true ? { serverUpdateRequired: true } : {}),
  };
}

export class EnvironmentNotRegisteredError extends Schema.TaggedError<EnvironmentNotRegisteredError>()(
  "EnvironmentNotRegisteredError",
  {
    environmentId: EnvironmentId,
  },
) {
  override get message(): string {
    return `Environment ${this.environmentId} is not registered.`;
  }
}

export class PlatformEnvironmentRemovalError extends Schema.TaggedError<PlatformEnvironmentRemovalError>()(
  "PlatformEnvironmentRemovalError",
  {
    environmentId: EnvironmentId,
  },
) {
  override get message(): string {
    return `Platform-managed environment ${this.environmentId} cannot be removed.`;
  }
}

interface RegistrationOptions {
  readonly restoreSelection?: StoredConnectSelection;
  readonly knownAddressOnly?: boolean;
  readonly sshTunnelClaim?: string;
  readonly adopt?: number;
  readonly directPairing?: { readonly generation: number; readonly routeId: string };
}

export class EnvironmentRegistry extends Context.Service<
  EnvironmentRegistry,
  {
    readonly entries: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
    >;
    readonly networkStatus: SubscriptionRef.SubscriptionRef<NetworkStatus>;
    readonly start: Effect.Effect<void>;
    /**
     * Succeeds with `false` and changes nothing for a platform-managed environment. `adopt` is the
     * `relayGeneration` of a T3 Connect listing: it skips an environment saved or removed here, or a
     * listing a later sign-out ended. `knownAddressOnly` fails like `assertKnownAddress`. Every
     * route takes the registration's label, the name its server reported.
     */
    readonly register: (
      registration: RuntimeConnectionRegistration,
      options?: RegistrationOptions,
    ) => Effect.Effect<boolean, Persistence.ConnectionPersistenceError | ConnectionBlockedError>;
    /** Counts sign-out cleanups, each of which ends the T3 Connect listings before it. */
    readonly relayGeneration: Effect.Effect<number>;
    /**
     * Fails when the route would add a new address to a saved user environment. Pairing that does
     * not target an environment checks this, because the server reports its own environment id.
     */
    readonly assertKnownAddress: (
      route: ConnectionRoute,
    ) => Effect.Effect<void, ConnectionBlockedError>;
    readonly reconcilePlatform: (
      registrations: ReadonlyArray<PlatformConnectionRegistration>,
    ) => Effect.Effect<void>;
    readonly remove: (
      environmentId: EnvironmentId,
      expectedManagedTarget?: KodeConnectConnectionTarget,
    ) => Effect.Effect<
      void,
      | Persistence.ConnectionPersistenceError
      | ConnectionAttemptError
      | EnvironmentNotRegisteredError
      | PlatformEnvironmentRemovalError
    >;
    /**
     * Removing an environment's last route removes the environment, the same as
     * `remove`.
     */
    readonly removeRoute: (
      environmentId: EnvironmentId,
      routeId: string,
      options?: {
        readonly isCurrent?: Effect.Effect<boolean>;
        readonly preserveOwnedData?: boolean;
      },
    ) => Effect.Effect<
      void,
      | Persistence.ConnectionPersistenceError
      | ConnectionAttemptError
      | EnvironmentNotRegisteredError
      | PlatformEnvironmentRemovalError
    >;
    readonly reorderRoutes: (
      environmentId: EnvironmentId,
      routeIds: ReadonlyArray<string>,
    ) => Effect.Effect<
      void,
      | Persistence.ConnectionPersistenceError
      | EnvironmentNotRegisteredError
      | PlatformEnvironmentRemovalError
      | ConnectionBlockedError
    >;
    /** Applies the name a connected server reports for itself, without reconnecting. */
    readonly followServerLabel: (
      environmentId: EnvironmentId,
      label: string,
    ) => Effect.Effect<
      Option.Option<ConnectionCatalogEntry>,
      Persistence.ConnectionPersistenceError
    >;
    readonly removeRelayEnvironments: () => Effect.Effect<
      void,
      | Persistence.ConnectionPersistenceError
      | ConnectionAttemptError
      | PlatformEnvironmentRemovalError
    >;
    readonly retryNow: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly setEnabled: (
      environmentId: EnvironmentId,
      enabled: boolean,
    ) => Effect.Effect<
      void,
      | EnvironmentNotRegisteredError
      | Persistence.ConnectionPersistenceError
      | ConnectionBlockedError
    >;
    readonly setPinned: (
      environmentId: EnvironmentId,
      pinned: boolean,
    ) => Effect.Effect<
      void,
      EnvironmentNotRegisteredError | Persistence.ConnectionPersistenceError
    >;
    readonly setCompatibility: (
      environmentId: EnvironmentId,
      error: ConnectionBlockedError | null,
    ) => Effect.Effect<void, Persistence.ConnectionPersistenceError>;
    readonly state: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly stateChanges: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<SupervisorConnectionState, EnvironmentNotRegisteredError>;
    readonly run: <A, E, R>(
      environmentId: EnvironmentId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly runStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
    ) => Stream.Stream<
      A,
      E | EnvironmentNotRegisteredError,
      Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
    >;
    readonly followStream: <A, E, R>(
      environmentId: EnvironmentId,
      stream: Stream.Stream<A, E, R>,
      options?: {
        readonly onRemoved?: Stream.Stream<
          A,
          E,
          Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
        >;
      },
    ) => Stream.Stream<A, E, Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>>;
  }
>()("@t3tools/client-runtime/connection/registry/EnvironmentRegistry") {}

interface EnvironmentServiceScope {
  readonly entry: ConnectionCatalogEntry;
  readonly supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  readonly scope: Scope.Closeable;
}

/** @public */
export const make = Effect.gen(function* () {
  const registryScope = yield* Scope.Scope;
  const storage = yield* Persistence.ConnectionTargetStore;
  const registrations = yield* Persistence.ConnectionRegistrationStore;
  const cache = yield* Persistence.EnvironmentCacheStore;
  const ownedDataCleanup = yield* Persistence.EnvironmentOwnedDataCleanup;
  const profiles = yield* ConnectionProfileStore.ConnectionProfileStore;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const pullRequestRoutingPermissions = yield* PullRequestRoutingPermissions;
  const connectivity = yield* Connectivity.Connectivity;
  const driver = yield* ConnectionDriver.ConnectionDriver;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const officialAccess = yield* Effect.serviceOption(T3ConnectAccess);
  const supervisorWakeups = Option.isNone(officialAccess)
    ? wakeups
    : ConnectionWakeups.ConnectionWakeups.of({
        changes: Stream.merge(
          wakeups.changes,
          SubscriptionRef.changes(officialAccess.value).pipe(
            Stream.drop(1),
            Stream.map(() => "credentials-changed" as const),
          ),
        ),
        ...(wakeups.appState === undefined ? {} : { appState: wakeups.appState }),
      });
  const ssh = yield* ClientCapabilities.SshEnvironmentGateway;
  const kodeConnect = yield* Effect.serviceOption(KodeConnectInstances);
  const connectCatalog = yield* Effect.serviceOption(ConnectCatalogStore);
  const savedConnect = Option.isSome(connectCatalog) ? yield* connectCatalog.value.read : undefined;
  const managedPins = new Map<EnvironmentId, string>(
    savedConnect?.hostPins.map((pin) => [pin.environmentId, pin.hostKeyId]) ?? [],
  );
  const isolatedIds = new Set(savedConnect?.isolatedEnvironmentIds ?? []);
  const persistenceFailure =
    (operation: Persistence.ConnectionPersistenceError["operation"]) =>
    (error: ConnectionAttemptError) =>
      new Persistence.ConnectionPersistenceError({ operation, message: error.message });
  const saveConnect = (
    operation: Persistence.ConnectionPersistenceError["operation"],
    transform: Parameters<ConnectCatalogStore["Service"]["update"]>[0],
  ) =>
    Option.isSome(connectCatalog)
      ? connectCatalog.value.update(transform).pipe(Effect.mapError(persistenceFailure(operation)))
      : Effect.undefined;
  const matchesSelection = (
    selection: StoredConnectSelection,
    target: KodeConnectConnectionTarget,
  ) =>
    selection.environmentId === target.environmentId &&
    Equal.equals(selection.source, target.source) &&
    Equal.equals(selection.endpoint, target.endpoint);

  const queryStore = yield* EnvironmentQueryStore;
  const scopedCaches = new WeakMap<
    EnvironmentSupervisor.EnvironmentSupervisor["Service"],
    {
      readonly store: Persistence.EnvironmentCacheStore["Service"];
      readonly queryStore: typeof EnvironmentQueryStore.Service;
    }
  >();
  let authorityGeneration = 0;
  const newAuthorityKey = () => `legacy-selection:${++authorityGeneration}`;
  const publishAuthority = (environmentId: EnvironmentId, key: string) =>
    Option.isSome(kodeConnect)
      ? SubscriptionRef.update(kodeConnect.value.authorities, (current) =>
          new Map(current).set(environmentId, key),
        )
      : Effect.void;
  const persistedTargets = (yield* storage.list).filter(
    (target) => target._tag !== "KodeConnectConnectionTarget",
  );
  const disabledEnvironmentIds = new Set(yield* storage.listDisabled);
  const initialPinnedEnvironmentIds = new Set(yield* storage.listPinned);
  const initialLastConnectedRoutes = yield* storage.listLastConnectedRoutes;
  const loadRoute = Effect.fn("EnvironmentRegistry.loadRoute")(function* (
    target: ConnectionTarget,
  ) {
    const profile: Option.Option<ConnectionProfile> =
      target._tag === "BearerConnectionTarget" || target._tag === "SshConnectionTarget"
        ? yield* profiles.get(target.connectionId)
        : Option.none();
    return { target, profile } satisfies ConnectionRoute;
  });
  const persistedRoutesByEnvironment = new Map<EnvironmentId, Array<ConnectionTarget>>();
  for (const target of persistedTargets) {
    const routes = persistedRoutesByEnvironment.get(target.environmentId) ?? [];
    routes.push(target);
    persistedRoutesByEnvironment.set(target.environmentId, routes);
  }
  const initialEntries = new Map(
    yield* Effect.forEach(
      persistedRoutesByEnvironment,
      Effect.fn("EnvironmentRegistry.loadCatalogEntry")(function* ([environmentId, targets]) {
        const loaded = yield* Effect.forEach(targets, loadRoute, { concurrency: "unbounded" });
        const seen = new Set<string>();
        const usable = loaded.filter((route) => {
          const id = connectionRouteId(route.target);
          if (seen.has(id)) return false;
          seen.add(id);
          return !(id.startsWith("learned:") && Option.isNone(route.profile));
        });
        const routes = usable.length > 0 ? usable : loaded.slice(0, 1);
        const first = routes[0]!;
        const mixed = new Set(routes.map(routeAuthorizationKey)).size > 1;
        const authorityKey =
          (mixed || isolatedIds.has(environmentId) || managedPins.has(environmentId)) &&
          Option.isSome(kodeConnect)
            ? newAuthorityKey()
            : undefined;
        if (authorityKey !== undefined) yield* publishAuthority(environmentId, authorityKey);
        return [
          environmentId,
          entryWithRoutes(
            {
              target: first.target,
              profile: first.profile,
              enabled: !disabledEnvironmentIds.has(environmentId),
              ...(authorityKey === undefined ? {} : { authorityKey }),
              ...(initialPinnedEnvironmentIds.has(environmentId) ? { pinned: true } : {}),
            },
            routes,
          ),
        ] as const;
      }),
      { concurrency: "unbounded" },
    ),
  );
  const entries =
    yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(initialEntries);
  const networkStatus = yield* SubscriptionRef.make(yield* connectivity.status);
  const serviceScopes = yield* SubscriptionRef.make<
    ReadonlyMap<EnvironmentId, EnvironmentServiceScope>
  >(new Map());
  const platformEnvironmentIds = yield* Ref.make<ReadonlySet<EnvironmentId>>(new Set());
  const persistedEnvironmentIds = yield* Ref.make<ReadonlySet<EnvironmentId>>(
    new Set(persistedRoutesByEnvironment.keys()),
  );
  const pinnedEnvironmentIds = yield* Ref.make<ReadonlySet<EnvironmentId>>(
    initialPinnedEnvironmentIds,
  );
  const lastConnectedRoutes = yield* Ref.make<ReadonlyMap<EnvironmentId, string>>(
    initialLastConnectedRoutes,
  );
  interface LeaseLock {
    readonly semaphore: Semaphore.Semaphore;
    readonly users: number;
  }

  const leaseLocks = yield* Ref.make<ReadonlyMap<EnvironmentId, LeaseLock>>(new Map());
  const leaseLocksGuard = yield* Semaphore.make(1);
  const started = yield* Ref.make(false);

  const withLeaseLock = <A, E, R>(
    environmentId: EnvironmentId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      leaseLocksGuard.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(leaseLocks);
          const existing = current.get(environmentId);
          if (existing !== undefined) {
            yield* Ref.set(
              leaseLocks,
              new Map(current).set(environmentId, {
                semaphore: existing.semaphore,
                users: existing.users + 1,
              }),
            );
            return existing.semaphore;
          }
          const semaphore = yield* Semaphore.make(1);
          yield* Ref.set(leaseLocks, new Map(current).set(environmentId, { semaphore, users: 1 }));
          return semaphore;
        }),
      ),
      (semaphore) => semaphore.withPermits(1)(effect),
      (semaphore) =>
        leaseLocksGuard.withPermits(1)(
          Ref.update(leaseLocks, (current) => {
            const existing = current.get(environmentId);
            if (existing === undefined || existing.semaphore !== semaphore) {
              return current;
            }
            const next = new Map(current);
            if (existing.users === 1) {
              next.delete(environmentId);
            } else {
              next.set(environmentId, {
                semaphore,
                users: existing.users - 1,
              });
            }
            return next;
          }),
        ),
    ).pipe(Effect.withSpan("EnvironmentRegistry.withLeaseLock", { attributes: routineSpan }));

  const getEntry = Effect.fn("EnvironmentRegistry.getEntry", { attributes: routineSpan })(
    function* (environmentId: EnvironmentId) {
      const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
      if (entry === undefined) {
        return yield* new EnvironmentNotRegisteredError({
          environmentId,
        });
      }
      return entry;
    },
  );

  const closeServiceScope = Effect.fn("EnvironmentRegistry.closeServiceScope")(function* (
    environmentId: EnvironmentId,
  ) {
    const current = yield* SubscriptionRef.get(serviceScopes);
    const lease = current.get(environmentId);
    if (lease === undefined) {
      return;
    }
    const next = new Map(current);
    next.delete(environmentId);
    yield* SubscriptionRef.set(serviceScopes, next);
    yield* Scope.close(lease.scope, Exit.void);
  });

  const rememberConnectedRoute = Effect.fn("EnvironmentRegistry.rememberConnectedRoute")(function* (
    environmentId: EnvironmentId,
    target: ConnectionTarget,
    routeId: string,
  ) {
    if (targetIsManaged(target)) return;
    if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) return;
    if ((yield* Ref.get(lastConnectedRoutes)).get(environmentId) === routeId) return;
    yield* Ref.update(lastConnectedRoutes, (current) =>
      new Map(current).set(environmentId, routeId),
    );
    yield* registrations.setLastConnectedRoute(environmentId, routeId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not save the last connected route.", {
          environmentId,
          routeId,
          error,
        }),
      ),
    );
  });

  const forgetLastConnectedRoute = (environmentId: EnvironmentId) =>
    Ref.update(lastConnectedRoutes, (current) => {
      if (!current.has(environmentId)) return current;
      const next = new Map(current);
      next.delete(environmentId);
      return next;
    });

  const createServiceScope = Effect.fn("EnvironmentRegistry.createServiceScope")(
    (entry: ConnectionCatalogEntry) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const environmentId = entry.target.environmentId;
          const scope = yield* Scope.fork(registryScope);
          const initialPreferredRouteId = Option.fromUndefinedOr(
            (yield* Ref.get(lastConnectedRoutes)).get(environmentId),
          );
          const supervisor = yield* EnvironmentSupervisor.make(entry, {
            // Seed the intent to avoid publishing a false switched-off state
            // before an enabled, compatible environment starts connecting.
            initiallyDesired: entry.enabled && entry.unsupportedReason === undefined,
            initialPreferredRouteId,
            learnRoutes: (input) => learnRoutes({ environmentId, ...input }),
            followLabel: (label) => followServerLabel(environmentId, label),
            rememberConnectedRoute: (routeId) =>
              rememberConnectedRoute(environmentId, entry.target, routeId),
          }).pipe(
            Effect.provideService(Connectivity.Connectivity, connectivity),
            Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
            Effect.provideService(ConnectionWakeups.ConnectionWakeups, supervisorWakeups),
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          if (targetIsManaged(entry.target) || entry.authorityKey !== undefined) {
            const owned = makeEphemeralEnvironmentCache();
            scopedCaches.set(supervisor, { store: owned.store, queryStore: null });
            yield* Scope.addFinalizer(scope, owned.close);
          } else if (Option.isSome(kodeConnect)) {
            const owned = yield* scopeLegacyCache(cache, queryStore);
            scopedCaches.set(supervisor, owned);
            yield* Scope.addFinalizer(scope, owned.close);
          }
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const next = new Map(current);
            next.set(environmentId, { entry, supervisor, scope });
            return next;
          });
          yield* SubscriptionRef.changes(supervisor.state).pipe(
            Stream.runForEach((state) =>
              state.phase === "blocked" && state.lastFailure?.reason === "unsupported"
                ? setCompatibility(environmentId, state.lastFailure)
                : Effect.void,
            ),
            Effect.forkIn(scope),
          );
          return supervisor;
        }),
      ),
  );

  const acquireSupervisor = Effect.fn("EnvironmentRegistry.acquireSupervisor", {
    attributes: routineSpan,
  })(function* (environmentId: EnvironmentId) {
    return yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        const existing = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (existing !== undefined) {
          if (Equal.equals(existing.entry, entry)) {
            return existing.supervisor;
          }
          yield* closeServiceScope(environmentId);
        }
        return yield* createServiceScope(entry);
      }),
    );
  });

  const targetIsManaged = (target: ConnectionTarget): target is KodeConnectConnectionTarget =>
    target._tag === "KodeConnectConnectionTarget";

  const withAuthorityCache = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
  ) => {
    const managed = scopedCaches.get(supervisor);
    return managed === undefined
      ? effect
      : effect.pipe(
          Effect.provideService(Persistence.EnvironmentCacheStore, managed.store),
          Effect.provideService(EnvironmentQueryStore, managed.queryStore),
        );
  };
  const withAuthorityCacheStream = <A, E, R>(
    stream: Stream.Stream<A, E, R>,
    supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
  ) => {
    const managed = scopedCaches.get(supervisor);
    return managed === undefined
      ? stream
      : stream.pipe(
          Stream.provideService(Persistence.EnvironmentCacheStore, managed.store),
          Stream.provideService(EnvironmentQueryStore, managed.queryStore),
        );
  };

  const run: EnvironmentRegistry["Service"]["run"] = Effect.fn("EnvironmentRegistry.run")(
    function* <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) {
      const supervisor = yield* acquireSupervisor(environmentId);
      return yield* Effect.provideService(
        withAuthorityCache(effect, supervisor),
        EnvironmentSupervisor.EnvironmentSupervisor,
        supervisor,
      );
    },
  );

  const runStream: EnvironmentRegistry["Service"]["runStream"] = <A, E, R>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, R>,
  ) =>
    Stream.unwrap(
      acquireSupervisor(environmentId).pipe(
        Effect.map((supervisor) =>
          Stream.provideService(
            withAuthorityCacheStream(stream, supervisor),
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisor,
          ),
        ),
      ),
    );

  const followStream: EnvironmentRegistry["Service"]["followStream"] = <A, E, R>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, R>,
    options?: {
      readonly onRemoved?: Stream.Stream<
        A,
        E,
        Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
      >;
    },
  ) =>
    Stream.suspend(() => {
      // Only removal resets; a replacement supervisor for the same environment keeps cached state.
      // Stays set until `onRemoved` finishes so a rapid re-add that interrupts a pending reset
      // still runs `onRemoved` before starting the replacement supervisor's stream.
      let hadSupervisor = false;
      let needsReset = false;
      return Stream.concat(
        Stream.fromEffect(SubscriptionRef.get(entries)),
        SubscriptionRef.changes(entries),
      ).pipe(
        Stream.map((current) => Option.fromUndefinedOr(current.get(environmentId))),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.mapEffect(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: () => Effect.option(acquireSupervisor(environmentId)),
          }),
        ),
        Stream.changesWith(
          (previous, current) => Option.getOrNull(previous) === Option.getOrNull(current),
        ),
        Stream.switchMap((current) => {
          if (hadSupervisor && Option.isNone(current)) needsReset = true;
          hadSupervisor = Option.isSome(current);
          const reset =
            needsReset && options?.onRemoved !== undefined
              ? Stream.concat(
                  options.onRemoved,
                  Stream.drain(
                    Stream.fromEffect(
                      Effect.sync(() => {
                        needsReset = false;
                      }),
                    ),
                  ),
                )
              : Stream.empty;
          return Option.match(current, {
            onNone: () => reset,
            onSome: (supervisor) =>
              Stream.concat(
                reset,
                Stream.provideService(
                  withAuthorityCacheStream(stream, supervisor),
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              ),
          });
        }),
      );
    });

  const start = Effect.gen(function* () {
    if (yield* Ref.getAndSet(started, true)) {
      return;
    }
    yield* Effect.forEach(
      persistedRoutesByEnvironment.keys(),
      (environmentId) =>
        acquireSupervisor(environmentId).pipe(
          Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }),
        ),
      {
        concurrency: "unbounded",
        discard: true,
      },
    );
  }).pipe(Effect.withSpan("EnvironmentRegistry.start"));

  const installEntryLocked = Effect.fn("EnvironmentRegistry.installEntryLocked")(function* (
    entry: ConnectionCatalogEntry,
    options?: {
      readonly retainEquivalentRuntime?: boolean;
      readonly retainSelectedRuntime?: boolean;
    },
  ) {
    const target = entry.target;
    const previous = (yield* SubscriptionRef.get(entries)).get(target.environmentId);
    const existingScope = (yield* SubscriptionRef.get(serviceScopes)).get(target.environmentId);
    if (
      options?.retainEquivalentRuntime === true &&
      previous !== undefined &&
      Equal.equals(previous, entry) &&
      existingScope !== undefined &&
      Equal.equals(existingScope.entry, entry)
    ) {
      return;
    }

    if (
      options?.retainSelectedRuntime &&
      previous &&
      existingScope &&
      previous.enabled === entry.enabled &&
      previous.authorityKey === entry.authorityKey &&
      Equal.equals(usableRoutes(previous), usableRoutes(entry)) &&
      previous.unsupportedReason === entry.unsupportedReason
    ) {
      yield* SubscriptionRef.update(serviceScopes, (current) =>
        new Map(current).set(target.environmentId, { ...existingScope, entry }),
      );
      yield* SubscriptionRef.update(entries, (current) =>
        new Map(current).set(target.environmentId, entry),
      );
      return;
    }
    yield* closeServiceScope(target.environmentId);
    if (entry.authorityKey !== undefined)
      yield* publishAuthority(target.environmentId, entry.authorityKey);
    yield* SubscriptionRef.update(entries, (current) => {
      const next = new Map(current);
      next.set(target.environmentId, entry);
      return next;
    });
    yield* createServiceScope(entry);
  });

  const forgetRoutingTrust = (
    environmentId: EnvironmentId,
    operation: "register-connection" | "set-connection-routes",
  ) =>
    pullRequestRoutingPermissions.forget(environmentId).pipe(
      Effect.mapError(
        (error) =>
          new Persistence.ConnectionPersistenceError({
            operation,
            message: error.message,
          }),
      ),
    );

  const persistedRoutes = (entry: ConnectionCatalogEntry) =>
    connectionRoutes(entry).flatMap((route) =>
      targetIsManaged(route.target) ? [] : [route.target as PersistedConnectionTarget],
    );

  /**
   * Pull request routing trust and an unsupported verdict both belong to the saved addresses: a changed set may
   * reach a different server, so both are dropped and the next connection decides.
   */
  const withRoutes = (previous: ConnectionCatalogEntry, routes: ReadonlyArray<ConnectionRoute>) => {
    const next = entryWithRoutes(previous, routes);
    if (pullRequestRoutingConnectionKey(previous) === pullRequestRoutingConnectionKey(next)) {
      return { entry: next, addressesChanged: false };
    }
    const { unsupportedReason: _reason, serverUpdateRequired: _update, ...rest } = next;
    return { entry: rest, addressesChanged: true };
  };

  const assertKnownAddress = Effect.fn("EnvironmentRegistry.assertKnownAddress")(function* (
    route: ConnectionRoute,
  ) {
    const environmentId = route.target.environmentId;
    if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) return;
    const saved = (yield* SubscriptionRef.get(entries)).get(environmentId);
    if (
      saved !== undefined &&
      findRouteToSameAddress(connectionRoutes(saved), route) === undefined
    ) {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(
          msg`That address claims to be ${{ host: saved.target.label }}, which is already saved. Add it as a route from that environment's settings instead.`,
        ),
      });
    }
  });

  const managedConflict = () =>
    new ConnectionBlockedError({
      reason: "configuration",
      detail: "This environment id is already saved without matching verified host identity.",
    });

  const registerKodeConnect = Effect.fn("EnvironmentRegistry.registerKodeConnect")(function* (
    target: KodeConnectConnectionTarget,
    restoreSelection?: StoredConnectSelection,
  ) {
    if (Option.isNone(kodeConnect))
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        detail: "Kode Connect runtime is unavailable.",
      });
    const instances = kodeConnect.value;
    return yield* withLeaseLock(
      target.environmentId,
      Effect.gen(function* () {
        if ((yield* Ref.get(platformEnvironmentIds)).has(target.environmentId)) {
          return false;
        }
        const previous = (yield* SubscriptionRef.get(entries)).get(target.environmentId);
        const pin = managedPins.get(target.environmentId);
        if (
          (pin !== undefined && pin !== target.source.hostKeyId) ||
          (previous !== undefined &&
            (!targetIsManaged(previous.target) ||
              previous.target.source.hostKeyId !== target.source.hostKeyId))
        )
          return yield* managedConflict();
        if (!(yield* instances.isCurrent(target)))
          return yield* new ConnectionBlockedError({
            reason: "authentication",
            detail: "Kode Connect authorization changed.",
          });
        if (
          previous &&
          targetIsManaged(previous.target) &&
          previous.target.generation === target.generation &&
          Equal.equals(previous.target.source, target.source) &&
          Equal.equals(previous.target.endpoint, target.endpoint)
        )
          return true;
        const verified = yield* instances
          .verifiedTarget(target.source.instanceId, target.environmentId)
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ConnectionBlockedError"
                ? error
                : new ConnectionBlockedError({ reason: "configuration", detail: error.detail }),
            ),
          );
        if (
          !Equal.equals(verified.source, target.source) ||
          verified.generation !== target.generation ||
          !Equal.equals(verified.endpoint, target.endpoint)
        )
          return yield* managedConflict();
        yield* forgetRoutingTrust(target.environmentId, "register-connection");
        if (!(yield* instances.isCurrent(verified)))
          return yield* new ConnectionBlockedError({
            reason: "authentication",
            detail: "Kode Connect authorization changed.",
          });
        yield* Effect.gen(function* () {
          let enabled = previous?.enabled ?? true;
          const saved = yield* saveConnect("register-connection", (document) => {
            const current = document.selections.find(
              (selection) => selection.environmentId === target.environmentId,
            );
            const savedPin = document.hostPins.find(
              (pin) => pin.environmentId === target.environmentId,
            );
            if (
              (restoreSelection !== undefined && !Equal.equals(current, restoreSelection)) ||
              (savedPin && savedPin.hostKeyId !== target.source.hostKeyId) ||
              document.connections.targets.some(
                (value) => value.environmentId === target.environmentId,
              ) ||
              !document.instances.some((value) => ownsConnectSource(value, target.source))
            )
              return document;
            const selection: StoredConnectSelection = {
              environmentId: target.environmentId,
              label: verified.label,
              source: verified.source,
              endpoint: verified.endpoint,
              enabled: restoreSelection?.enabled ?? current?.enabled ?? enabled,
            };
            return {
              ...document,
              selections: [
                ...document.selections.filter(
                  (value) => value.environmentId !== target.environmentId,
                ),
                selection,
              ],
              hostPins: [
                ...document.hostPins.filter(
                  (value) => value.environmentId !== target.environmentId,
                ),
                {
                  environmentId: target.environmentId,
                  hostKeyId: target.source.hostKeyId,
                },
              ],
              isolatedEnvironmentIds: [
                ...new Set([...document.isolatedEnvironmentIds, target.environmentId]),
              ],
            };
          });
          if (saved) {
            const selection = saved.selections.find((value) => matchesSelection(value, verified));
            if (!selection) return yield* managedConflict();
            enabled = selection.enabled;
          }
          const selected = yield* instances
            .activate(verified)
            .pipe(
              Effect.mapError((error) =>
                error._tag === "ConnectionBlockedError"
                  ? error
                  : new ConnectionBlockedError({ reason: "configuration", detail: error.detail }),
              ),
            );
          managedPins.set(target.environmentId, target.source.hostKeyId);
          isolatedIds.add(target.environmentId);
          yield* installEntryLocked({
            target: selected,
            profile: Option.none(),
            enabled,
          });
        }).pipe(Effect.uninterruptible);
        return true;
      }),
    );
  });

  const prepareAuthoritySwitch = Effect.fn("EnvironmentRegistry.prepareAuthoritySwitch")(function* (
    previous: ConnectionCatalogEntry | undefined,
    entry: ConnectionCatalogEntry,
  ) {
    if (Option.isNone(kodeConnect)) return entry;
    const id = entry.target.environmentId;
    const known =
      (yield* SubscriptionRef.get(kodeConnect.value.authorities)).has(id) ||
      isolatedIds.has(id) ||
      managedPins.has(id);
    const changed =
      previous !== undefined &&
      selectedAuthorizationKey(previous) !== selectedAuthorizationKey(entry);
    const officialNeedsIsolation =
      Option.isSome(connectCatalog) &&
      selectedAuthorizationKey(entry) === RELAY_ROUTE_ID &&
      entry.authorityKey === undefined;
    if (!changed && !officialNeedsIsolation && !(previous === undefined && known)) return entry;
    yield* closeServiceScope(id);
    yield* cache.clear(id);
    const authorityKey = newAuthorityKey();
    isolatedIds.add(id);
    return { ...entry, authorityKey };
  });

  // A sign-out cleanup waits for an adoption save in flight, then ends that listing's generation.
  const relayGeneration = yield* Ref.make(0);
  const relayAdoptionLock = yield* Semaphore.make(1);

  const register = Effect.fn("EnvironmentRegistry.register")(function* (
    registration: RuntimeConnectionRegistration,
    options?: RegistrationOptions,
  ) {
    if (registration._tag === "KodeConnectConnectionRegistration")
      return yield* registerKodeConnect(registration.target, options?.restoreSelection);
    const registered = connectionRegistrationCatalogEntry(registration);
    const environmentId = registered.target.environmentId;
    const incoming: ConnectionRoute = { target: registered.target, profile: registered.profile };
    // A registration's label is the name the server reported.
    const reported = registered.target.label;
    const save = withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
          return false;
        }
        if (options?.knownAddressOnly === true) {
          yield* assertKnownAddress(incoming);
        }
        const previous = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (
          options?.adopt !== undefined &&
          (options.adopt !== (yield* Ref.get(relayGeneration)) ||
            previous !== undefined ||
            (yield* storage.listRemoved).includes(environmentId))
        ) {
          return false;
        }
        const existing = previous === undefined ? [] : connectionRoutes(previous);
        const sameAddress = findRouteToSameAddress(existing, incoming);
        const pairing = options?.directPairing;
        if (pairing !== undefined) {
          if (pairing.generation !== (yield* Ref.get(relayGeneration))) return false;
          if (
            sameAddress === undefined ||
            connectionRouteId(sameAddress.target) !== pairing.routeId ||
            !isRelayLearnedRoute(sameAddress)
          ) {
            return yield* new ConnectionBlockedError({
              reason: "configuration",
              ...translatableDetail(msg("This route changed or was removed while pairing.")),
            });
          }
        }
        const pinned = (yield* Ref.get(pinnedEnvironmentIds)).has(environmentId);
        let entry: ConnectionCatalogEntry = pinned ? { ...registered, pinned: true } : registered;
        if (previous !== undefined) {
          if (targetIsManaged(previous.target)) return yield* managedConflict();
          const routes = existing.filter(
            (existing) =>
              existing !== sameAddress ||
              connectionRouteId(existing.target) === connectionRouteId(incoming.target) ||
              (routeAuthorizationKey(existing) !== routeAuthorizationKey(incoming) &&
                (routeAuthorizationKey(existing) === RELAY_ROUTE_ID ||
                  routeAuthorizationKey(incoming) === RELAY_ROUTE_ID)),
          );
          const merged = upsertRoute(routes, incoming);
          // A user pairing/registration selects that credential. Learned routes never do.
          const next = withRoutes(
            previous,
            prioritizeAuthorization(merged, routeAuthorizationKey(incoming)),
          );
          if (next.addressesChanged) {
            yield* forgetRoutingTrust(environmentId, "register-connection");
          }
          entry = entryWithLabel(next.entry, reported);
        }
        entry = yield* prepareAuthoritySwitch(previous, entry);
        yield* registrations.register(
          registration,
          persistedRoutes(entry),
          options?.sshTunnelClaim,
        );
        yield* Ref.update(persistedEnvironmentIds, (current) =>
          new Set(current).add(environmentId),
        );
        yield* forgetLastConnectedRoute(environmentId);
        yield* installEntryLocked(entry);
        return true;
      }),
    );
    return yield* options?.adopt === undefined && options?.directPairing === undefined
      ? save
      : relayAdoptionLock.withPermits(1)(save);
  });

  const replaceRoutesLocked = Effect.fn("EnvironmentRegistry.replaceRoutesLocked")(function* (
    previous: ConnectionCatalogEntry,
    routes: ReadonlyArray<ConnectionRoute>,
    preventSourceSwitch = false,
  ) {
    const environmentId = previous.target.environmentId;
    const previousSource = selectedAuthorizationKey(previous);
    const next = withRoutes(
      previous,
      preventSourceSwitch ? prioritizeAuthorization(routes, previousSource) : routes,
    );
    if (next.addressesChanged) {
      yield* forgetRoutingTrust(environmentId, "set-connection-routes");
    }
    const changedSource = previousSource !== selectedAuthorizationKey(next.entry);
    const staged = yield* prepareAuthoritySwitch(previous, next.entry);
    const entry = preventSourceSwitch && changedSource ? { ...staged, enabled: false } : staged;
    if (
      !changedSource &&
      previous.authorityKey !== undefined &&
      new Set(connectionRoutes(previous).map(routeAuthorizationKey)).size > 1 &&
      new Set(routes.map(routeAuthorizationKey)).size === 1
    )
      yield* cache.clear(environmentId);
    if (entry.enabled !== previous.enabled)
      yield* registrations.setEnabled(environmentId, entry.enabled);
    yield* registrations.setRoutes(environmentId, persistedRoutes(entry));
    yield* installEntryLocked(entry, { retainSelectedRuntime: true });
  });

  const userEntry = Effect.fn("EnvironmentRegistry.userEntry")(function* (
    environmentId: EnvironmentId,
  ) {
    if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
      return yield* new PlatformEnvironmentRemovalError({ environmentId });
    }
    return yield* getEntry(environmentId);
  });

  const installPlatformRegistration = Effect.fn("EnvironmentRegistry.installPlatformRegistration")(
    function* (registration: PlatformConnectionRegistration) {
      const registered: ConnectionCatalogEntry = {
        ...connectionRegistrationCatalogEntry(registration),
        platformManaged: true,
      };
      const target = registered.target;
      return yield* withLeaseLock(
        target.environmentId,
        Effect.gen(function* () {
          let applied = true;
          const previous = (yield* SubscriptionRef.get(entries)).get(target.environmentId);
          // The live server name, once followed, outranks the label a refreshed registration
          // carries, so a credential renewal does not restart the connection over a label.
          let labelled =
            previous === undefined ||
            !(yield* Ref.get(platformEnvironmentIds)).has(target.environmentId)
              ? registered
              : entryWithLabel(registered, previous.target.label);
          const pinned = (yield* Ref.get(pinnedEnvironmentIds)).has(target.environmentId);
          const baseEntry: ConnectionCatalogEntry =
            previous?.unsupportedReason !== undefined &&
            pullRequestRoutingConnectionKey(previous) ===
              pullRequestRoutingConnectionKey(registered)
              ? { ...labelled, ...unsupportedState(previous) }
              : labelled;
          let entry: ConnectionCatalogEntry = pinned ? { ...baseEntry, pinned: true } : baseEntry;
          const persisted = (yield* Ref.get(persistedEnvironmentIds)).has(target.environmentId);
          if (
            persisted ||
            (previous !== undefined &&
              pullRequestRoutingConnectionKey(previous) !== pullRequestRoutingConnectionKey(entry))
          ) {
            const revoked = yield* pullRequestRoutingPermissions.forget(target.environmentId).pipe(
              Effect.tapError((error) =>
                Effect.logWarning(
                  "Could not clear pull request routing permission for a platform environment.",
                  {
                    environmentId: target.environmentId,
                    error,
                  },
                ),
              ),
              Effect.exit,
            );
            if (Exit.isFailure(revoked)) return false;
          }
          const wasPlatform = (yield* Ref.get(platformEnvironmentIds)).has(target.environmentId);
          yield* Ref.update(platformEnvironmentIds, (current) => {
            const next = new Set(current);
            next.add(target.environmentId);
            return next;
          });

          // Secondary desktop-local backends (e.g. a parallel WSL backend) live
          // on their own loopback origin, so they authenticate with a bearer
          // token instead of the primary's same-origin cookie. Stash it where
          // the resolver's bearer broker looks it up.
          let bearerChanged = false;
          if (registration._tag === "BearerConnectionRegistration") {
            const stored = yield* credentials
              .get(registration.target.connectionId)
              .pipe(Effect.orElseSucceed(() => Option.none<ConnectionCredential>()));
            bearerChanged =
              Option.isSome(stored) && !Equal.equals(stored.value, registration.credential);
          }

          if (persisted) {
            const removed = yield* registrations
              .remove(target.environmentId, { preservePin: true })
              .pipe(
                Effect.tap(() =>
                  Ref.update(persistedEnvironmentIds, (current) => {
                    const next = new Set(current);
                    next.delete(target.environmentId);
                    return next;
                  }),
                ),
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.logWarning(
                    "Could not remove a persisted registration shadowed by a platform environment.",
                    {
                      environmentId: target.environmentId,
                      error,
                    },
                  ).pipe(Effect.as(false)),
                ),
              );
            applied &&= removed;
          }

          let bearerReplaced = false;
          if (registration._tag === "BearerConnectionRegistration") {
            const written = yield* credentials
              .put(registration.target.connectionId, registration.credential)
              .pipe(
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.logWarning("Could not store the platform bearer credential.", {
                    environmentId: target.environmentId,
                    error,
                  }).pipe(Effect.as(false)),
                ),
              );
            // Only a bearer that was actually stored can be retried with; a
            // failed write leaves the rejected one in place.
            bearerReplaced = written && bearerChanged;
            applied &&= written;
          }

          if (previous && targetIsManaged(previous.target) && Option.isSome(kodeConnect))
            yield* kodeConnect.value.deactivate(previous.target);
          if (
            Option.isSome(kodeConnect) &&
            (managedPins.has(target.environmentId) ||
              isolatedIds.has(target.environmentId) ||
              (yield* SubscriptionRef.get(kodeConnect.value.authorities)).has(target.environmentId))
          ) {
            entry = {
              ...entry,
              authorityKey:
                wasPlatform && previous?.authorityKey ? previous.authorityKey : newAuthorityKey(),
            };
          }
          yield* installEntryLocked(entry, { retainEquivalentRuntime: true });

          if (
            bearerReplaced &&
            registration._tag === "BearerConnectionRegistration" &&
            registration.credential._tag === "BearerConnectionCredential"
          ) {
            const scope = (yield* SubscriptionRef.get(serviceScopes)).get(target.environmentId);
            if (scope !== undefined) {
              const state = yield* SubscriptionRef.get(scope.supervisor.state);
              if (
                state.phase === "connecting" ||
                state.phase === "backoff" ||
                (state.phase === "blocked" &&
                  state.lastFailure?._tag === "ConnectionBlockedError" &&
                  state.lastFailure.reason === "authentication")
              ) {
                yield* scope.supervisor.retryNow;
              } else if (state.phase === "connected") {
                const token = registration.credential.token;
                yield* SubscriptionRef.updateSome(scope.supervisor.prepared, (current) =>
                  Option.isSome(current) &&
                  current.value.target._tag === "BearerConnectionTarget" &&
                  credentialConnectionId(current.value.target.connectionId) ===
                    registration.target.connectionId &&
                  current.value.httpAuthorization?._tag === "Bearer" &&
                  current.value.httpAuthorization.token !== token
                    ? Option.some(
                        Option.some({
                          ...current.value,
                          httpAuthorization: { _tag: "Bearer", token },
                        }),
                      )
                    : Option.none(),
                );
              }
            }
          }
          return applied;
        }),
      );
    },
  );

  const removePlatformEnvironment = Effect.fn("EnvironmentRegistry.removePlatformEnvironment")(
    function* (environmentId: EnvironmentId) {
      return yield* withLeaseLock(
        environmentId,
        Effect.gen(function* () {
          const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
          const revoked = yield* pullRequestRoutingPermissions.forget(environmentId).pipe(
            Effect.tapError((error) =>
              Effect.logWarning(
                "Could not clear pull request routing permission after platform removal.",
                {
                  environmentId,
                  error,
                },
              ),
            ),
            Effect.exit,
          );
          if (Exit.isFailure(revoked)) return false;
          yield* Ref.update(platformEnvironmentIds, (current) => {
            const next = new Set(current);
            next.delete(environmentId);
            return next;
          });
          yield* closeServiceScope(environmentId);
          yield* SubscriptionRef.update(entries, (current) => {
            const next = new Map(current);
            next.delete(environmentId);
            return next;
          });
          yield* publishAuthority(environmentId, `retired:${newAuthorityKey()}`);
          if (entry !== undefined && entry.target._tag === "BearerConnectionTarget") {
            yield* credentials.remove(entry.target.connectionId).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not clear the platform bearer credential.", {
                  environmentId,
                  error,
                }),
              ),
            );
          }
          yield* Effect.all(
            [
              cache.clear(environmentId).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not clear cached environment data after removal.", {
                    environmentId,
                    error,
                  }),
                ),
              ),
              ownedDataCleanup.clear(environmentId),
            ],
            { concurrency: "unbounded", discard: true },
          );
          return true;
        }),
      );
    },
  );

  /** Succeeds with `false` when a best-effort write failed, so an identical repeat retries it. */
  const applyPlatformRegistrations = Effect.fn("EnvironmentRegistry.reconcilePlatform")(function* (
    platformRegistrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    const desiredIds = new Set(
      platformRegistrations.map((registration) => registration.target.environmentId),
    );
    const currentPlatformIds = yield* Ref.get(platformEnvironmentIds);
    const removed = yield* Effect.forEach(currentPlatformIds, (environmentId) =>
      desiredIds.has(environmentId)
        ? Effect.succeed(true)
        : removePlatformEnvironment(environmentId),
    );
    const installed = yield* Effect.forEach(platformRegistrations, installPlatformRegistration);
    return [...removed, ...installed].every(Boolean);
  });

  const reconcileLock = yield* Semaphore.make(1);
  let appliedPlatformRegistrations: ReadonlyArray<PlatformConnectionRegistration> | undefined;
  // Untraced: platforms repeat unchanged registrations every few seconds, and a
  // span per poll would make idle clients export traces continuously.
  const reconcilePlatform = Effect.fnUntraced(function* (
    platformRegistrations: ReadonlyArray<PlatformConnectionRegistration>,
  ) {
    if (Equal.equals(appliedPlatformRegistrations, platformRegistrations)) return;
    appliedPlatformRegistrations = undefined;
    if (yield* applyPlatformRegistrations(platformRegistrations)) {
      appliedPlatformRegistrations = platformRegistrations;
    }
  }, reconcileLock.withPermits(1));

  /** Callers hold its lease lock. */
  const removeLocked = Effect.fn("EnvironmentRegistry.removeLocked")(function* (
    environmentId: EnvironmentId,
    options?: {
      readonly preserveOwnedData?: boolean;
      readonly preserveSelection?: boolean;
    },
  ) {
    if ((yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
      return yield* new PlatformEnvironmentRemovalError({
        environmentId,
      });
    }
    const entry = yield* getEntry(environmentId);
    // Removing a V1 selection must not touch a legacy credential or client-owned thread data.
    if (targetIsManaged(entry.target)) {
      if (Option.isSome(kodeConnect)) yield* kodeConnect.value.deactivate(entry.target);
      yield* closeServiceScope(environmentId);
      yield* SubscriptionRef.update(entries, (current) => {
        const next = new Map(current);
        next.delete(environmentId);
        return next;
      });
      const target = entry.target;
      yield* forgetLastConnectedRoute(environmentId);
      if (options?.preserveSelection !== true)
        yield* saveConnect("remove-connection", (document) => ({
          ...document,
          selections: document.selections.filter(
            (selection) => !matchesSelection(selection, target),
          ),
        }));
      return;
    }

    yield* pullRequestRoutingPermissions.forget(environmentId);
    yield* registrations.remove(environmentId);
    yield* Ref.update(persistedEnvironmentIds, (current) => {
      const next = new Set(current);
      next.delete(environmentId);
      return next;
    });
    yield* publishAuthority(environmentId, `retired:${newAuthorityKey()}`);
    yield* Ref.update(pinnedEnvironmentIds, (current) => {
      if (!current.has(environmentId)) return current;
      const next = new Set(current);
      next.delete(environmentId);
      return next;
    });
    yield* forgetLastConnectedRoute(environmentId);
    yield* SubscriptionRef.update(entries, (current) => {
      const next = new Map(current);
      next.delete(environmentId);
      return next;
    });
    yield* closeServiceScope(environmentId);
    yield* Effect.all(
      [
        cache.clear(environmentId).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not clear cached environment data after removal.", {
              environmentId,
              error,
            }),
          ),
        ),
        options?.preserveOwnedData === true ? Effect.void : ownedDataCleanup.clear(environmentId),
      ],
      { concurrency: "unbounded", discard: true },
    );

    for (const route of connectionRoutes(entry)) {
      const profile = Option.getOrNull(route.profile);
      if (profile !== null && isSshConnectionProfile(profile)) {
        yield* disconnectSsh(environmentId, profile);
      }
    }
  });

  const remove = Effect.fn("EnvironmentRegistry.remove")(function* (
    environmentId: EnvironmentId,
    expectedManagedTarget?: KodeConnectConnectionTarget,
  ) {
    return yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        if (expectedManagedTarget !== undefined) {
          const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
          if (entry === undefined || !Equal.equals(entry.target, expectedManagedTarget)) return;
          // A delayed invalidation must not remove an authorization which became current again.
          if (
            Option.isSome(kodeConnect) &&
            (yield* kodeConnect.value.isCurrent(expectedManagedTarget))
          )
            return;
          yield* removeLocked(environmentId, { preserveSelection: true });
          return;
        }
        yield* removeLocked(environmentId);
      }),
    );
  });

  const disconnectSsh = Effect.fn("EnvironmentRegistry.disconnectSsh")(function* (
    environmentId: EnvironmentId,
    profile: SshConnectionProfile,
  ) {
    // A re-paired SSH host can have a new environment identity while the old entry is kept.
    const address = profile.target.alias || profile.target.hostname;
    const catalog = yield* SubscriptionRef.get(entries);
    if (
      [...catalog].some(
        ([id, entry]) =>
          id !== environmentId &&
          entry.enabled &&
          connectionRoutes(entry).some((route) => {
            const other = Option.getOrNull(route.profile);
            // Disconnect resolves the alias again, so a cached hostname may be stale after a re-pair.
            return (
              other?._tag === "SshConnectionProfile" &&
              (other.target.alias || other.target.hostname) === address &&
              other.target.username === profile.target.username &&
              other.target.port === profile.target.port
            );
          }),
      )
    )
      return;
    yield* ssh.disconnect(profile.target).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not disconnect the managed SSH environment.", {
          environmentId,
          error,
        }),
      ),
      Effect.ignore,
    );
  });

  // Plain HTTP routes are unusable from an HTTPS page, which blocks mixed content.
  const pageLocation: unknown = Reflect.get(globalThis, "location");
  const allowInsecureRoutes = !(
    typeof pageLocation === "object" &&
    pageLocation !== null &&
    "protocol" in pageLocation &&
    pageLocation.protocol === "https:"
  );

  /**
   * Learned routes reuse the active route's credential, so they do not revoke pull request routing
   * trust the way a newly paired address does.
   */
  const learnRoutes = Effect.fn("EnvironmentRegistry.learnRoutes")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly activeRoute: ConnectionRoute;
    readonly reported: ReadonlyArray<ReportedEndpoint>;
  }) {
    // Keep lock acquisition interruptible. Once locked, publish the result of a
    // catalog write even if the session closes while desktop IPC is pending.
    return yield* withLeaseLock(
      input.environmentId,
      Effect.gen(function* () {
        if ((yield* Ref.get(platformEnvironmentIds)).has(input.environmentId)) {
          return Option.none<ConnectionCatalogEntry>();
        }
        const entry = (yield* SubscriptionRef.get(entries)).get(input.environmentId);
        if (entry === undefined) return Option.none<ConnectionCatalogEntry>();
        const routes = mergeLearnedRoutes({
          entry,
          activeRoute: input.activeRoute,
          reported: input.reported,
          allowInsecure: allowInsecureRoutes,
        });
        if (routes === null) return Option.none<ConnectionCatalogEntry>();
        const next = entryWithRoutes(entry, routes);
        const previousProfiles = new Map(
          connectionRoutes(entry).map((route) => [
            connectionRouteId(route.target),
            Option.getOrNull(route.profile),
          ]),
        );
        for (const route of routes) {
          const profile = Option.getOrNull(route.profile);
          if (
            profile === null ||
            previousProfiles.get(connectionRouteId(route.target)) === profile
          ) {
            continue;
          }
          yield* profiles.put(profile);
        }
        yield* registrations.setRoutes(input.environmentId, persistedRoutes(next));
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(input.environmentId);
        if (lease !== undefined) {
          yield* lease.supervisor.updateEntry?.(next) ?? Effect.void;
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(input.environmentId, { ...lease, entry: next }),
          );
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(input.environmentId, next),
        );
        return Option.some(next);
      }).pipe(Effect.uninterruptible),
    ).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not save routes learned from the environment.", {
          environmentId: input.environmentId,
          error,
        }),
      ),
    );
  });

  const removeRoute = Effect.fn("EnvironmentRegistry.removeRoute")(function* (
    environmentId: EnvironmentId,
    routeId: string,
    options?: { readonly isCurrent?: Effect.Effect<boolean>; readonly preserveOwnedData?: boolean },
  ) {
    // One lock for the whole decision: a route registered between "this was
    // the last route" and the removal must not be deleted with it.
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        if (options?.isCurrent !== undefined && !(yield* options.isCurrent)) return;
        const entry = yield* userEntry(environmentId);
        const routes = connectionRoutes(entry);
        const route = routes.find((candidate) => connectionRouteId(candidate.target) === routeId);
        if (route === undefined) return;
        const remaining = routesAfterRemoving(routes, routeId);
        if (remaining.length === 0)
          return yield* removeLocked(environmentId, {
            preserveOwnedData: options?.preserveOwnedData === true,
          });
        const remembered = (yield* Ref.get(lastConnectedRoutes)).get(environmentId);
        if (
          remembered !== undefined &&
          !remaining.some((candidate) => connectionRouteId(candidate.target) === remembered)
        ) {
          yield* forgetLastConnectedRoute(environmentId);
        }
        yield* replaceRoutesLocked(entry, remaining, true);
        const profile = Option.getOrNull(route.profile);
        if (profile !== null && isSshConnectionProfile(profile)) {
          yield* disconnectSsh(environmentId, profile);
        }
      }),
    );
  });

  const reorderRoutes = Effect.fn("EnvironmentRegistry.reorderRoutes")(function* (
    environmentId: EnvironmentId,
    routeIds: ReadonlyArray<string>,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* userEntry(environmentId);
        const routes = connectionRoutes(entry);
        const byId = new Map(routes.map((route) => [connectionRouteId(route.target), route]));
        const reordered = routeIds.flatMap((id) => byId.get(id) ?? []);
        if (reordered.length !== routes.length || new Set(routeIds).size !== routes.length) {
          return yield* new ConnectionBlockedError({
            reason: "configuration",
            ...translatableDetail(msg("The route order must list every saved route once.")),
          });
        }
        if (reordered.every((route, index) => route === routes[index])) return;
        yield* forgetLastConnectedRoute(environmentId);
        yield* registrations.setLastConnectedRoute(environmentId, null);
        yield* replaceRoutesLocked(entry, reordered);
      }),
    );
  });

  const followServerLabel = Effect.fn("EnvironmentRegistry.followServerLabel")(function* (
    environmentId: EnvironmentId,
    reported: string,
  ) {
    return yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (entry === undefined) return Option.none<ConnectionCatalogEntry>();
        const routes = routesWithLabel(connectionRoutes(entry), reported);
        if (routes === null) return Option.none<ConnectionCatalogEntry>();
        const next = entryWithRoutes(entry, routes);
        if (
          !(yield* Ref.get(platformEnvironmentIds)).has(environmentId) ||
          targetIsManaged(entry.target)
        ) {
          yield* registrations.setRoutes(environmentId, persistedRoutes(next));
        }
        // The live service keeps running: only the labels changed.
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(environmentId, { ...lease, entry: next }),
          );
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(environmentId, next),
        );
        return Option.some(next);
      }).pipe(Effect.uninterruptible),
    );
  });

  const removeRelayEnvironments = Effect.fn("EnvironmentRegistry.removeRelayEnvironments")(
    function* () {
      yield* Ref.update(relayGeneration, (current) => current + 1);
      const relayEnvironmentIds = [...(yield* SubscriptionRef.get(entries)).values()]
        .filter((entry) => {
          const routes = connectionRoutes(entry);
          return routesAfterSignOut(routes).length !== routes.length;
        })
        .map((entry) => entry.target.environmentId);

      yield* Effect.forEach(
        relayEnvironmentIds,
        (environmentId) =>
          withLeaseLock(
            environmentId,
            Effect.gen(function* () {
              const entry = yield* userEntry(environmentId);
              const remaining = routesAfterSignOut(connectionRoutes(entry));
              if (remaining.length === 0) return yield* removeLocked(environmentId);
              yield* replaceRoutesLocked(entry, remaining, true);
            }),
          ).pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void })),
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
      // The next sign-in adds every account environment again, removed ones included.
      if ((yield* storage.listRemoved).length > 0) yield* registrations.forgetRemoved;
    },
    (cleanup) => relayAdoptionLock.withPermits(1)(cleanup),
  );

  const retryNow = (environmentId: EnvironmentId) =>
    acquireSupervisor(environmentId).pipe(
      Effect.flatMap((supervisor) => supervisor.retryNow),
      Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }),
      Effect.withSpan("EnvironmentRegistry.retryNow"),
    );
  const setEnabled = Effect.fn("EnvironmentRegistry.setEnabled")(function* (
    environmentId: EnvironmentId,
    enabled: boolean,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        const retryUnsupported = enabled && entry.unsupportedReason !== undefined;
        if (retryUnsupported && !hasSavedBearerRoute(entry)) {
          return yield* new ConnectionBlockedError({
            reason: "unsupported",
            detail: entry.unsupportedReason,
          });
        }
        if (entry.enabled === enabled && !retryUnsupported) {
          return;
        }
        if (targetIsManaged(entry.target)) {
          const target = entry.target;
          const saved = yield* saveConnect("set-connection-enabled", (document) => ({
            ...document,
            selections: document.selections.map((selection) =>
              matchesSelection(selection, target) ? { ...selection, enabled } : selection,
            ),
          }));
          if (saved && !saved.selections.some((selection) => matchesSelection(selection, target)))
            return yield* managedConflict();
        } else if (!(yield* Ref.get(platformEnvironmentIds)).has(environmentId)) {
          yield* registrations.setEnabled(environmentId, enabled);
        }
        // A cached rejection can outlive a server update.
        const { unsupportedReason: _reason, serverUpdateRequired: _update, ...rest } = entry;
        const next: ConnectionCatalogEntry = { ...(retryUnsupported ? rest : entry), enabled };
        // Update the lease in place so the supervisor keeps its generation and
        // durable streams; `installEntryLocked` would tear it down instead.
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
        if (lease !== undefined) {
          yield* enabled ? lease.supervisor.connect : lease.supervisor.disconnect;
        } else if (enabled) {
          yield* createServiceScope(next);
        }
        // The supervisor only owns the RPC session. A managed SSH backend and
        // its tunnel outlive it, so switching off tears those down as well.
        if (!enabled) {
          for (const route of connectionRoutes(entry)) {
            const profile = Option.getOrNull(route.profile);
            if (profile !== null && isSshConnectionProfile(profile)) {
              yield* disconnectSsh(environmentId, profile);
            }
          }
        }
      }),
    );
  });

  const setPinned = Effect.fn("EnvironmentRegistry.setPinned")(function* (
    environmentId: EnvironmentId,
    pinned: boolean,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = yield* getEntry(environmentId);
        if ((entry.pinned === true) === pinned) {
          return;
        }
        yield* registrations.setPinned(environmentId, pinned);
        yield* Ref.update(pinnedEnvironmentIds, (current) => {
          const next = new Set(current);
          if (pinned) next.add(environmentId);
          else next.delete(environmentId);
          return next;
        });
        const { pinned: _previousPinned, ...rest } = entry;
        const next: ConnectionCatalogEntry = pinned ? { ...rest, pinned: true } : rest;
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) => {
            const nextScopes = new Map(current);
            nextScopes.set(environmentId, { ...lease, entry: next });
            return nextScopes;
          });
        }
        yield* SubscriptionRef.update(entries, (current) => {
          const nextEntries = new Map(current);
          nextEntries.set(environmentId, next);
          return nextEntries;
        });
      }).pipe(Effect.uninterruptible),
    );
  });

  const state = Effect.fn("EnvironmentRegistry.state")(function* (environmentId: EnvironmentId) {
    const supervisor = yield* acquireSupervisor(environmentId);
    return yield* SubscriptionRef.get(supervisor.state);
  });
  const stateChanges = (environmentId: EnvironmentId) =>
    followStream(
      environmentId,
      Stream.unwrap(
        EnvironmentSupervisor.EnvironmentSupervisor.pipe(
          Effect.map((supervisor) => SubscriptionRef.changes(supervisor.state)),
        ),
      ),
    );

  yield* Effect.addFinalizer(() =>
    SubscriptionRef.get(serviceScopes).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(current.values(), (lease) => Scope.close(lease.scope, Exit.void), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    ),
  );
  // Mobile reports the status again on every foreground, mostly unchanged.
  yield* connectivity.changes.pipe(
    Stream.runForEach((status) =>
      SubscriptionRef.updateSome(networkStatus, (current) =>
        current === status ? Option.none() : Option.some(status),
      ),
    ),
    Effect.forkScoped,
  );

  const setCompatibility = Effect.fn("EnvironmentRegistry.setCompatibility")(function* (
    environmentId: EnvironmentId,
    error: ConnectionBlockedError | null,
  ) {
    yield* withLeaseLock(
      environmentId,
      Effect.gen(function* () {
        const entry = (yield* SubscriptionRef.get(entries)).get(environmentId);
        if (
          entry === undefined ||
          (entry.unsupportedReason === (error?.message ?? undefined) &&
            entry.serverUpdateRequired === (error?.serverUpdateRequired ?? undefined))
        )
          return;
        const {
          unsupportedReason: _previousReason,
          serverUpdateRequired: _previousUpdateRequired,
          ...rest
        } = entry;
        // Compatibility pauses connections without changing the user's saved on/off choice.
        const next: ConnectionCatalogEntry =
          error === null
            ? rest
            : {
                ...rest,
                unsupportedReason: error.message,
                ...(error.serverUpdateRequired === true ? { serverUpdateRequired: true } : {}),
              };
        const lease = (yield* SubscriptionRef.get(serviceScopes)).get(environmentId);
        if (lease !== undefined) {
          yield* SubscriptionRef.update(serviceScopes, (current) =>
            new Map(current).set(environmentId, { ...lease, entry: next }),
          );
          if (error !== null) yield* lease.supervisor.disconnect;
          else if (next.enabled) yield* lease.supervisor.connect;
        }
        yield* SubscriptionRef.update(entries, (current) =>
          new Map(current).set(environmentId, next),
        );
      }),
    );
  });

  if (Option.isSome(kodeConnect)) {
    const instances = kodeConnect.value;
    yield* Stream.merge(
      SubscriptionRef.changes(instances.state).pipe(Stream.map(() => undefined)),
      SubscriptionRef.changes(instances.authorities).pipe(Stream.map(() => undefined)),
    ).pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(entries);
          for (const entry of current.values()) {
            if (targetIsManaged(entry.target) && !(yield* instances.isCurrent(entry.target))) {
              yield* remove(entry.target.environmentId, entry.target).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not remove inactive Kode Connect authorization.", {
                    error,
                  }),
                ),
              );
            }
          }
        }),
      ),
      Effect.forkScoped,
    );
  }
  return EnvironmentRegistry.of({
    entries,
    networkStatus,
    start,
    register,
    relayGeneration: Ref.get(relayGeneration),
    assertKnownAddress,
    reconcilePlatform,
    remove,
    removeRoute,
    reorderRoutes,
    followServerLabel,
    removeRelayEnvironments,
    retryNow,
    setEnabled,
    setPinned,
    setCompatibility,
    state,
    stateChanges,
    run,
    runStream,
    followStream,
  });
});

export const layer = Layer.effect(EnvironmentRegistry, make);
