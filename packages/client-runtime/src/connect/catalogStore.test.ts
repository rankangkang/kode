import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KODE_CONNECT_AUTH_PROFILE,
  KODE_CONNECT_ENVIRONMENT_PROFILE,
} from "@t3tools/contracts/kode-connect";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import vectors from "../../../../docs/connect/experimental-v1.vectors.json" with { type: "json" };
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  RelayConnectionRegistration,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
} from "../platform/storageDocument.ts";
import {
  type ConnectCatalogDocument,
  type ConnectCatalogBackend,
  catalogStorageError,
  ConnectCatalogDocument as ConnectCatalogDocumentSchema,
  ownsConnectSource,
  makeConnectCatalogStore,
  updateLegacyConnections,
  decodeConnectCatalog,
  setOfficialConnectEnabled,
  replaceConnectInstance,
  type StoredConnectInstance,
  type StoredConnectSelection,
} from "./catalogStore.ts";
import baseline from "./legacyCatalog.fixture.json" with { type: "json" };
import { kodeSessionStore, officialSettings } from "./providerCatalog.ts";

const raw = JSON.stringify(baseline);
const decodeLegacy = Schema.decodeEffect(Schema.fromJsonString(ConnectionCatalogDocument));
const direct = EnvironmentId.make("baseline-direct");
const ssh = EnvironmentId.make("baseline-ssh");
const relay = EnvironmentId.make("baseline-relay");
const official = "https://relay.example.test";
const provenRaw = JSON.stringify({
  ...baseline,
  remoteDpopTokens: baseline.remoteDpopTokens.map((token) => ({ ...token, relayUrl: official })),
});
const keyA = "00000000-0000-4000-8000-000000000001";
const keyB = "00000000-0000-4000-8000-000000000002";
const thumbA = "A".repeat(43);
const thumbB = "B".repeat(43);
const privateServiceId = "https://private-catalog.example.test";
const privateDiscovery = {
  protocol: "kode-connect" as const,
  serviceId: privateServiceId,
  signingIdentity: vectors.vectors[0]!.identity,
  versions: [
    {
      major: 1,
      apiBaseUrl: privateServiceId + "/v1",
      capabilities: [],
      environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
      authentication: {
        profile: KODE_CONNECT_AUTH_PROFILE,
        issuer: privateServiceId,
        resourceMetadataUrl: privateServiceId + "/.well-known/oauth-protected-resource",
        clientIds: { desktop: "test-desktop", mobile: "test-mobile", web: "test-web" },
      },
    },
  ],
};
const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(ConnectCatalogDocumentSchema));

const dormantInstance = (
  instanceId: string,
  keyId = keyA,
  proofKeyThumbprint = thumbA,
): StoredConnectInstance => ({
  instanceId,
  name: `Instance ${instanceId}`,
  discovery: privateDiscovery,
  platform: "web",
  enabled: true,
  reauthAccount: {
    issuer: privateServiceId,
    subject: `user-${instanceId}`,
    keyId,
    proofKeyThumbprint,
  },
});

const activeInstance = (
  instanceId: string,
  keyId = keyA,
  proofKeyThumbprint = thumbA,
): StoredConnectInstance => ({
  instanceId,
  name: `Instance ${instanceId}`,
  discovery: privateDiscovery,
  platform: "web",
  enabled: true,
  account: {
    issuer: privateServiceId,
    subject: `user-${instanceId}`,
    keyId,
    loginId: keyId,
    proofKeyThumbprint,
    oauth: { tokenEndpoint: privateServiceId + "/oauth/token" },
    refreshToken: "refresh-token",
  },
});

const rememberedInstance = (instanceId: string, keyId = keyA): StoredConnectInstance => ({
  instanceId,
  name: `Instance ${instanceId}`,
  discovery: privateDiscovery,
  platform: "web",
  enabled: true,
  rememberedKeyId: keyId,
});

