// @effect-diagnostics nodeBuiltinImport:off - Independent AES-GCM keyring fixture and ES256 verification.
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ConnectionCatalogDocument,
  makeConnectCatalogStore,
  updateLegacyConnections,
  removeConnectionFromCatalog,
} from "@t3tools/client-runtime/platform";
import * as NodeCrypto from "node:crypto";
import baseline from "../../../../packages/client-runtime/src/connect/legacyCatalog.fixture.json" with { type: "json" };
import { EnvironmentId, type PersistedSavedEnvironmentRecord } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "./DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const decodeConnectionCatalog = Schema.decodeEffect(
  Schema.fromJsonString(ConnectionCatalogDocument),
);
const encodeLegacySavedEnvironments = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), records: Schema.Array(Schema.Unknown) }),
  ),
);
// `key` models Electron's os_crypt key: replacing it orphans everything encrypted before.
function layerSafeStorageFor(available: boolean, key: Ref.Ref<string> | null = null) {
  const prefix = Effect.gen(function* () {
    return key === null ? "encrypted:" : `encrypted:${yield* Ref.get(key)}:`;
  });
  return Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
    isEncryptionAvailable: Effect.succeed(available),
    encryptString: (value) =>
      prefix.pipe(Effect.map((current) => textEncoder.encode(`${current}${value}`))),
    decryptString: (value) => {
      return Effect.gen(function* () {
        const decoded = textDecoder.decode(value);
        const current = yield* prefix;
        if (!decoded.startsWith(current)) {
          return yield* new ElectronSafeStorage.ElectronSafeStorageDecryptError({
            cause: new Error("invalid encrypted catalog"),
          });
        }
        return decoded.slice(current.length);
      });
    },
    selectedStorageBackend: Effect.succeedNone,
  } satisfies ElectronSafeStorage.ElectronSafeStorage["Service"]);
}

function layerFor(
  baseDir: string,
  encryptionAvailable = true,
  key: Ref.Ref<string> | null = null,
  fileSystemLayer: Layer.Layer<FileSystem.FileSystem> = NodeServices.layer,
  safeStorageLayer = layerSafeStorageFor(encryptionAvailable, key),
) {
  const layerEnvironment = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
    ),
  );
  const layerSafeStorage = safeStorageLayer;
  const layerDependencies = Layer.mergeAll(
    layerEnvironment,
    layerSafeStorage,
    NodeServices.layer,
    EffectNodeCrypto.layer,
    fileSystemLayer,
  );
  const layerSavedEnvironments = DesktopSavedEnvironments.layer.pipe(
    Layer.provideMerge(layerDependencies),
  );

  return DesktopConnectionCatalogStore.layer.pipe(
    Layer.provideMerge(layerSavedEnvironments),
    Layer.provideMerge(layerDependencies),
  );
}

const withStore = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopConnectionCatalogStore.DesktopConnectionCatalogStore>,
  encryptionAvailable = true,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-connection-catalog-test-",
    });
    return yield* effect.pipe(Effect.provide(layerFor(baseDir, encryptionAvailable)));
  }).pipe(Effect.provide(NodeServices.layer));

