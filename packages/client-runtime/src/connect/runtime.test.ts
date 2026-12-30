import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  SshConnectionProfile,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  KodeConnectConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionRouteLabelText } from "../connection/routes.ts";
import { CloudSession } from "../platform/capabilities.ts";
import {
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  registerConnectionInCatalog,
} from "../platform/storageDocument.ts";
import {
  RelayEnvironmentDiscovery,
  type RelayEnvironmentDiscoveryState,
} from "../relay/discovery.ts";
import { ManagedRelayClient } from "../relay/managedRelay.ts";
import { createConnectAtoms, deriveConnectRecoveryState } from "../state/connect.ts";
import {
  ConnectCatalogStore,
  decodeConnectCatalog,
  updateLegacyConnections,
} from "./catalogStore.ts";
import { KodeConnectInstances, type KodeConnectInstanceState } from "./instances.ts";
import {
  ConnectRuntime,
  type ConnectInstanceView,
  type ConnectPendingSelection,
  layer as connectRuntimeLayer,
} from "./runtime.ts";
import { T3ConnectAccess } from "./t3Access.ts";
import {
  activateTestConnectHosts,
  awaitTestDriverConnections,
  awaitTestRegistry,
  awaitTestSnapshot,
  beginTestConnectLogin,
  finishTestConnectLogin,
  makeTestKodeConnectWorld,
  TEST_CONNECT_HOST_A,
  TEST_CONNECT_HOST_B,
  TEST_CONNECT_SERVICE_ID,
  type TestKodeConnectRuntime,
  withTestKodeConnectRuntime,
} from "../../testkit/KodeConnect.ts";

const LOCAL_PRIMARY_ID = EnvironmentId.make("local-primary-mac");
const LOCAL_WSL_ID = EnvironmentId.make("local-wsl-ubuntu");
const LEGACY_BEARER_ID = EnvironmentId.make("legacy-bearer-host");
const SSH_ID = EnvironmentId.make("ssh-host");
const MISMATCHED_KODE_ID = EnvironmentId.make("mismatched-kode-host");
const AVAILABLE_ID = EnvironmentId.make("available-remote-host");

const makeKodeTarget = (environmentId: EnvironmentId, label: string, hostKeyId = "host-key-1") =>
  new KodeConnectConnectionTarget({
    environmentId,
    label,
    endpoint: {
      httpBaseUrl: "https://connect.example.test/host",
      wsBaseUrl: "wss://connect.example.test/host",
    },
    source: {
      instanceId: "inst-1",
      serviceId: "https://connect.example.test",
      serviceKeyId: "service-key-1",
      issuer: "https://connect.example.test",
      subject: "user-1",
      bindingId: `bnd-${environmentId}`,
      hostKeyId,
      proofKeyThumbprint: "proof-1",
    },
    generation: "gen-1",
  });

const makeRelayRecord = (
  environmentId: EnvironmentId,
  label: string,
): RelayClientEnvironmentRecord => ({
  environmentId,
  label,
  endpoint: {
    httpBaseUrl: "https://relay.example.test/env",
    wsBaseUrl: "wss://relay.example.test/env",
    providerKind: "t3_relay",
  },
  linkedAt: "2026-01-01T00:00:00.000Z",
});

const runWithHarness = <A, E>(
  entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
  effect: (runtime: ConnectRuntime["Service"], registered: Array<unknown>) => Effect.Effect<A, E>,
  catalog?: ConnectCatalogStore["Service"],
) =>
  Effect.gen(function* () {
    const registered: Array<unknown> = [];
    const entriesRef = yield* SubscriptionRef.make(entries);
    const officialStateRef = yield* SubscriptionRef.make<RelayEnvironmentDiscoveryState>({
      accountId: "acct-1",
      generation: 1,
      listed: true,
      refreshing: false,
      offline: false,
      error: Option.none(),
      environments: new Map([
        [
          LOCAL_PRIMARY_ID,
          {
            environment: makeRelayRecord(LOCAL_PRIMARY_ID, "Local Mac"),
            availability: "online",
            status: Option.none(),
            error: Option.none(),
          },
        ],
        [
          LOCAL_WSL_ID,
          {
            environment: makeRelayRecord(LOCAL_WSL_ID, "Local WSL"),
            availability: "online",
            status: Option.none(),
            error: Option.none(),
          },
        ],
        [
          LEGACY_BEARER_ID,
          {
            environment: makeRelayRecord(LEGACY_BEARER_ID, "Legacy Bearer"),
            availability: "online",
            status: Option.none(),
            error: Option.none(),
          },
        ],
      ]),
    });
    const kodeStateRef = yield* SubscriptionRef.make<ReadonlyMap<string, KodeConnectInstanceState>>(
      new Map([
        [
          "inst-1",
          {
            instanceId: "inst-1",
            name: "Self-hosted Connect",
            serviceId: "https://connect.example.test",
            enabled: true,
            account: { issuer: "https://connect.example.test", subject: "user-1" },
            listed: true,
            refreshing: false,
            environments: new Map([
              [
                LOCAL_PRIMARY_ID,
                {
                  target: makeKodeTarget(LOCAL_PRIMARY_ID, "Local Mac"),
                  availability: "online",
                },
              ],
              [
                LOCAL_WSL_ID,
                {
                  target: makeKodeTarget(LOCAL_WSL_ID, "Local WSL"),
                  availability: "online",
                },
              ],
              [
                LEGACY_BEARER_ID,
                {
                  target: makeKodeTarget(LEGACY_BEARER_ID, "Legacy Bearer"),
                  availability: "online",
                },
              ],
              [
                SSH_ID,
                {
                  target: makeKodeTarget(SSH_ID, "SSH Host"),
                  availability: "online",
                },
              ],
              [
                MISMATCHED_KODE_ID,
                {
                  target: makeKodeTarget(MISMATCHED_KODE_ID, "Mismatched Host", "host-key-new"),
                  availability: "online",
                },
              ],
              [
                AVAILABLE_ID,
                {
                  target: makeKodeTarget(AVAILABLE_ID, "Remote Host"),
                  availability: "online",
                },
              ],
            ]),
          },
        ],
      ]),
    );
    const officialAccessRef = yield* SubscriptionRef.make({ enabled: true, generation: 1 });

    const testLayer = connectRuntimeLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          catalog ? Layer.succeed(ConnectCatalogStore, catalog) : Layer.empty,
          Layer.succeed(EnvironmentRegistry, {
            entries: entriesRef,
            register: (registration: unknown) =>
              Effect.sync(() => {
                registered.push(registration);
                return true;
              }),
          } as unknown as EnvironmentRegistry["Service"]),
          Layer.succeed(RelayEnvironmentDiscovery, {
            state: officialStateRef,
            refresh: Effect.void,
          }),
          Layer.succeed(ManagedRelayClient, {
            relayUrl: "https://relay.example.test",
            resetTokenCache: Effect.void,
          } as unknown as ManagedRelayClient["Service"]),
          Layer.succeed(CloudSession, {
            identity: Effect.succeedSome({ accountId: "acct-1" }),
            changes: Stream.empty,
          } as unknown as CloudSession["Service"]),
          Layer.succeed(T3ConnectAccess, officialAccessRef),
          Layer.succeed(KodeConnectInstances, {
            state: kodeStateRef,
            authorities: yield* SubscriptionRef.make(new Map()),
          } as unknown as KodeConnectInstances["Service"]),
          Layer.succeed(HttpClient.HttpClient, {} as unknown as HttpClient.HttpClient),
          Digest.layerWebCrypto,
          SecureRandom.layerWebCrypto,
        ),
      ),
    );

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* ConnectRuntime;
        return yield* effect(runtime, registered);
      }).pipe(Effect.provide(testLayer)),
    );
  });

