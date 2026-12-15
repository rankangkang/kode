import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import {
  KODE_CONNECT_AUTH_PROFILE,
  KODE_CONNECT_ENVIRONMENT_PROFILE,
} from "@t3tools/contracts/kode-connect";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import vectors from "../../../../docs/connect/experimental-v1.vectors.json" with { type: "json" };
import {
  ConnectionCatalogDocument,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
} from "../platform/storageDocument.ts";
import {
  type ConnectCatalogBackend,
  catalogStorageError,
  makeConnectCatalogStore,
  updateLegacyConnections,
  decodeConnectCatalog,
  setOfficialConnectEnabled,
  replaceConnectInstance,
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
        expect(migrated.schemaVersion).toBe(2);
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
});