describe("DesktopConnectionCatalogStore", () => {
  const emptyCatalog =
    '{"schemaVersion":1,"targets":[],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}';

  it.effect("persists and reads an encrypted connection catalog", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalog = '{"schemaVersion":1,"targets":[]}';

        assert.isTrue(yield* store.set(catalog));
        assert.deepStrictEqual(yield* store.get, Option.some(catalog));
      }),
    ),
  );

  it.effect("does not persist when secure storage is unavailable", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        assert.equal(yield* store.storageMode, "legacy");
        assert.isFalse(yield* store.set("{}"));
        assert.deepStrictEqual(yield* store.get, Option.none());
      }),
      false,
    ),
  );

  it.effect("migrates legacy relay, SSH, bearer profile, and credential data", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const records: readonly PersistedSavedEnvironmentRecord[] = [
          {
            environmentId: EnvironmentId.make("relay-environment"),
            label: "Relay",
            httpBaseUrl: "https://relay.example.com/",
            wsBaseUrl: "wss://relay.example.com/",
            createdAt: "2026-06-01T00:00:00.000Z",
            lastConnectedAt: null,
            relayManaged: { relayUrl: "https://relay-control.example.com/" },
          },
          {
            environmentId: EnvironmentId.make("ssh-environment"),
            label: "SSH",
            httpBaseUrl: "http://127.0.0.1:41773/",
            wsBaseUrl: "ws://127.0.0.1:41773/",
            createdAt: "2026-06-02T00:00:00.000Z",
            lastConnectedAt: null,
            desktopSsh: {
              alias: "devbox",
              hostname: "devbox.example.com",
              username: "julius",
              port: 22,
            },
          },
          {
            environmentId: EnvironmentId.make("bearer-environment"),
            label: "Bearer",
            httpBaseUrl: "https://bearer.example.com/",
            wsBaseUrl: "wss://bearer.example.com/",
            createdAt: "2026-06-03T00:00:00.000Z",
            lastConnectedAt: null,
          },
        ];
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          yield* encodeLegacySavedEnvironments({
            version: 1,
            records: records.map((record) =>
              record.environmentId === "bearer-environment"
                ? {
                    ...record,
                    encryptedBearerToken: Base64.encode(
                      textEncoder.encode("encrypted:legacy-token"),
                    ),
                  }
                : record,
            ),
          }),
        );

        const migrated = yield* store.get;
        assert.isTrue(Option.isSome(migrated));
        if (Option.isNone(migrated)) {
          return;
        }
        const catalog = yield* decodeConnectionCatalog(migrated.value);

        assert.deepInclude(catalog.targets[0], {
          _tag: "RelayConnectionTarget",
          environmentId: EnvironmentId.make("relay-environment"),
          label: "Relay",
        });
        assert.deepInclude(catalog.targets[1], {
          _tag: "SshConnectionTarget",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          connectionId: "ssh:ssh-environment",
        });
        assert.deepInclude(catalog.targets[2], {
          _tag: "BearerConnectionTarget",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          connectionId: "bearer:bearer-environment",
        });
        assert.deepInclude(catalog.profiles[0], {
          _tag: "SshConnectionProfile",
          connectionId: "ssh:ssh-environment",
          environmentId: EnvironmentId.make("ssh-environment"),
          label: "SSH",
          target: {
            alias: "devbox",
            hostname: "devbox.example.com",
            username: "julius",
            port: 22,
          },
        });
        assert.deepInclude(catalog.profiles[1], {
          _tag: "BearerConnectionProfile",
          connectionId: "bearer:bearer-environment",
          environmentId: EnvironmentId.make("bearer-environment"),
          label: "Bearer",
          httpBaseUrl: "https://bearer.example.com/",
          wsBaseUrl: "wss://bearer.example.com/",
        });
        assert.equal(catalog.credentials.length, 1);
        assert.equal(catalog.credentials[0]?.connectionId, "bearer:bearer-environment");
        assert.equal(catalog.credentials[0]?.credential._tag, "BearerConnectionCredential");
        if (catalog.credentials[0]?.credential._tag === "BearerConnectionCredential") {
          assert.equal(catalog.credentials[0].credential.token, "legacy-token");
        }

        yield* fileSystem.writeFileString(
          environment.savedEnvironmentRegistryPath,
          '{"version":1,"records":[]}',
        );
        assert.deepEqual(yield* store.get, migrated);
      }),
    ),
  );

  it.effect("surfaces malformed catalog documents without deleting them", () =>
    withStore(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(catalogPath, "{not-json");

        const error = yield* store.get.pipe(Effect.flip);
        assert.instanceOf(
          error,
          DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreDocumentDecodeError,
        );
        assert.equal(error.catalogPath, catalogPath);
        assert.exists(error.cause);
        assert.equal(yield* fileSystem.readFileString(catalogPath), "{not-json");
      }),
    ),
  );

  it.effect("preserves a catalog encrypted with a lost key and starts a fresh one", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      assert.isTrue(yield* store.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      yield* Ref.set(key, "regenerated-key");

      const results = yield* Effect.all([store.get, store.get], { concurrency: "unbounded" });
      assert.deepStrictEqual(results, [Option.none(), Option.none()]);
      const findBackups = Effect.gen(function* () {
        const backups: Array<string> = [];
        for (const name of yield* fileSystem.readDirectory(stateDir)) {
          const entryPath = path.join(stateDir, name);
          if (
            entryPath !== catalogPath &&
            (yield* fileSystem.readFileString(entryPath)) === original
          ) {
            backups.push(entryPath);
          }
        }
        return backups;
      });
      assert.equal((yield* findBackups).length, 1);

      const fresh = '{"schemaVersion":1,"targets":[],"profiles":[]}';
      assert.isTrue(yield* store.set(fresh));
      assert.deepStrictEqual(yield* store.get, Option.some(fresh));
      assert.equal((yield* findBackups).length, 1);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("preserves the undecryptable catalog even when a save replaces it mid-read", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const writer = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      assert.isTrue(yield* writer.set(emptyCatalog));
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      const original = yield* fileSystem.readFileString(catalogPath);
      const readerKey = yield* Ref.make("regenerated-key");
      const preserving = yield* Deferred.make<void>();
      const saved = yield* Deferred.make<void>();
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(
            baseDir,
            true,
            readerKey,
            Layer.succeed(FileSystem.FileSystem, {
              ...fileSystem,
              exists: (entryPath) =>
                entryPath.endsWith(".undecryptable")
                  ? Deferred.succeed(preserving, undefined).pipe(
                      Effect.andThen(Deferred.await(saved)),
                      Effect.andThen(fileSystem.exists(entryPath)),
                    )
                  : fileSystem.exists(entryPath),
            }),
          ),
        ),
      );
      const read = yield* Effect.forkChild(store.get);
      yield* Deferred.await(preserving);
      assert.isTrue(yield* writer.set(`${emptyCatalog}\n`));
      yield* Deferred.succeed(saved, undefined);
      assert.deepStrictEqual(yield* Fiber.join(read), Option.none());

      const backups = (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
        name.endsWith(".undecryptable"),
      );
      assert.equal(backups.length, 1);
      assert.equal(
        yield* fileSystem.readFileString(path.join(stateDir, backups[0] ?? "")),
        original,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps an undecryptable catalog in place when it cannot be preserved", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const writable = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const catalogPath = path.join(baseDir, "userdata", "connection-catalog.json");
      assert.isTrue(yield* writable.set('{"schemaVersion":1,"targets":[]}'));
      const original = yield* fileSystem.readFileString(catalogPath);
      const writeFailure = (method: string) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method,
            pathOrDescriptor: catalogPath,
          }),
        );
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(
          layerFor(
            baseDir,
            true,
            key,
            Layer.succeed(FileSystem.FileSystem, {
              ...fileSystem,
              copy: () => writeFailure("copy"),
              copyFile: () => writeFailure("copyFile"),
              link: () => writeFailure("link"),
              remove: () => writeFailure("remove"),
              rename: () => writeFailure("rename"),
              writeFile: () => writeFailure("writeFile"),
              writeFileString: () => writeFailure("writeFileString"),
            }),
          ),
        ),
      );
      yield* Ref.set(key, "regenerated-key");

      const error = yield* store.get.pipe(Effect.flip);
      assert.instanceOf(
        error,
        DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreWriteError,
      );
      assert.equal(error.operation, "preserve-undecryptable-catalog");
      const saveError = yield* store.set(emptyCatalog).pipe(Effect.flip);
      assert.equal(saveError.operation, "preserve-undecryptable-catalog");
      assert.isFalse(
        (yield* fileSystem.readDirectory(path.dirname(catalogPath))).some((name) =>
          name.endsWith(".undecryptable"),
        ),
      );
      assert.equal(yield* fileSystem.readFileString(catalogPath), original);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const savedFilesHolding = Effect.fn(function* (stateDir: string, contents: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const kept: string[] = [];
    for (const name of yield* fileSystem.readDirectory(stateDir)) {
      const file = path.join(stateDir, name);
      if ((yield* fileSystem.stat(file)).type !== "File") continue;
      if ((yield* fileSystem.readFileString(file)) === contents) kept.push(name);
    }
    return kept;
  });

  it.effect("keeps a catalog this build cannot decode when the next save replaces it", () =>
    withStore(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
        const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
        assert.isTrue(
          yield* store.set(
            '{"schemaVersion":1,"targets":[{"_tag":"FutureConnectionTarget","environmentId":"remote"}],"profiles":[],"credentials":[],"remoteDpopTokens":[],"disabledEnvironmentIds":[]}',
          ),
        );
        const original = yield* fileSystem.readFileString(catalogPath);

        yield* store.get;
        assert.isTrue(yield* store.set(emptyCatalog));

        assert.isNotEmpty(yield* savedFilesHolding(environment.stateDir, original));
      }),
    ),
  );

  it.effect("preserves the original catalog when saving after key loss without reading first", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-connection-catalog-test-",
      });
      const key = yield* Ref.make("original-key");
      const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
        Effect.provide(layerFor(baseDir, true, key)),
      );
      const stateDir = path.join(baseDir, "userdata");
      const catalogPath = path.join(stateDir, "connection-catalog.json");
      assert.isTrue(yield* store.set(emptyCatalog));
      const original = JSON.stringify(
        JSON.parse(yield* fileSystem.readFileString(catalogPath)),
        null,
        2,
      );
      yield* fileSystem.writeFileString(catalogPath, original);

      yield* Ref.set(key, "regenerated-key");
      assert.isTrue(yield* store.set(emptyCatalog));

      const backups = yield* savedFilesHolding(stateDir, original);
      assert.equal(backups.length, 1);
      assert.isTrue(backups[0]?.endsWith(".undecryptable"));
      assert.deepStrictEqual(yield* store.get, Option.some(emptyCatalog));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Desktop Connect v2 secure directory", () => {
  const legacyRaw = JSON.stringify(baseline);
  it.effect(
    "migrates encrypted v1 records, keeps old writes isolated, and restores independently signed keys after reopening",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped({ prefix: "kode-desktop-v2-" });
        const encryptionKey = NodeCrypto.randomBytes(32);
        const safeStorageLayer = Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
          isEncryptionAvailable: Effect.succeed(true),
          selectedStorageBackend: Effect.succeedNone,
          encryptString: (value) =>
            Effect.sync(() => {
              const iv = NodeCrypto.randomBytes(12);
              const cipher = NodeCrypto.createCipheriv("aes-256-gcm", encryptionKey, iv);
              return Buffer.concat([
                iv,
                cipher.update(value, "utf8"),
                cipher.final(),
                cipher.getAuthTag(),
              ]);
            }),
          decryptString: (data) =>
            Effect.try({
              try: () => {
                const bytes = Buffer.from(data);
                const decipher = NodeCrypto.createDecipheriv(
                  "aes-256-gcm",
                  encryptionKey,
                  bytes.subarray(0, 12),
                );
                decipher.setAuthTag(bytes.subarray(-16));
                return Buffer.concat([
                  decipher.update(bytes.subarray(12, -16)),
                  decipher.final(),
                ]).toString("utf8");
              },
              catch: (cause) => new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause }),
            }),
        });
        const open = () =>
          DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
            Effect.provide(layerFor(base, true, null, NodeServices.layer, safeStorageLayer)),
          );
        const first = yield* open();
        yield* first.set(legacyRaw);
        const catalog = makeConnectCatalogStore(
          {
            read: first.readV2,
            readLegacy: first.readLegacyForV2,
            compareAndSet: (expected, next) => first.compareAndSetV2(expected, next),
            markMigrated: first.markMigratedV2,
          },
          null,
        );
        const imported = yield* catalog.read;
        assert.lengthOf(imported.connections.targets, 4);
        assert.lengthOf(imported.connections.credentials, 3);
        assert.isTrue((yield* first.readV2).migrated);
        const a = yield* first.createConnectKey;
        const b = yield* first.createConnectKey;
        assert.notDeepEqual(a.publicJwk, b.publicJwk);
        const file = path.join(base, "userdata", "connection-catalog-v2.json");
        const ciphertext = yield* fs.readFileString(file);
        assert.notInclude(ciphertext, "fixture-direct-dpop");
        assert.notInclude(ciphertext, "fixture-ssh");
        yield* catalog.update((document) =>
          updateLegacyConnections(
            document,
            removeConnectionFromCatalog(
              document.connections,
              EnvironmentId.make("baseline-direct"),
            ),
          ),
        );
        yield* first.set(legacyRaw);
        const reopened = yield* open();
        assert.deepEqual(yield* reopened.get, Option.some(legacyRaw));
        const migrated = makeConnectCatalogStore(
          {
            read: reopened.readV2,
            readLegacy: reopened.readLegacyForV2,
            compareAndSet: (expected, next) => reopened.compareAndSetV2(expected, next),
            markMigrated: reopened.markMigratedV2,
          },
          null,
        );
        assert.lengthOf((yield* migrated.read).connections.targets, 2);
        assert.deepEqual(yield* reopened.loadConnectKey(a.keyId), a.publicJwk);
        const input = new TextEncoder().encode("test Connect proof");
        const signature = yield* reopened.signConnectProof(a.keyId, input);
        const publicKey = NodeCrypto.createPublicKey({ key: a.publicJwk, format: "jwk" });
        assert.isTrue(
          NodeCrypto.verify(
            "sha256",
            input,
            { key: publicKey, dsaEncoding: "ieee-p1363" },
            signature,
          ),
        );
        yield* reopened.removeConnectKey(a.keyId);
        assert.isNull(yield* reopened.loadConnectKey(a.keyId));
        assert.deepEqual(yield* reopened.loadConnectKey(b.keyId), b.publicJwk);
        const current = (yield* reopened.readV2).raw;
        yield* Effect.flip(reopened.compareAndSetV2(current, '{"schemaVersion":99}'));
        assert.equal((yield* reopened.readV2).raw, current);
        assert.isFalse(yield* reopened.compareAndSetV2("stale snapshot", current!));
        const locked = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.pipe(
          Effect.provide(layerFor(base, false)),
        );
        assert.equal(yield* locked.storageMode, "v2");
        yield* Effect.flip(locked.readV2);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