it.effect(
  "a stale official listing cannot reconnect after disable or replace a private selection",
  () =>
    runWithHarness(
      new Map([
        [
          AVAILABLE_ID,
          {
            target: makeKodeTarget(AVAILABLE_ID, "Private"),
            profile: Option.none(),
            enabled: true,
          },
        ],
      ]),
      (runtime, registered) =>
        Effect.gen(function* () {
          const sharedId = LEGACY_BEARER_ID;
          const before = yield* runtime.snapshot();
          yield* runtime.t3.setEnabled(false);
          const after = yield* runtime.snapshot();
          expect(after.find((row) => row.providerId === "kode-connect")).toEqual(
            before.find((row) => row.providerId === "kode-connect"),
          );
          expect(after.find((row) => row.providerId === "t3")?.environments).toEqual([]);
          yield* Effect.flip(runtime.select({ providerId: "t3", environmentId: sharedId }));
          expect(registered).toEqual([]);
          yield* runtime.select({
            providerId: "kode-connect",
            instanceId: "inst-1",
            environmentId: sharedId,
          });
          expect(registered).toMatchObject([
            { _tag: "KodeConnectConnectionRegistration", target: { environmentId: sharedId } },
          ]);
        }),
    ),
);

it.effect(
  "an external official toggle is applied without private key storage or a write back",
  () =>
    runWithHarness(
      new Map(),
      (runtime) =>
        Effect.gen(function* () {
          expect(runtime.managementAvailable).toBe(false);
          const disabled = yield* runtime.t3.enabledChanges.pipe(
            Stream.filter((enabled) => !enabled),
            Stream.runHead,
          );
          expect(disabled).toEqual(Option.some(false));
        }),
      {
        read: Effect.succeed({
          schemaVersion: 3,
          official: { enabled: false, serviceId: "https://relay.example.test" },
          connections: EMPTY_CONNECTION_CATALOG_DOCUMENT,
          instances: [],
          selections: [],
          hostPins: [],
          isolatedEnvironmentIds: [],
          reconnectT3EnvironmentIds: [],
        }),
        externalChanges: Stream.succeed(undefined),
        update: () => Effect.die("external changes must not rewrite the catalog"),
      },
    ),
);

it.effect(
  "only shows a verified mode for the matching Kode binding, independent of its URL",
  () => {
    const target = makeKodeTarget(AVAILABLE_ID, "Host");
    const profile = Option.none();
    expect(connectionRouteLabelText({ target, profile })).toBe("Kode Connect");
    const relay = new KodeConnectConnectionTarget({ ...target, transport: "relay" });
    const direct = new KodeConnectConnectionTarget({
      ...makeKodeTarget(MISMATCHED_KODE_ID, "Other host", "old-key"),
      transport: "direct",
    });
    expect(connectionRouteLabelText({ target: relay, profile })).toBe("Kode Connect · Relay");
    expect(connectionRouteLabelText({ target: direct, profile })).toBe("Kode Connect · Direct");
    return runWithHarness(
      new Map([
        [AVAILABLE_ID, { target: relay, profile, enabled: true }],
        [MISMATCHED_KODE_ID, { target: direct, profile, enabled: true }],
      ]),
      (runtime) =>
        Effect.gen(function* () {
          const kode = (yield* runtime.snapshot()).find(
            (instance) => instance.providerId === "kode-connect",
          );
          expect(
            kode?.environments.find((host) => host.environmentId === AVAILABLE_ID),
          ).toMatchObject({
            selected: true,
            transport: "relay",
          });
          expect(
            kode?.environments.find((host) => host.environmentId === MISMATCHED_KODE_ID)?.transport,
          ).toBeUndefined();
        }),
    );
  },
);

