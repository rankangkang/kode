import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import { SshConnectionProfile, type ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  KodeConnectConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionRouteLabelText } from "../connection/routes.ts";
import { CloudSession } from "../platform/capabilities.ts";
import { EMPTY_CONNECTION_CATALOG_DOCUMENT } from "../platform/storageDocument.ts";
import {
  RelayEnvironmentDiscovery,
  type RelayEnvironmentDiscoveryState,
} from "../relay/discovery.ts";
import { ManagedRelayClient } from "../relay/managedRelay.ts";
import { ConnectCatalogStore } from "./catalogStore.ts";
import { KodeConnectInstances, type KodeConnectInstanceState } from "./instances.ts";
import { ConnectRuntime, layer as connectRuntimeLayer } from "./runtime.ts";
import { T3ConnectAccess } from "./t3Access.ts";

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
          schemaVersion: 2,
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