const selectionFor = (
  instance: StoredConnectInstance,
  environmentId = EnvironmentId.make("private-host"),
): StoredConnectSelection => {
  const owner = instance.account ?? instance.reauthAccount!;
  return {
    environmentId,
    label: `Host ${environmentId}`,
    source: {
      instanceId: instance.instanceId,
      serviceId: instance.discovery.serviceId,
      serviceKeyId: instance.discovery.signingIdentity.keyId,
      issuer: owner.issuer,
      subject: owner.subject,
      bindingId: `binding-${environmentId}`,
      hostKeyId: `host-${environmentId}`,
      proofKeyThumbprint: owner.proofKeyThumbprint,
    },
    endpoint: {
      httpBaseUrl: `https://host.example.test/${environmentId}`,
      wsBaseUrl: `wss://host.example.test/${environmentId}`,
    },
    enabled: true,
  };
};

const pendingLoginFor = (instanceId: string, keyId = keyA) => ({
  instanceId,
  ownerId: "owner-1",
  state: `state-${instanceId}`,
  keyId,
  verifier: "verifier",
  redirectUri: "https://client.example.test/connect-callback",
  profile: { tokenEndpoint: privateServiceId + "/oauth/token" },
  expiresAt: 2_000_000_000_000,
});

const catalogDocument = (
  overrides: Partial<ConnectCatalogDocument> = {},
): ConnectCatalogDocument => ({
  schemaVersion: 3,
  connections: EMPTY_CONNECTION_CATALOG_DOCUMENT,
  official: { serviceId: official, enabled: true },
  reconnectT3EnvironmentIds: [],
  instances: [],
  selections: [],
  hostPins: [],
  isolatedEnvironmentIds: [],
  ...overrides,
});

function backend() {
  const state = {
    raw: null as string | null,
    migrated: false,
    legacy: raw,
    failMarker: false,
    legacyReads: 0,
  };
  const storage = {
    read: Effect.sync(() => ({ raw: state.raw, migrated: state.migrated })),
    readLegacy: Effect.sync(() => {
      state.legacyReads++;
      return state.legacy;
    }),
    compareAndSet: (expected, next) =>
      Effect.sync(() => {
        if (state.raw !== expected) return false;
        if (expected === null && state.migrated) throw new Error("unexpected second migration");
        state.raw = next;
        return true;
      }),
    markMigrated: Effect.suspend(() =>
      state.failMarker
        ? Effect.fail(catalogStorageError("interrupted marker"))
        : Effect.sync(() => {
            state.migrated = true;
          }),
    ),
  } satisfies ConnectCatalogBackend;
  return { state, storage };
}