describe("ConnectRuntime local platform entries", () => {
  it.effect(
    "marks local primary and platform-managed entries as local instead of unverified-legacy-identity while preserving real conflicts",
    () => {
      const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
        [
          LOCAL_PRIMARY_ID,
          {
            target: new PrimaryConnectionTarget({
              environmentId: LOCAL_PRIMARY_ID,
              label: "Local Mac",
              httpBaseUrl: "http://127.0.0.1:3773",
              wsBaseUrl: "ws://127.0.0.1:3773/ws",
            }),
            profile: Option.none(),
            enabled: true,
            platformManaged: true,
          },
        ],
        [
          LOCAL_WSL_ID,
          {
            target: new BearerConnectionTarget({
              environmentId: LOCAL_WSL_ID,
              connectionId: "local:wsl-ubuntu",
              label: "Local WSL",
            }),
            profile: Option.none(),
            enabled: true,
            platformManaged: true,
          },
        ],
        [
          LEGACY_BEARER_ID,
          {
            target: new BearerConnectionTarget({
              environmentId: LEGACY_BEARER_ID,
              connectionId: "user-saved-bearer",
              label: "Legacy Bearer",
            }),
            profile: Option.none(),
            enabled: true,
          },
        ],
        [
          SSH_ID,
          {
            target: new SshConnectionTarget({
              environmentId: SSH_ID,
              connectionId: "ssh-devcloud",
              label: "SSH Host",
            }),
            profile: Option.some(
              new SshConnectionProfile({
                environmentId: SSH_ID,
                connectionId: "ssh-devcloud",
                label: "SSH Host",
                target: {
                  alias: "devcloud",
                  hostname: "vm.example.test",
                  username: "developer",
                  port: 36000,
                },
              }),
            ),
            enabled: true,
          },
        ],
        [
          MISMATCHED_KODE_ID,
          {
            target: makeKodeTarget(MISMATCHED_KODE_ID, "Mismatched Host", "host-key-old"),
            profile: Option.none(),
            enabled: true,
          },
        ],
      ]);

      return runWithHarness(entries, (runtime, registered) =>
        Effect.gen(function* () {
          const instances = yield* runtime.snapshot();
          const t3 = instances.find((instance) => instance.providerId === "t3");
          const kode = instances.find((instance) => instance.providerId === "kode-connect");

          expect(
            t3?.environments.find((env) => env.environmentId === LOCAL_PRIMARY_ID),
          ).toMatchObject({
            local: true,
            selected: false,
          });
          expect(
            t3?.environments.find((env) => env.environmentId === LOCAL_PRIMARY_ID)?.conflict,
          ).toBeUndefined();

          expect(t3?.environments.find((env) => env.environmentId === LOCAL_WSL_ID)).toMatchObject({
            local: true,
            selected: false,
          });
          expect(
            t3?.environments.find((env) => env.environmentId === LOCAL_WSL_ID)?.conflict,
          ).toBeUndefined();

          expect(
            t3?.environments.find((env) => env.environmentId === LEGACY_BEARER_ID),
          ).toMatchObject({
            conflict: "unverified-legacy-identity",
            selected: false,
          });
          expect(
            t3?.environments.find((env) => env.environmentId === LEGACY_BEARER_ID)?.local,
          ).toBeUndefined();

          expect(
            kode?.environments.find((env) => env.environmentId === LOCAL_PRIMARY_ID),
          ).toMatchObject({
            local: true,
            selected: false,
          });
          expect(
            kode?.environments.find((env) => env.environmentId === LOCAL_PRIMARY_ID)?.conflict,
          ).toBeUndefined();

          expect(
            kode?.environments.find((env) => env.environmentId === LOCAL_WSL_ID),
          ).toMatchObject({
            local: true,
            selected: false,
          });
          expect(
            kode?.environments.find((env) => env.environmentId === LOCAL_WSL_ID)?.conflict,
          ).toBeUndefined();

          expect(
            kode?.environments.find((env) => env.environmentId === LEGACY_BEARER_ID),
          ).toMatchObject({
            conflict: "unverified-legacy-identity",
            selected: false,
          });
          expect(kode?.environments.find((env) => env.environmentId === SSH_ID)).toMatchObject({
            conflict: "unverified-legacy-identity",
            savedConnection: {
              target: entries.get(SSH_ID)!.target,
              profile: entries.get(SSH_ID)!.profile,
            },
            selected: false,
          });
          expect(
            kode?.environments.find((env) => env.environmentId === MISMATCHED_KODE_ID),
          ).toMatchObject({
            conflict: "host-key-mismatch",
            selected: false,
          });
          expect(
            kode?.environments.find((env) => env.environmentId === AVAILABLE_ID),
          ).toMatchObject({
            selected: false,
          });
          expect(
            kode?.environments.find((env) => env.environmentId === AVAILABLE_ID)?.local,
          ).toBeUndefined();
          expect(
            kode?.environments.find((env) => env.environmentId === AVAILABLE_ID)?.conflict,
          ).toBeUndefined();

          // Selecting a local platform entry is a safe no-op rather than an identity conflict.
          expect(
            yield* runtime.select({
              providerId: "kode-connect",
              instanceId: "inst-1",
              environmentId: LOCAL_PRIMARY_ID,
            }),
          ).toBe(false);
          expect(
            yield* runtime.select({
              providerId: "t3",
              environmentId: LOCAL_WSL_ID,
            }),
          ).toBe(false);
          expect(registered).toEqual([]);
        }),
      );
    },
  );
});

const expireTestSession = (harness: TestKodeConnectRuntime, instanceId: string) =>
  Effect.gen(function* () {
    harness.world.server.directoryProblem = "invalid_token";
    yield* harness.instances.refresh(instanceId);
    yield* awaitTestSnapshot(harness.runtime, (rows) =>
      rows.some((row) => row.id === instanceId && row.reauthRequired === true),
    );
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        harness.world.server.directoryProblem = undefined;
      }),
    ),
  );

