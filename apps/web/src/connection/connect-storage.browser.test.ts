import { createBrowserDpop } from "@t3tools/client-browser/dpop";
import { createBrowserStorage } from "@t3tools/client-browser/storage";
import { browserThreadTriageOutboxStore } from "./threadTriageOutboxStore";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ConnectCatalogStore,
  ConnectProofKeyStore,
  Persistence,
} from "@t3tools/client-runtime/platform";
import { DpopProof } from "@t3tools/client-runtime/relay";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Stream from "effect/Stream";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import * as Dpop from "../cloud/dpop";
import baseline from "../../../../packages/client-runtime/src/connect/legacyCatalog.fixture.json" with { type: "json" };
import * as ConnectionStorage from "./storage";

const legacyRaw = JSON.stringify(baseline);

function openLegacy() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(ConnectionStorage.LEGACY_DATABASE_NAME, 5);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ["catalog", "shell", "thread", "server-config", "vcs-refs"])
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      if (!db.objectStoreNames.contains("query"))
        db.createObjectStore("query").createIndex("environment-updated", [
          "environmentId",
          "updatedAt",
          "bytes",
        ]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
const writeOld = (raw: unknown, storeName = "catalog", key = "document") =>
  Effect.promise(async () => {
    const db = await openLegacy();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(raw, key);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  });
const readOld = Effect.promise(async () => {
  const db = await openLegacy();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction("catalog", "readonly").objectStore("catalog").get("document");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
});
const openTab = () => Layer.build(Layer.fresh(ConnectionStorage.layer));

describe("real IndexedDB Connect catalog", () => {
  it.effect(
    "imports real v1 data once, serializes competing new tabs, and ignores a later old writer",
    () =>
      Effect.gen(function* () {
        yield* writeOld(legacyRaw);
        const tabs = yield* Effect.all([openTab(), openTab()], { concurrency: 2 });
        const stores = tabs.map((context) =>
          Option.getOrThrow(Context.getOption(context, ConnectCatalogStore)),
        );
        const first = yield* stores[0]!.read;
        expect(first.connections.targets).toHaveLength(4);
        expect(first.connections.credentials).toHaveLength(3);
        expect(yield* readOld).toBe(legacyRaw);
        const id = EnvironmentId.make("baseline-direct");
        yield* writeOld(
          {
            environmentId: id,
            payload: "stale old projection",
            updatedAt: yield* Clock.currentTimeMillis,
            bytes: 20,
          },
          "query",
          id + ":v1:pr",
        );
        const query = Context.get(tabs[0]!, EnvironmentQueryStore)!;
        expect(yield* query.load(id, "pr")).toEqual(Option.none());
        const firstRegistration = Context.get(tabs[0]!, Persistence.ConnectionRegistrationStore);
        const secondRegistration = Context.get(tabs[1]!, Persistence.ConnectionRegistrationStore);
        yield* Effect.all(
          [
            Stream.runHead(stores[1]!.externalChanges),
            firstRegistration.remove(id),
            secondRegistration.setEnabled(EnvironmentId.make("baseline-ssh"), true),
          ],
          { concurrency: 2 },
        );
        yield* writeOld(legacyRaw);
        const restarted = yield* openTab();
        const doc = yield* Option.getOrThrow(Context.getOption(restarted, ConnectCatalogStore))
          .read;
        expect(doc.connections.targets.some((target) => target.environmentId === id)).toBe(false);
        expect(doc.connections.targets).toHaveLength(2);
        expect(doc.connections.disabledEnvironmentIds).not.toContain(
          EnvironmentId.make("baseline-ssh"),
        );
        expect(yield* readOld).toBe(legacyRaw);
      }),
  );

  it.effect(
    "keeps per-login proof keys non-extractable, reloads them, and deletes only one source",
    () =>
      Effect.gen(function* () {
        const tab = yield* openTab();
        const store = Option.getOrThrow(Context.getOption(tab, ConnectProofKeyStore));
        const legacy = yield* Dpop.loadOrCreateProofKey();
        const a = yield* store.create;
        const b = yield* store.create;
        expect(a.key.publicJwk).not.toEqual(b.key.publicJwk);
        expect(a.key.publicJwk).not.toEqual(legacy.publicJwk);
        expect((yield* Dpop.loadOrCreateProofKey()).publicJwk).toEqual(legacy.publicJwk);
        const restored = Option.getOrThrow(yield* Dpop.makeConnectProofKeyStore().load(a.keyId));
        expect(restored.publicJwk).toEqual(a.key.publicJwk);
        const url = "https://connect.example.test/v1/session";
        const proof = yield* DpopProof.createProof({
          url,
          method: "GET",
          key: restored,
          accessToken: "fixture-token",
        });
        expect(
          verifyDpopProof({
            proof,
            url,
            method: "GET",
            nowEpochSeconds: Math.floor((yield* Clock.currentTimeMillis) / 1000),
            expectedAccessToken: "fixture-token",
          }),
        ).toMatchObject({ ok: true });
        const privateKey = yield* Effect.promise(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(Dpop.CONNECT_KEY_DATABASE_NAME, 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            return await new Promise<CryptoKey>((resolve, reject) => {
              const req = db.transaction("keys", "readonly").objectStore("keys").get(a.keyId);
              req.onsuccess = () => resolve(req.result.privateKey);
              req.onerror = () => reject(req.error);
            });
          } finally {
            db.close();
          }
        });
        expect(privateKey.extractable).toBe(false);
        yield* store.remove(a.keyId);
        expect(yield* store.load(a.keyId)).toEqual(Option.none());
        expect(Option.isSome(yield* store.load(b.keyId))).toBe(true);
        yield* store.remove(b.keyId);
      }).pipe(Effect.provide(Dpop.layer)),
  );
});

it.effect("isolates Connect Web credentials and catalogs from another browser application", () =>
  Effect.gen(function* () {
    const make = (namespace: string) => {
      const dpop = createBrowserDpop({ namespace });
      return createBrowserStorage({
        namespace,
        makeConnectProofKeyStore: dpop.makeConnectProofKeyStore,
        triage: browserThreadTriageOutboxStore,
      });
    };
    const namespace = yield* (yield* SecureRandom.SecureRandom).uuidV4();
    const first = yield* Layer.build(make(namespace + ":first").layer);
    const second = yield* Layer.build(make(namespace + ":second").layer);
    const firstCatalog = Option.getOrThrow(Context.getOption(first, ConnectCatalogStore));
    const secondCatalog = Option.getOrThrow(Context.getOption(second, ConnectCatalogStore));
    const before = yield* secondCatalog.read;
    yield* firstCatalog.update((document) => ({
      ...document,
      official: { ...document.official, enabled: !document.official.enabled },
    }));
    expect(yield* secondCatalog.read).toEqual(before);
    const key = yield* Option.getOrThrow(Context.getOption(first, ConnectProofKeyStore)).create;
    expect(
      Option.isSome(
        yield* Option.getOrThrow(Context.getOption(first, ConnectProofKeyStore)).load(key.keyId),
      ),
    ).toBe(true);
    expect(
      yield* Option.getOrThrow(Context.getOption(second, ConnectProofKeyStore)).load(key.keyId),
    ).toEqual(Option.none());
  }).pipe(Effect.provide(Dpop.layer), Effect.scoped),
);