describe("versioned Connect catalog", () => {
  it.effect(
    "imports a genuine baseline writer's LAN, bearer and SSH records without unproven official authorization",
    () =>
      Effect.gen(function* () {
        const { state, storage } = backend();
        const store = makeConnectCatalogStore(storage, official);
        const migrated = yield* store.read;
        const old = yield* decodeLegacy(raw);
        expect(migrated.schemaVersion).toBe(3);
        expect(migrated.connections.targets).toEqual(
          old.targets.filter((target) => target.environmentId !== relay),
        );
        expect(migrated.connections.profiles).toEqual(
          old.profiles.filter((profile) => profile.environmentId !== relay),
        );
        expect(migrated.connections.credentials).toEqual(old.credentials);
        expect(migrated.connections.disabledEnvironmentIds).toContain(ssh);
        expect(migrated.connections.remoteDpopTokens).toEqual([]);
        expect(migrated.reconnectT3EnvironmentIds).toEqual([relay]);
        expect(state.legacy).toBe(raw);
        expect(state.migrated).toBe(true);

        yield* store.update((doc) =>
          updateLegacyConnections(doc, removeConnectionFromCatalog(doc.connections, direct)),
        );
        // A downgraded client can still write its old namespace, but another upgrade cannot import it.
        state.legacy = raw;
        const reopened = makeConnectCatalogStore(storage, official);
        expect(
          (yield* reopened.read).connections.targets.some(
            (target) => target.environmentId === direct,
          ),
        ).toBe(false);
        expect(state.legacyReads).toBe(1);
        expect((yield* reopened.read).isolatedEnvironmentIds).toContain(direct);
      }),
  );

  it.effect(
    "resumes after a committed document but interrupted marker, without reading a newer old writer",
    () =>
      Effect.gen(function* () {
        const { state, storage } = backend();
        state.failMarker = true;
        const store = makeConnectCatalogStore(storage, official);
        yield* Effect.flip(store.read);
        expect(state.raw).not.toBeNull();
        expect(state.migrated).toBe(false);
        const committed = state.raw!;
        state.legacy = "a newer legacy write";
        state.failMarker = false;
        expect(yield* makeConnectCatalogStore(storage, official).read).toEqual(
          yield* decodeConnectCatalog(committed),
        );
        expect(state.legacyReads).toBe(1);
        expect(state.migrated).toBe(true);
      }),
  );

  it.effect(
    "concurrent initialization and updates use the committed winner, preserving unrelated routes",
    () =>
      Effect.gen(function* () {
        const { state, storage } = backend();
        const a = makeConnectCatalogStore(storage, official);
        const b = makeConnectCatalogStore(storage, official);
        yield* Effect.all([a.read, b.read], { concurrency: 2 });
        yield* Effect.all(
          [
            a.update((doc) =>
              updateLegacyConnections(doc, removeConnectionFromCatalog(doc.connections, direct)),
            ),
            b.update((doc) =>
              updateLegacyConnections(
                doc,
                setConnectionEnabledInCatalog(doc.connections, ssh, true),
              ),
            ),
          ],
          { concurrency: 2 },
        );
        const final = yield* a.read;
        expect(final.connections.targets.some((target) => target.environmentId === direct)).toBe(
          false,
        );
        expect(final.connections.disabledEnvironmentIds).not.toContain(ssh);
        expect(final.connections.targets.some((target) => target.environmentId === ssh)).toBe(true);
        expect(state.migrated).toBe(true);
      }),
  );

  it.effect(
    "does not overwrite unknown future formats or re-import when a migrated document is missing",
    () =>
      Effect.gen(function* () {
        const { state, storage } = backend();
        const future = '{"schemaVersion":99,"other":"keep"}';
        state.raw = future;
        const store = makeConnectCatalogStore(storage, official);
        yield* Effect.flip(store.update((doc) => doc));
        expect(state.raw).toBe(future);
        expect(state.migrated).toBe(false);
        state.raw = null;
        state.migrated = true;
        yield* Effect.flip(store.read);
        expect(state.raw).toBeNull();
        expect(state.legacyReads).toBe(0);
      }),
  );

  it.effect("retains a proven official origin only until configuration changes", () =>
    Effect.gen(function* () {
      const { state, storage } = backend();
      state.legacy = provenRaw;
      const store = makeConnectCatalogStore(storage, official);
      const first = yield* store.read;
      expect(first.connections.remoteDpopTokens).toHaveLength(1);
      expect(first.connections.targets.some((target) => target.environmentId === relay)).toBe(true);
      const changed = yield* makeConnectCatalogStore(storage, "https://new-relay.example.test")
        .read;
      expect(changed.connections.remoteDpopTokens).toEqual([]);
      expect(changed.connections.targets.some((target) => target.environmentId === relay)).toBe(
        false,
      );
      expect(changed.reconnectT3EnvironmentIds).toEqual([relay]);
      expect(changed.connections.credentials).toEqual(first.connections.credentials);
    }),
  );
  it.effect(
    "limits each provider to its own session data through concurrent updates and logout",
    () =>
      Effect.gen(function* () {
        const { state, storage } = backend();
        state.legacy = provenRaw;
        const store = makeConnectCatalogStore(storage, official);
        const kode = kodeSessionStore(store);
        const t3 = officialSettings(makeConnectCatalogStore(storage, official));
        const original = yield* store.read;
        const serviceId = "https://private.example.test";
        const instanceId = "private";
        const account = {
          subject: "fixture-user",
          issuer: serviceId,
          proofKeyThumbprint: "fixture-proof",
          keyId: "00000000-0000-4000-8000-000000000001",
          oauth: { tokenEndpoint: serviceId + "/token" },
          refreshToken: "fixture-only",
        };
        const sessions = yield* kode.update((current) => {
          expect(current).not.toHaveProperty("connections");
          expect(current).not.toHaveProperty("official");
          return replaceConnectInstance(current, instanceId, {
            instanceId,
            name: "Private",
            enabled: true,
            platform: "mobile",
            account,
            discovery: {
              protocol: "kode-connect",
              serviceId,
              signingIdentity: vectors.vectors[0]!.identity,
              versions: [
                {
                  major: 1,
                  apiBaseUrl: serviceId + "/v1",
                  capabilities: [],
                  environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
                  authentication: {
                    profile: KODE_CONNECT_AUTH_PROFILE,
                    issuer: serviceId,
                    resourceMetadataUrl: serviceId + "/.well-known/oauth-protected-resource",
                    clientIds: { mobile: "test" },
                  },
                },
              ],
            },
          });
        });
        expect((yield* store.read).connections).toEqual(original.connections);
        expect(sessions).not.toHaveProperty("connections");
        yield* Effect.all(
          [
            t3.setEnabled(false),
            kode.update((current) => ({
              ...current,
              instances: current.instances.map((instance) => ({ ...instance, name: "Renamed" })),
            })),
          ],
          { concurrency: 2 },
        );
        const disabled = yield* store.read;
        expect(disabled.official.enabled).toBe(false);
        expect(disabled.connections.remoteDpopTokens).toEqual([]);
        expect(disabled.instances).toMatchObject([{ name: "Renamed", account }]);
        yield* kode.update((current) => replaceConnectInstance(current, instanceId, undefined));
        expect(yield* store.read).toEqual({ ...disabled, instances: [] });
      }),
  );

  it.effect("persists official disable without restoring the retired source on enable", () =>
    Effect.gen(function* () {
      const { state, storage } = backend();
      state.legacy = provenRaw;
      const store = makeConnectCatalogStore(storage, official);
      const before = yield* store.read;
      const disabled = yield* store.update((doc) => setOfficialConnectEnabled(doc, false));
      expect(disabled.official.enabled).toBe(false);
      expect(disabled.connections.remoteDpopTokens).toEqual([]);
      expect(disabled.connections.credentials).toEqual(before.connections.credentials);
      const reopened = makeConnectCatalogStore(storage, official);
      expect((yield* reopened.read).official.enabled).toBe(false);
      const enabled = yield* reopened.update((doc) => setOfficialConnectEnabled(doc, true));
      expect(enabled.official.enabled).toBe(true);
      expect(enabled.connections.targets.some((target) => target.environmentId === relay)).toBe(
        false,
      );
      expect(enabled.connections.targets.some((target) => target.environmentId === direct)).toBe(
        true,
      );
    }),
  );

  it.effect("reads V2 catalogs as V3 and writes V3 on the next update", () =>
    Effect.gen(function* () {
      const active = activeInstance("private-v2");
      const document = catalogDocument({ instances: [active] });
      const v2Raw = JSON.stringify({ ...document, schemaVersion: 2 });
      const decoded = yield* decodeConnectCatalog(v2Raw);
      expect(decoded.schemaVersion).toBe(3);

      const { state, storage } = backend();
      state.raw = v2Raw;
      state.migrated = true;
      const store = makeConnectCatalogStore(storage, official);
      expect((yield* store.read).schemaVersion).toBe(3);
      yield* store.update((current) => ({
        ...current,
        isolatedEnvironmentIds: [...current.isolatedEnvironmentIds, direct],
      }));
      const written = yield* decodeConnectCatalog(state.raw!);
      expect(written.schemaVersion).toBe(3);
      expect(written.instances).toEqual([active]);
      expect(written.isolatedEnvironmentIds).toContain(direct);
    }),
  );

  it.effect(
    "enforces dormant ownership and same-instance key reuse without cross-instance collisions",
    () =>
      Effect.gen(function* () {
        const dormantA = dormantInstance("private-a", keyA, thumbA);
        const selectionA = selectionFor(dormantA);
        const validDormant = catalogDocument({
          instances: [dormantA],
          selections: [selectionA],
          hostPins: [
            { environmentId: selectionA.environmentId, hostKeyId: selectionA.source.hostKeyId },
          ],
        });
        const decoded = yield* decodeConnectCatalog(JSON.stringify(validDormant));
        expect(decoded.schemaVersion).toBe(3);
        expect(ownsConnectSource(dormantA, selectionA.source)).toBe(true);
        expect(
          ownsConnectSource(activeInstance("private-a", keyA, thumbA), selectionA.source),
        ).toBe(true);
        expect(ownsConnectSource({ ...dormantA, enabled: false }, selectionA.source)).toBe(false);

        const reject = (document: ConnectCatalogDocument) =>
          Effect.flip(decodeConnectCatalog(JSON.stringify(document)));
        const activeA = activeInstance("private-a", keyA, thumbA);
        yield* reject(
          catalogDocument({
            instances: [{ ...activeA, reauthAccount: dormantA.reauthAccount! }],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [{ ...dormantA, rememberedKeyId: keyB }],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [{ ...activeA, rememberedKeyId: keyB }],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [{ ...dormantA, enabled: false }],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [
              {
                ...dormantA,
                reauthAccount: {
                  ...dormantA.reauthAccount!,
                  issuer: "https://other-issuer.example.test",
                },
              },
            ],
          }),
        );

        const pendingOwnKey = pendingLoginFor("private-a", keyA);
        yield* decodeConnectCatalog(
          JSON.stringify(
            catalogDocument({
              instances: [dormantA],
              pendingLogins: [pendingOwnKey],
            }),
          ),
        );
        const rememberedA = rememberedInstance("private-a", keyA);
        yield* decodeConnectCatalog(
          JSON.stringify(
            catalogDocument({
              instances: [rememberedA],
              pendingLogins: [pendingOwnKey],
            }),
          ),
        );

        const dormantB = dormantInstance("private-b", keyB, thumbB);
        yield* reject(
          catalogDocument({
            instances: [dormantA, dormantB],
            pendingLogins: [pendingLoginFor("private-b", keyA)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [dormantA, activeInstance("private-b", keyA, thumbB)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [dormantA, rememberedInstance("private-b", keyA)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [dormantA, dormantInstance("private-b", keyB, thumbA)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [dormantA, dormantInstance("private-b", keyA, thumbB)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [activeA],
            pendingLogins: [pendingLoginFor("private-a", keyA)],
          }),
        );
        yield* reject(
          catalogDocument({
            instances: [activeA, dormantB],
            pendingLogins: [pendingLoginFor("private-b", keyA)],
          }),
        );
      }),
  );

  it.effect("replaces only a conflicting dormant selection on explicit non-relay pairing", () =>
    Effect.gen(function* () {
      const lan = EnvironmentId.make("lan-host");
      const otherEnvironment = EnvironmentId.make("other-private-host");
      const dormantA = dormantInstance("private-a", keyA, thumbA);
      const dormantB = dormantInstance("private-b", keyB, thumbB);
      const selectionA = selectionFor(dormantA, lan);
      const selectionB = selectionFor(dormantB, otherEnvironment);
      const document = catalogDocument({
        instances: [dormantA, dormantB],
        selections: [selectionA, selectionB],
        hostPins: [
          { environmentId: lan, hostKeyId: selectionA.source.hostKeyId },
          { environmentId: otherEnvironment, hostKeyId: selectionB.source.hostKeyId },
        ],
        isolatedEnvironmentIds: [lan, otherEnvironment],
      });
      yield* decodeConnectCatalog(JSON.stringify(document));

      const bearer = new BearerConnectionRegistration({
        target: new BearerConnectionTarget({
          environmentId: lan,
          label: "LAN Host",
          connectionId: "lan:host",
        }),
        profile: new BearerConnectionProfile({
          connectionId: "lan:host",
          environmentId: lan,
          label: "LAN Host",
          httpBaseUrl: "http://192.168.1.2:3773",
          wsBaseUrl: "ws://192.168.1.2:3773",
        }),
        credential: new BearerConnectionCredential({ token: "lan-token" }),
      });
      const updated = updateLegacyConnections(
        document,
        registerConnectionInCatalog(document.connections, bearer),
      );
      expect(updated.selections).toEqual([selectionB]);
      expect(updated.hostPins).toEqual(document.hostPins);
      expect(updated.isolatedEnvironmentIds).toEqual(document.isolatedEnvironmentIds);
      yield* decodeConnectCatalog(JSON.stringify(updated));

      const { state, storage } = backend();
      state.raw = yield* encodeCatalog(document);
      state.migrated = true;
      const store = makeConnectCatalogStore(storage, official);
      const saved = yield* store.update((current) =>
        updateLegacyConnections(current, registerConnectionInCatalog(current.connections, bearer)),
      );
      expect(saved.selections).toEqual([selectionB]);
      expect(saved.hostPins).toEqual(document.hostPins);

      const relay = new RelayConnectionRegistration({
        target: new RelayConnectionTarget({ environmentId: lan, label: "Official Host" }),
      });
      const adopted = updateLegacyConnections(
        document,
        registerConnectionInCatalog(document.connections, relay),
      );
      expect(adopted.selections).toEqual(document.selections);

      const unrelated = EnvironmentId.make("unrelated-lan-host");
      const unrelatedBearer = new BearerConnectionRegistration({
        target: new BearerConnectionTarget({
          environmentId: unrelated,
          label: "Unrelated LAN",
          connectionId: "lan:unrelated",
        }),
        profile: new BearerConnectionProfile({
          connectionId: "lan:unrelated",
          environmentId: unrelated,
          label: "Unrelated LAN",
          httpBaseUrl: "http://192.168.1.3:3773",
          wsBaseUrl: "ws://192.168.1.3:3773",
        }),
        credential: new BearerConnectionCredential({ token: "lan-token-2" }),
      });
      const preserved = updateLegacyConnections(
        document,
        registerConnectionInCatalog(document.connections, unrelatedBearer),
      );
      expect(preserved.selections).toEqual(document.selections);

      const learnedConnectionId = `learned:${lan}:http://192.168.1.2:3773`;
      const learnedBearer = new BearerConnectionRegistration({
        target: new BearerConnectionTarget({
          environmentId: lan,
          label: "Learned LAN",
          connectionId: learnedConnectionId,
        }),
        profile: new BearerConnectionProfile({
          connectionId: learnedConnectionId,
          environmentId: lan,
          label: "Learned LAN",
          httpBaseUrl: "http://192.168.1.2:3773/",
          wsBaseUrl: "ws://192.168.1.2:3773/",
          learned: true,
        }),
        credential: new BearerConnectionCredential({ token: "lan-token" }),
      });
      const learnedPreserved = updateLegacyConnections(
        document,
        registerConnectionInCatalog(document.connections, learnedBearer),
      );
      expect(learnedPreserved.selections).toEqual(document.selections);

      const ssh = new SshConnectionRegistration({
        target: new SshConnectionTarget({
          environmentId: lan,
          label: "SSH Host",
          connectionId: "ssh:host",
        }),
        profile: new SshConnectionProfile({
          connectionId: "ssh:host",
          environmentId: lan,
          label: "SSH Host",
          target: {
            alias: "host",
            hostname: "host.example.test",
            username: "developer",
            port: 22,
          },
        }),
        credential: new BearerConnectionCredential({ token: "ssh-token" }),
      });
      const sshUpdated = updateLegacyConnections(
        document,
        registerConnectionInCatalog(document.connections, ssh),
      );
      expect(sshUpdated.selections).toEqual([selectionB]);
      expect(sshUpdated.hostPins).toEqual(document.hostPins);
      yield* decodeConnectCatalog(JSON.stringify(sshUpdated));

      const activeA = activeInstance("private-a", keyA, thumbA);
      const activeSelection = selectionFor(activeA, lan);
      const activeDocument = catalogDocument({
        instances: [activeA],
        selections: [activeSelection],
        hostPins: [{ environmentId: lan, hostKeyId: activeSelection.source.hostKeyId }],
      });
      const activeUpdated = updateLegacyConnections(
        activeDocument,
        registerConnectionInCatalog(activeDocument.connections, bearer),
      );
      expect(activeUpdated.selections).toEqual([activeSelection]);
    }),
  );
});