describe("Kode Connect reauthentication lifecycle", () => {
  it.effect(
    "retires live authority on invalid_token, survives restart, and reconnects the same-account host after re-login",
    () =>
      Effect.gen(function* () {
        const world = yield* makeTestKodeConnectWorld();
        const expired = yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const { instanceId } = yield* activateTestConnectHosts(harness);
            const active = yield* harness.catalog.read;
            const stored = active.instances.find((value) => value.instanceId === instanceId)!;
            const keyId = stored.account!.keyId;
            const refreshToken = stored.account!.refreshToken;
            const selection = active.selections.find(
              (value) => value.environmentId === TEST_CONNECT_HOST_A,
            )!;
            const activeEntry = (yield* SubscriptionRef.get(harness.registry.entries)).get(
              TEST_CONNECT_HOST_A,
            )!;
            expect(activeEntry.target._tag).toBe("KodeConnectConnectionTarget");
            const selectionId =
              activeEntry.target._tag === "KodeConnectConnectionTarget"
                ? activeEntry.target.selectionId
                : undefined;
            expect(selectionId).toBeDefined();
            expect(
              (yield* SubscriptionRef.get(harness.instances.authorities)).get(TEST_CONNECT_HOST_A),
            ).toBe(selectionId);

            yield* expireTestSession(harness, instanceId);
            yield* awaitTestRegistry(
              harness.registry,
              (entries) => !entries.has(TEST_CONNECT_HOST_A),
            );
            yield* awaitTestDriverConnections(world, 0);

            const dormant = yield* harness.catalog.read;
            const dormantInstance = dormant.instances.find(
              (value) => value.instanceId === instanceId,
            )!;
            expect(dormantInstance.account).toBeUndefined();
            expect(dormantInstance.reauthAccount).toMatchObject({
              issuer: TEST_CONNECT_SERVICE_ID,
              subject: "user-1",
              keyId,
              proofKeyThumbprint: stored.account!.proofKeyThumbprint,
            });
            expect(dormant.selections).toEqual([selection]);
            expect(world.catalogRaw.raw).not.toContain(refreshToken);
            expect(
              (yield* SubscriptionRef.get(harness.instances.authorities)).get(TEST_CONNECT_HOST_A),
            ).toBe(`retired:${selectionId}`);

            const row = (yield* harness.runtime.snapshot()).find(
              (value) => value.id === instanceId,
            );
            expect(row?.reauthRequired).toBe(true);
            expect(row?.pendingSelections).toEqual([
              {
                environmentId: TEST_CONNECT_HOST_A,
                label: "Alpha",
                enabled: true,
                source: selection.source,
              },
            ]);
            return { instanceId, keyId, selection, selectionId };
          }),
        );

        yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const restarted = yield* harness.runtime.snapshot();
            const row = restarted.find((value) => value.id === expired.instanceId);
            expect(row?.reauthRequired).toBe(true);
            expect(row?.pendingSelections?.map(({ environmentId }) => environmentId)).toEqual([
              TEST_CONNECT_HOST_A,
            ]);
            expect(
              (yield* harness.catalog.read).instances.find(
                (value) => value.instanceId === expired.instanceId,
              )?.account,
            ).toBeUndefined();

            yield* beginTestConnectLogin(harness, {
              instanceId: expired.instanceId,
            });
            const pending = (yield* harness.catalog.read).pendingLogins ?? [];
            expect(pending).toHaveLength(1);
            expect(pending[0]?.keyId).toBe(expired.keyId);
            yield* harness.runtime.kodeConnect.cancelLogin(expired.instanceId);
            const cancelled = yield* harness.catalog.read;
            expect(cancelled.pendingLogins ?? []).toEqual([]);
            expect(
              cancelled.instances.find((value) => value.instanceId === expired.instanceId)
                ?.reauthAccount?.keyId,
            ).toBe(expired.keyId);
            expect(cancelled.selections).toEqual([expired.selection]);
            expect(world.keys.store.has(expired.keyId)).toBe(true);

            const secondAttempt = yield* beginTestConnectLogin(harness, {
              instanceId: expired.instanceId,
            });
            yield* finishTestConnectLogin(harness, {
              instanceId: expired.instanceId,
              state: secondAttempt.state,
            });
            yield* awaitTestRegistry(harness.registry, (entries) =>
              entries.has(TEST_CONNECT_HOST_A),
            );
            yield* awaitTestDriverConnections(world, 1);

            const restored = yield* harness.catalog.read;
            const restoredInstance = restored.instances.find(
              (value) => value.instanceId === expired.instanceId,
            )!;
            expect(restoredInstance.account?.keyId).toBe(expired.keyId);
            expect(restoredInstance.reauthAccount).toBeUndefined();
            expect(restored.selections).toEqual([expired.selection]);
            const entry = (yield* SubscriptionRef.get(harness.registry.entries)).get(
              TEST_CONNECT_HOST_A,
            )!;
            const newSelectionId =
              entry.target._tag === "KodeConnectConnectionTarget"
                ? entry.target.selectionId
                : undefined;
            expect(newSelectionId).toBeDefined();
            expect(newSelectionId).not.toBe(expired.selectionId);
            expect(
              (yield* SubscriptionRef.get(harness.instances.authorities)).get(TEST_CONNECT_HOST_A),
            ).toBe(newSelectionId);
            const activeRow = (yield* harness.runtime.snapshot()).find(
              (value) => value.id === expired.instanceId,
            );
            expect(activeRow?.reauthRequired).toBeUndefined();
            expect(activeRow?.account).toEqual({
              subject: "user-1",
              issuer: TEST_CONNECT_SERVICE_ID,
            });
          }),
        );
      }),
  );

  it.effect(
    "expires on invalid_grant, keeps offline selections until online, and drops permission-denied hosts",
    () =>
      Effect.gen(function* () {
        const world = yield* makeTestKodeConnectWorld({ accessTokenTtlSeconds: 1 });
        yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const { instanceId } = yield* activateTestConnectHosts(harness);
            world.server.hostStatuses.set(TEST_CONNECT_HOST_A, "offline");
            world.server.refreshMode = "invalid_grant";
            yield* harness.instances.refresh(instanceId);
            yield* awaitTestSnapshot(harness.runtime, (rows) =>
              rows.some((row) => row.id === instanceId && row.reauthRequired === true),
            );
            world.server.refreshMode = "ok";
            yield* awaitTestDriverConnections(world, 0);
            expect((yield* harness.catalog.read).selections).toHaveLength(1);

            yield* finishTestConnectLogin(harness, { instanceId });
            yield* awaitTestSnapshot(harness.runtime, (rows) => {
              const row = rows.find((value) => value.id === instanceId);
              return (
                row?.listed === true &&
                row.environments.some(
                  (environment) =>
                    environment.environmentId === TEST_CONNECT_HOST_A &&
                    environment.availability === "offline",
                )
              );
            });
            expect(
              (yield* harness.catalog.read).selections.map(({ environmentId }) => environmentId),
            ).toEqual([TEST_CONNECT_HOST_A]);
            expect(
              (yield* SubscriptionRef.get(harness.registry.entries)).has(TEST_CONNECT_HOST_A),
            ).toBe(false);

            world.server.hostStatuses.set(TEST_CONNECT_HOST_A, "online");
            yield* harness.instances.refresh(instanceId);
            yield* awaitTestRegistry(harness.registry, (entries) =>
              entries.has(TEST_CONNECT_HOST_A),
            );
            yield* awaitTestDriverConnections(world, 1);

            world.server.hostStatuses.set(TEST_CONNECT_HOST_A, "permission");
            yield* harness.instances.refresh(instanceId);
            yield* awaitTestSnapshot(
              harness.runtime,
              (rows) => rows.find((row) => row.id === instanceId)?.pendingSelections?.length === 0,
            );
            yield* awaitTestRegistry(
              harness.registry,
              (entries) => !entries.has(TEST_CONNECT_HOST_A),
            );
            yield* awaitTestDriverConnections(world, 0);
            const afterDenied = yield* harness.catalog.read;
            expect(afterDenied.selections).toEqual([]);
            expect(afterDenied.hostPins).toHaveLength(1);
            const deniedInstance = afterDenied.instances.find(
              (value) => value.instanceId === instanceId,
            );
            expect(deniedInstance?.account).toBeDefined();
            expect(deniedInstance?.reauthAccount).toBeUndefined();

            world.server.hostStatuses.set(TEST_CONNECT_HOST_A, "online");
            yield* harness.instances.refresh(instanceId);
            yield* awaitTestSnapshot(
              harness.runtime,
              (rows) => rows.find((row) => row.id === instanceId)?.refreshing === false,
            );
            expect((yield* harness.catalog.read).selections).toEqual([]);
            expect(
              (yield* SubscriptionRef.get(harness.registry.entries)).has(TEST_CONNECT_HOST_A),
            ).toBe(false);
          }),
        );
      }),
  );

  it.effect("purges saved selections when re-login changes the account subject or proof key", () =>
    Effect.gen(function* () {
      const changedAccountWorld = yield* makeTestKodeConnectWorld();
      yield* withTestKodeConnectRuntime(changedAccountWorld, (harness) =>
        Effect.gen(function* () {
          const { instanceId } = yield* activateTestConnectHosts(harness);
          const before = (yield* harness.catalog.read).instances.find(
            (value) => value.instanceId === instanceId,
          )!;
          const keyId = before.account!.keyId;
          yield* expireTestSession(harness, instanceId);
          yield* awaitTestDriverConnections(changedAccountWorld, 0);

          changedAccountWorld.server.subject = "user-2";
          yield* finishTestConnectLogin(harness, { instanceId });
          const after = yield* harness.catalog.read;
          const instance = after.instances.find((value) => value.instanceId === instanceId)!;
          expect(instance.account).toMatchObject({ subject: "user-2", keyId });
          expect(instance.reauthAccount).toBeUndefined();
          expect(after.selections).toEqual([]);
          yield* awaitTestSnapshot(harness.runtime, (rows) => {
            const row = rows.find((value) => value.id === instanceId);
            return (
              row?.account?.subject === "user-2" &&
              row.pendingSelections?.length === 0 &&
              row.reauthRequired === undefined
            );
          });
          expect(
            (yield* SubscriptionRef.get(harness.registry.entries)).has(TEST_CONNECT_HOST_A),
          ).toBe(false);
        }),
      );

      const changedKeyWorld = yield* makeTestKodeConnectWorld();
      yield* withTestKodeConnectRuntime(changedKeyWorld, (harness) =>
        Effect.gen(function* () {
          const { instanceId } = yield* activateTestConnectHosts(harness);
          const before = (yield* harness.catalog.read).instances.find(
            (value) => value.instanceId === instanceId,
          )!;
          const oldKeyId = before.account!.keyId;
          const oldThumbprint = before.account!.proofKeyThumbprint;
          yield* expireTestSession(harness, instanceId);
          yield* awaitTestDriverConnections(changedKeyWorld, 0);
          changedKeyWorld.keys.store.delete(oldKeyId);

          const firstAttempt = yield* beginTestConnectLogin(harness, { instanceId });
          const pending = (yield* harness.catalog.read).pendingLogins?.[0];
          expect(pending?.keyId).not.toBe(oldKeyId);
          yield* finishTestConnectLogin(harness, {
            instanceId,
            state: firstAttempt.state,
          });
          const after = yield* harness.catalog.read;
          const instance = after.instances.find((value) => value.instanceId === instanceId)!;
          expect(instance.account?.keyId).toBe(pending?.keyId);
          expect(instance.account?.proofKeyThumbprint).not.toBe(oldThumbprint);
          expect(instance.reauthAccount).toBeUndefined();
          expect(after.selections).toEqual([]);
          expect(changedKeyWorld.keys.store.has(pending!.keyId)).toBe(true);
          yield* awaitTestSnapshot(harness.runtime, (rows) => {
            const row = rows.find((value) => value.id === instanceId);
            return (
              row?.listed === true &&
              row.pendingSelections?.length === 0 &&
              row.reauthRequired === undefined
            );
          });
          expect(
            (yield* SubscriptionRef.get(harness.registry.entries)).has(TEST_CONNECT_HOST_A),
          ).toBe(false);
        }),
      );
    }),
  );

  it.effect(
    "clears a dormant account and its selections on explicit sign-out, disable, and remove",
    () =>
      Effect.gen(function* () {
        for (const action of ["sign-out", "disable", "remove"] as const) {
          const world = yield* makeTestKodeConnectWorld();
          yield* withTestKodeConnectRuntime(world, (harness) =>
            Effect.gen(function* () {
              const { instanceId } = yield* activateTestConnectHosts(harness);
              const keyId = (yield* harness.catalog.read).instances[0]!.account!.keyId;
              yield* expireTestSession(harness, instanceId);
              yield* awaitTestDriverConnections(world, 0);

              if (action === "sign-out") yield* harness.runtime.kodeConnect.signOut(instanceId);
              else if (action === "disable")
                yield* harness.runtime.kodeConnect.setEnabled(instanceId, false);
              else yield* harness.runtime.kodeConnect.remove(instanceId);

              yield* awaitTestSnapshot(harness.runtime, (rows) => {
                const row = rows.find((value) => value.id === instanceId);
                return action === "remove"
                  ? row === undefined
                  : row?.reauthRequired === undefined && row?.reauthAccount === undefined;
              });
              const after = yield* harness.catalog.read;
              expect(after.selections).toEqual([]);
              const stored = after.instances.find((value) => value.instanceId === instanceId);
              if (action === "remove") {
                expect(stored).toBeUndefined();
                expect(world.keys.store.has(keyId)).toBe(false);
              } else if (action === "sign-out") {
                expect(stored).toMatchObject({ enabled: true, rememberedKeyId: keyId });
                expect(stored?.reauthAccount).toBeUndefined();
                expect(stored?.account).toBeUndefined();
                expect(world.keys.store.has(keyId)).toBe(true);
              } else {
                expect(stored).toMatchObject({ enabled: false });
                expect(stored?.reauthAccount).toBeUndefined();
                expect(stored?.rememberedKeyId).toBeUndefined();
                expect(world.keys.store.has(keyId)).toBe(false);
              }
            }),
          );
        }
      }),
  );

  it.effect(
    "removes one dormant host selection by exact source and updates the snapshot immediately",
    () =>
      Effect.gen(function* () {
        const world = yield* makeTestKodeConnectWorld({
          environments: [
            { environmentId: TEST_CONNECT_HOST_A, label: "Alpha" },
            { environmentId: TEST_CONNECT_HOST_B, label: "Beta" },
          ],
        });
        yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const { instanceId } = yield* activateTestConnectHosts(harness, [
              TEST_CONNECT_HOST_A,
              TEST_CONNECT_HOST_B,
            ]);
            yield* expireTestSession(harness, instanceId);
            yield* awaitTestDriverConnections(world, 0);
            const dormant = yield* harness.catalog.read;
            const selectionA = dormant.selections.find(
              (value) => value.environmentId === TEST_CONNECT_HOST_A,
            )!;
            const selectionB = dormant.selections.find(
              (value) => value.environmentId === TEST_CONNECT_HOST_B,
            )!;

            yield* harness.runtime.removeSelection({
              environmentId: TEST_CONNECT_HOST_B,
              source: selectionA.source,
            });
            expect((yield* harness.catalog.read).selections).toEqual([selectionA, selectionB]);

            const initial = yield* Deferred.make<void>();
            const updated = yield* Deferred.make<void>();
            const watch = yield* harness.runtime.changes.pipe(
              Stream.runForEach((rows) => {
                const row = rows.find((value) => value.id === instanceId);
                if (row?.pendingSelections?.length === 2)
                  return Deferred.succeed(initial, undefined).pipe(Effect.asVoid);
                if (row?.pendingSelections?.length === 1)
                  return Deferred.succeed(updated, undefined).pipe(Effect.asVoid);
                return Effect.void;
              }),
              Effect.forkChild,
            );
            yield* Effect.gen(function* () {
              yield* Deferred.await(initial);
              yield* harness.runtime.removeSelection({
                environmentId: TEST_CONNECT_HOST_A,
                source: selectionA.source,
              });
              yield* Deferred.await(updated);
            }).pipe(Effect.ensuring(Fiber.interrupt(watch)));

            const after = yield* harness.catalog.read;
            expect(after.selections).toEqual([selectionB]);
            expect(after.hostPins.map((pin) => pin.environmentId)).toEqual([
              TEST_CONNECT_HOST_A,
              TEST_CONNECT_HOST_B,
            ]);
            expect(
              after.instances.find((value) => value.instanceId === instanceId)?.reauthAccount,
            ).toBeDefined();
            expect(
              (yield* harness.runtime.snapshot()).find((value) => value.id === instanceId)
                ?.pendingSelections,
            ).toEqual([
              {
                environmentId: TEST_CONNECT_HOST_B,
                label: "Beta",
                enabled: true,
                source: selectionB.source,
              },
            ]);
          }),
        );
      }),
  );

  it.effect("a delayed failed refresh cannot expire a newer login written by another client", () =>
    Effect.gen(function* () {
      const world = yield* makeTestKodeConnectWorld({ accessTokenTtlSeconds: 1 });
      yield* withTestKodeConnectRuntime(world, (harnessA) =>
        Effect.gen(function* () {
          const { instanceId } = yield* activateTestConnectHosts(harnessA);
          const oldKeyId = (yield* harnessA.catalog.read).instances.find(
            (value) => value.instanceId === instanceId,
          )!.account!.keyId;
          const refreshStarted = yield* Deferred.make<void>();
          const releaseRefresh = yield* Deferred.make<void>();
          world.server.refreshMode = "delayed_invalid_grant";
          world.server.refreshStarted = refreshStarted;
          world.server.releaseRefresh = releaseRefresh;
          const refreshFiber = yield* harnessA.instances
            .refresh(instanceId)
            .pipe(Effect.forkScoped);
          yield* Deferred.await(refreshStarted);
          world.server.refreshMode = "ok";

          yield* withTestKodeConnectRuntime(world, (harnessB) =>
            Effect.gen(function* () {
              yield* finishTestConnectLogin(harnessB, { instanceId });
              const newer = (yield* harnessB.catalog.read).instances.find(
                (value) => value.instanceId === instanceId,
              )!;
              const newKeyId = newer.account!.keyId;
              const newLoginId = newer.account!.loginId;
              expect(newKeyId).not.toBe(oldKeyId);

              yield* Deferred.succeed(releaseRefresh, undefined);
              yield* Fiber.join(refreshFiber);

              const stored = (yield* harnessB.catalog.read).instances.find(
                (value) => value.instanceId === instanceId,
              )!;
              expect(stored.account?.keyId).toBe(newKeyId);
              expect(stored.account?.loginId).toBe(newLoginId);
              expect(stored.account?.refreshToken).toBeDefined();
              expect(stored.reauthAccount).toBeUndefined();
              const rowB = (yield* harnessB.runtime.snapshot()).find(
                (value) => value.id === instanceId,
              );
              expect(rowB?.reauthRequired).toBeUndefined();
              expect(rowB?.account).toBeDefined();
              const rowA = (yield* harnessA.runtime.snapshot()).find(
                (value) => value.id === instanceId,
              );
              expect(rowA?.reauthRequired).toBeUndefined();
              expect(rowA?.account).toBeDefined();
            }),
          );
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              world.server.refreshMode = "ok";
              if (world.server.releaseRefresh)
                yield* Deferred.succeed(world.server.releaseRefresh, undefined).pipe(Effect.ignore);
              world.server.refreshStarted = undefined;
              world.server.releaseRefresh = undefined;
            }),
          ),
        ),
      );

      yield* withTestKodeConnectRuntime(world, (harness) =>
        Effect.gen(function* () {
          const row = (yield* harness.runtime.snapshot()).find(
            (value) => value.providerId === "kode-connect",
          );
          expect(row?.account).toEqual({
            subject: "user-1",
            issuer: TEST_CONNECT_SERVICE_ID,
          });
          expect(row?.reauthRequired).toBeUndefined();
          expect(row?.pendingSelections).toEqual([]);
        }),
      );
    }),
  );

  it.effect("keeps disabled selections disabled and does not force reauthentication recovery", () =>
    Effect.gen(function* () {
      const world = yield* makeTestKodeConnectWorld({
        environments: [
          { environmentId: TEST_CONNECT_HOST_A, label: "Alpha" },
          { environmentId: TEST_CONNECT_HOST_B, label: "Beta" },
        ],
      });
      yield* withTestKodeConnectRuntime(world, (harness) =>
        Effect.gen(function* () {
          const first = yield* activateTestConnectHosts(harness, [TEST_CONNECT_HOST_A]);
          yield* harness.registry.setEnabled(TEST_CONNECT_HOST_A, false);
          yield* awaitTestDriverConnections(world, 0);
          const second = yield* activateTestConnectHosts(harness, [TEST_CONNECT_HOST_B]);
          yield* awaitTestDriverConnections(world, 1);

          yield* expireTestSession(harness, first.instanceId);
          yield* awaitTestDriverConnections(world, 1);
          const expired = (yield* harness.runtime.snapshot()).find(
            (value) => value.id === first.instanceId,
          );
          expect(expired?.reauthRequired).toBe(true);
          expect(expired?.pendingSelections).toMatchObject([
            { environmentId: TEST_CONNECT_HOST_A, enabled: false },
          ]);
          expect(deriveConnectRecoveryState(yield* harness.runtime.snapshot(), true)).toEqual({
            status: "none",
          });

          yield* finishTestConnectLogin(harness, { instanceId: first.instanceId });
          yield* awaitTestRegistry(harness.registry, (entries) => entries.has(TEST_CONNECT_HOST_A));
          expect(
            (yield* SubscriptionRef.get(harness.registry.entries)).get(TEST_CONNECT_HOST_A)
              ?.enabled,
          ).toBe(false);
          expect(yield* SubscriptionRef.get(world.driver.active)).toBe(1);
          const after = yield* harness.catalog.read;
          expect(
            after.selections.find((value) => value.environmentId === TEST_CONNECT_HOST_A)?.enabled,
          ).toBe(false);
          expect(deriveConnectRecoveryState(yield* harness.runtime.snapshot(), true)).toEqual({
            status: "none",
          });
          expect(
            (yield* harness.runtime.snapshot()).find((value) => value.id === first.instanceId)
              ?.reauthRequired,
          ).toBeUndefined();
          expect(second.instanceId).not.toBe(first.instanceId);
        }),
      );
    }),
  );

  it.effect("replaces a conflicting dormant selection cleanly on manual LAN pairing", () =>
    Effect.gen(function* () {
      const world = yield* makeTestKodeConnectWorld();
      yield* withTestKodeConnectRuntime(world, (harness) =>
        Effect.gen(function* () {
          const { instanceId } = yield* activateTestConnectHosts(harness);
          yield* expireTestSession(harness, instanceId);
          yield* awaitTestDriverConnections(world, 0);
          const dormant = yield* harness.catalog.read;

          const bearer = new BearerConnectionRegistration({
            target: new BearerConnectionTarget({
              environmentId: TEST_CONNECT_HOST_A,
              label: "Alpha LAN",
              connectionId: "lan:alpha",
            }),
            profile: new BearerConnectionProfile({
              connectionId: "lan:alpha",
              environmentId: TEST_CONNECT_HOST_A,
              label: "Alpha LAN",
              httpBaseUrl: "http://192.168.1.10:3773",
              wsBaseUrl: "ws://192.168.1.10:3773",
            }),
            credential: new BearerConnectionCredential({ token: "lan-token" }),
          });
          yield* harness.catalog.update((document) =>
            updateLegacyConnections(
              document,
              registerConnectionInCatalog(document.connections, bearer),
            ),
          );

          const raw = world.catalogRaw.raw;
          expect(raw).not.toBeNull();
          const decoded = yield* decodeConnectCatalog(raw!);
          expect(decoded.selections).toEqual([]);
          expect(decoded.hostPins).toEqual(dormant.hostPins);
          expect(decoded.isolatedEnvironmentIds).toContain(TEST_CONNECT_HOST_A);
          expect(
            decoded.instances.find((value) => value.instanceId === instanceId)?.reauthAccount,
          ).toBeDefined();

          yield* harness.registry.register(bearer);
          yield* awaitTestSnapshot(harness.runtime, (rows) =>
            rows.some((row) => row.id === instanceId && row.pendingSelections?.length === 0),
          );
          expect(
            (yield* SubscriptionRef.get(harness.registry.entries)).get(TEST_CONNECT_HOST_A)?.target
              ._tag,
          ).toBe("BearerConnectionTarget");
        }),
      );
    }),
  );
});

