import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";
import baseline from "../../../../packages/client-runtime/src/connect/legacyCatalog.fixture.json" with { type: "json" };
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { removeConnectionFromCatalog } from "@t3tools/client-runtime/platform";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));
vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

import {
  CONNECTION_CATALOG_KEY,
  LEGACY_CONNECTIONS_KEY,
  CONNECT_CATALOG_KEY,
  CONNECT_MIGRATED_KEY,
  make,
} from "./catalog-store";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";

const baselineRaw = JSON.stringify(baseline);
const legacyRaw = JSON.stringify({
  connections: [
    {
      environmentId: "legacy-environment",
      environmentLabel: "Legacy",
      pairingUrl: "https://legacy.example.test/pair",
      displayUrl: "https://legacy.example.test",
      httpBaseUrl: "https://legacy.example.test",
      wsBaseUrl: "wss://legacy.example.test",
      bearerToken: "legacy-token",
      authenticationMethod: "bearer",
    },
  ],
});

function makeStorage(initial: Readonly<Record<string, string>>) {
  const values = new Map(Object.entries(initial));
  const deleted: string[] = [];
  let interruptMarker = false;
  const storage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => values.get(key) ?? null),
    setItem: (key, value) =>
      Effect.suspend(() => {
        if (key === CONNECT_MIGRATED_KEY && interruptMarker)
          return Effect.fail(
            new MobileSecureStorage.MobileSecureStorageError({
              operation: "write",
              key,
              cause: "interrupted",
            }),
          );
        return Effect.sync(() => {
          values.set(key, value);
        });
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        deleted.push(key);
        values.delete(key);
      }),
  });
  return {
    deleted,
    storage,
    values,
    interrupt: (value: boolean) => {
      interruptMarker = value;
    },
  };
}

describe("mobile connection catalog storage", () => {
  it.effect("copies the baseline secure catalog once and does not re-import an old writer", () =>
    Effect.gen(function* () {
      const memory = makeStorage({ [CONNECTION_CATALOG_KEY]: baselineRaw });
      const open = make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );
      const catalog = yield* open;
      expect((yield* catalog.read).targets).toHaveLength(4);
      expect(memory.values.get(CONNECTION_CATALOG_KEY)).toBe(baselineRaw);
      expect(memory.values.get(CONNECT_MIGRATED_KEY)).toBe("complete");
      yield* catalog.update((doc) =>
        removeConnectionFromCatalog(doc, EnvironmentId.make("baseline-direct")),
      );
      memory.values.set(CONNECTION_CATALOG_KEY, baselineRaw);
      const reopened = yield* open;
      expect((yield* reopened.read).targets).toHaveLength(2);
      expect(memory.deleted).toEqual([]);
    }),
  );

  it.effect("imports pre-catalog connections without removing their old SecureStore record", () =>
    Effect.gen(function* () {
      const memory = makeStorage({ [LEGACY_CONNECTIONS_KEY]: legacyRaw });
      const catalog = yield* make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );
      expect((yield* catalog.read).targets).toHaveLength(1);
      expect(memory.values.get(LEGACY_CONNECTIONS_KEY)).toBe(legacyRaw);
      expect(memory.values.has(CONNECT_CATALOG_KEY)).toBe(true);
      expect(memory.deleted).toEqual([]);
    }),
  );

  it.effect("preserves unreadable legacy and future documents", () =>
    Effect.gen(function* () {
      const memory = makeStorage({ [CONNECTION_CATALOG_KEY]: "{not-json" });
      const open = make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );
      const catalog = yield* open;
      yield* Effect.flip(catalog.read);
      expect(memory.values.get(CONNECTION_CATALOG_KEY)).toBe("{not-json");
      expect(memory.values.has(CONNECT_CATALOG_KEY)).toBe(false);
      memory.values.set(CONNECT_CATALOG_KEY, '{"schemaVersion":99}');
      yield* Effect.flip((yield* open).read);
      expect(memory.values.get(CONNECT_CATALOG_KEY)).toBe('{"schemaVersion":99}');
      expect(memory.deleted).toEqual([]);
    }),
  );

  it.effect("resumes marker failure from the verified new document", () =>
    Effect.gen(function* () {
      const memory = makeStorage({ [CONNECTION_CATALOG_KEY]: baselineRaw });
      const open = make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );
      memory.interrupt(true);
      yield* Effect.flip((yield* open).read);
      expect(memory.values.has(CONNECT_CATALOG_KEY)).toBe(true);
      expect(memory.values.has(CONNECT_MIGRATED_KEY)).toBe(false);
      memory.values.set(CONNECTION_CATALOG_KEY, "old concurrent write");
      memory.interrupt(false);
      expect((yield* (yield* open).read).targets).toHaveLength(4);
      expect(memory.values.get(CONNECT_MIGRATED_KEY)).toBe("complete");
    }),
  );
});
