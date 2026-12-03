import {
  ConnectionCatalogDocument,
  type ConnectionCatalogDocument as ConnectionCatalogDocumentType,
  catalogStorageError,
  makeConnectCatalogStore,
  updateLegacyConnections,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import { migrateLegacyConnectionCatalog } from "./migration";

export const CONNECTION_CATALOG_KEY = "t3code.connection-catalog.v1";
export const LEGACY_CONNECTIONS_KEY = "t3code.connections";
export const CONNECT_CATALOG_KEY = "t3code.connection-catalog.v2";
export const CONNECT_MIGRATED_KEY = "t3code.connection-catalog.v2.migrated";

// Native SecureStore calls are not transactional; all writers in this app share this permit.
const lock = Semaphore.makeUnsafe(1);
const encodeLegacy = Schema.encodeEffect(Schema.fromJsonString(ConnectionCatalogDocument));

export const make = Effect.fn("mobile.connectionStorage.makeCatalogStore")(function* (
  configuredRelayUrl: string | null = null,
) {
  const storage = yield* MobileSecureStorage.MobileSecureStorage;
  const storageError = () =>
    catalogStorageError(
      "Mobile Connect secure storage is unavailable or unreadable. Saved data has not been replaced.",
    );
  const getItem = (key: string) => storage.getItem(key).pipe(Effect.mapError(storageError));
  const setItem = (key: string, value: string) =>
    storage.setItem(key, value).pipe(Effect.mapError(storageError));
  const migrated = Effect.gen(function* () {
    const marker = yield* getItem(CONNECT_MIGRATED_KEY);
    if (marker !== null && marker !== "complete") return yield* storageError();
    return marker === "complete";
  });
  const read = lock.withPermit(
    Effect.gen(function* () {
      return { raw: yield* getItem(CONNECT_CATALOG_KEY), migrated: yield* migrated };
    }),
  );
  const readLegacy = Effect.gen(function* () {
    const catalog = yield* getItem(CONNECTION_CATALOG_KEY);
    if (catalog !== null) return catalog;
    const old = yield* getItem(LEGACY_CONNECTIONS_KEY);
    if (old === null) return null;
    return yield* migrateLegacyConnectionCatalog(old).pipe(
      Effect.flatMap(encodeLegacy),
      Effect.mapError(storageError),
    );
  });
  const store = makeConnectCatalogStore(
    {
      read,
      readLegacy,
      compareAndSet: (expected, next) =>
        lock.withPermit(
          Effect.gen(function* () {
            if ((yield* getItem(CONNECT_CATALOG_KEY)) !== expected) return false;
            if (expected === null && (yield* migrated)) return yield* storageError();
            yield* setItem(CONNECT_CATALOG_KEY, next);
            if ((yield* getItem(CONNECT_CATALOG_KEY)) !== next) return yield* storageError();
            return true;
          }).pipe(Effect.uninterruptible),
        ),
      markMigrated: lock.withPermit(
        Effect.gen(function* () {
          if (!(yield* migrated)) {
            yield* setItem(CONNECT_MIGRATED_KEY, "complete");
            if (!(yield* migrated)) return yield* storageError();
          }
        }),
      ),
    },
    configuredRelayUrl,
  );

  return {
    store,
    read: store.read.pipe(Effect.map((document) => document.connections)),
    update: (
      transform: (document: ConnectionCatalogDocumentType) => ConnectionCatalogDocumentType,
    ) =>
      store
        .update((document) => updateLegacyConnections(document, transform(document.connections)))
        .pipe(Effect.asVoid),
  };
});