const recoverySource = (
  environmentId: EnvironmentId,
  instanceId = "inst-1",
): ConnectPendingSelection["source"] => ({
  instanceId,
  serviceId: TEST_CONNECT_SERVICE_ID,
  serviceKeyId: "service-key",
  issuer: TEST_CONNECT_SERVICE_ID,
  subject: "user-1",
  bindingId: `binding-${environmentId}`,
  hostKeyId: "host-key",
  proofKeyThumbprint: "proof-key-thumbprint",
});

const recoveryDirectoryView = (
  environmentId: EnvironmentId,
  availability: ConnectInstanceView["environments"][number]["availability"],
  selected = false,
): ConnectInstanceView["environments"][number] => ({
  environmentId,
  label: `Host ${environmentId}`,
  endpoint: {
    httpBaseUrl: `https://host.example.test/${environmentId}`,
    wsBaseUrl: `wss://host.example.test/${environmentId}`,
  },
  availability,
  source: { providerId: "kode-connect", ...recoverySource(environmentId) },
  selected,
});

const recoveryView = (overrides: Partial<ConnectInstanceView> = {}): ConnectInstanceView => ({
  id: "inst-1",
  name: "Private Connect",
  providerId: "kode-connect",
  serviceId: TEST_CONNECT_SERVICE_ID,
  enabled: true,
  environments: [],
  listed: true,
  refreshing: false,
  ...overrides,
});

const recoveryPending = (
  environmentId: EnvironmentId,
  label: string,
  enabled = true,
): ConnectPendingSelection => ({
  environmentId,
  label,
  enabled,
  source: recoverySource(environmentId),
});

describe("Connect recovery state", () => {
  it("distinguishes loading, reauth-required, select-host, and none", () => {
    const dormant = recoveryView({
      reauthRequired: true,
      reauthAccount: { subject: "user-1", issuer: TEST_CONNECT_SERVICE_ID },
      pendingSelections: [
        recoveryPending(TEST_CONNECT_HOST_A, "Alpha"),
        recoveryPending(TEST_CONNECT_HOST_B, "Beta", false),
      ],
    });
    expect(deriveConnectRecoveryState([dormant], false)).toEqual({ status: "loading" });
    expect(deriveConnectRecoveryState([dormant], true)).toEqual({
      status: "reauth-required",
      instances: [
        {
          instanceId: "inst-1",
          name: "Private Connect",
          pendingHostLabels: ["Alpha"],
        },
      ],
    });
    expect(
      deriveConnectRecoveryState(
        [
          recoveryView({
            reauthRequired: true,
            pendingSelections: [recoveryPending(TEST_CONNECT_HOST_A, "Alpha", false)],
          }),
          recoveryView({
            id: "inst-2",
            environments: [recoveryDirectoryView(TEST_CONNECT_HOST_B, "online", true)],
          }),
        ],
        true,
      ),
    ).toEqual({ status: "none" });
    expect(
      deriveConnectRecoveryState(
        [
          recoveryView({
            reauthRequired: true,
            pendingSelections: [recoveryPending(TEST_CONNECT_HOST_A, "Alpha")],
          }),
          recoveryView({
            id: "inst-2",
            environments: [recoveryDirectoryView(TEST_CONNECT_HOST_B, "online", true)],
          }),
        ],
        true,
      ),
    ).toEqual({
      status: "reauth-required",
      instances: [{ instanceId: "inst-1", name: "Private Connect", pendingHostLabels: ["Alpha"] }],
    });
    expect(
      deriveConnectRecoveryState(
        [
          recoveryView({
            account: { subject: "user-1", issuer: TEST_CONNECT_SERVICE_ID },
            environments: [recoveryDirectoryView(TEST_CONNECT_HOST_A, "online")],
          }),
        ],
        true,
      ),
    ).toEqual({ status: "select-host" });
    expect(
      deriveConnectRecoveryState(
        [
          recoveryView({
            account: { subject: "user-1", issuer: TEST_CONNECT_SERVICE_ID },
            environments: [recoveryDirectoryView(TEST_CONNECT_HOST_A, "online", true)],
          }),
        ],
        true,
      ),
    ).toEqual({ status: "none" });
    expect(
      deriveConnectRecoveryState(
        [
          recoveryView({
            enabled: false,
            reauthRequired: true,
            pendingSelections: [recoveryPending(TEST_CONNECT_HOST_A, "Alpha")],
          }),
        ],
        true,
      ),
    ).toEqual({ status: "none" });
  });

  it.effect("marks the Connect snapshot ready only after its first emission", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const views: ReadonlyArray<ConnectInstanceView> = [];
      const removed: Array<Parameters<ConnectRuntime["Service"]["removeSelection"]>[0]> = [];
      const runtimeLayer = Layer.succeed(ConnectRuntime, {
        changes: Stream.fromEffect(Deferred.await(release).pipe(Effect.as(views))),
        managementAvailable: false,
        removeSelection: (selection: Parameters<ConnectRuntime["Service"]["removeSelection"]>[0]) =>
          Effect.sync(() => {
            removed.push(selection);
          }),
        t3: { enabledChanges: Stream.empty, setEnabled: () => Effect.void },
      } as unknown as ConnectRuntime["Service"]);
      const atoms = createConnectAtoms(Atom.runtime(runtimeLayer));
      const registry = AtomRegistry.make();
      const ready = yield* Queue.unbounded<boolean>();
      const unsubscribe = registry.subscribe(atoms.isReady, (value) => {
        if (value) Queue.offerUnsafe(ready, value);
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          registry.dispose();
        }),
      );

      expect(registry.get(atoms.isReady)).toBe(false);
      expect(registry.get(atoms.instances)).toEqual([]);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Queue.take(ready)).toBe(true);
      expect(registry.get(atoms.isReady)).toBe(true);

      const selection = {
        environmentId: TEST_CONNECT_HOST_A,
        source: recoverySource(TEST_CONNECT_HOST_A),
      };
      expect(yield* atoms.removeSelection.run(registry, selection)).toBeUndefined();
      expect(removed).toEqual([selection]);
    }),
  );

  it.effect(
    "refreshes peerRelaySupported for an existing Connect login after the service advertises peer-relay-v1",
    () =>
      Effect.gen(function* () {
        const world = yield* makeTestKodeConnectWorld();
        const instanceId = yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const { instanceId } = yield* activateTestConnectHosts(harness);
            const initial = yield* awaitTestSnapshot(harness.runtime, (rows) =>
              rows.some((row) => row.id === instanceId && row.listed),
            );
            expect(initial.find((row) => row.id === instanceId)?.peerRelaySupported).toBe(
              undefined,
            );
            return instanceId;
          }),
        );

        const [v1, ...rest] = world.server.discovery.versions;
        (
          world.server as {
            discovery: typeof world.server.discovery;
          }
        ).discovery = {
          ...world.server.discovery,
          versions: [{ ...v1!, capabilities: [...v1!.capabilities, "peer-relay-v1"] }, ...rest],
        };

        yield* withTestKodeConnectRuntime(world, (harness) =>
          Effect.gen(function* () {
            const upgraded = yield* awaitTestSnapshot(harness.runtime, (rows) =>
              rows.some((row) => row.id === instanceId && row.peerRelaySupported === true),
            );
            expect(upgraded.find((row) => row.id === instanceId)?.peerRelaySupported).toBe(true);
          }),
        );
      }),
  );
});
