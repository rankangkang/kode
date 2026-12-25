// oxlint-disable effecttsgo/node-builtin-import -- `node:crypto` names the backup of an undecryptable catalog by its content.
import * as NodeCrypto from "node:crypto";

import {
  ConnectionTransientError,
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  ConnectProofKeyId,
  catalogStorageError,
  decodeConnectCatalog,
  ConnectionCatalogDocument as RuntimeConnectionCatalogDocument,
  type ConnectionCatalogDocument as RuntimeConnectionCatalogDocumentType,
} from "@t3tools/client-runtime/platform";
import type { PersistedSavedEnvironmentRecord } from "@t3tools/contracts/ipc";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { DpopPublicJwk } from "@t3tools/shared/dpopCommon";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const isConnectProofKeyId = Schema.is(ConnectProofKeyId);
const ConnectPrivateJwk = Schema.Struct({ ...DpopPublicJwk.fields, d: Schema.String });
const connectPrivateJwkCodec = Schema.fromJsonString(ConnectPrivateJwk);
const decodeConnectPrivateJwk = Schema.decodeUnknownEffect(ConnectPrivateJwk);
const decodeConnectPrivateJwkJson = Schema.decodeEffect(connectPrivateJwkCodec);
const encodeConnectPrivateJwkJson = Schema.encodeEffect(connectPrivateJwkCodec);
const decodeConnectPublicJwk = Schema.decodeUnknownEffect(DpopPublicJwk);

const EncryptedConnectionCatalogDocument = Schema.Struct({
  version: Schema.Literal(1),
  encryptedCatalog: Schema.String,
});
type EncryptedConnectionCatalogDocument = typeof EncryptedConnectionCatalogDocument.Type;

const EncryptedConnectionCatalogDocumentJson = fromLenientJson(EncryptedConnectionCatalogDocument);
const decodeEncryptedConnectionCatalogDocumentJson = Schema.decodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const encodeEncryptedConnectionCatalogDocumentJson = Schema.encodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const RuntimeConnectionCatalogDocumentJson = Schema.fromJsonString(
  RuntimeConnectionCatalogDocument,
);
const encodeRuntimeConnectionCatalogDocumentJson = Schema.encodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);
const decodeRuntimeConnectionCatalogDocumentJson = Schema.decodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);

const DesktopConnectionCatalogStoreWriteOperation = Schema.Literals([
  "create-temporary-file-name",
  "encode-document",
  "create-directory",
  "write-temporary-file",
  "replace-catalog-file",
  "preserve-undecryptable-catalog",
  "keep-unreadable-catalog",
]);

const DesktopConnectionCatalogStoreMigrationOperation = Schema.Literals([
  "read-legacy-registry",
  "read-legacy-secret",
  "encode-catalog",
  "persist-catalog",
]);

const DesktopConnectionCatalogStoreProtectionOperation = Schema.Literals([
  "check-encryption-availability",
  "encrypt-catalog",
]);

export class DesktopConnectionCatalogStoreWriteError extends Schema.TaggedError<DesktopConnectionCatalogStoreWriteError>()(
  "DesktopConnectionCatalogStoreWriteError",
  {
    operation: DesktopConnectionCatalogStoreWriteOperation,
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog write failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopConnectionCatalogStoreDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDecodeError>()(
  "DesktopConnectionCatalogStoreDecodeError",
  {
    resource: Schema.Literal("encryptedCatalog"),
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource} for the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreReadError extends Schema.TaggedError<DesktopConnectionCatalogStoreReadError>()(
  "DesktopConnectionCatalogStoreReadError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreDocumentDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDocumentDecodeError>()(
  "DesktopConnectionCatalogStoreDocumentDecodeError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode the desktop connection catalog document at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreMigrationError extends Schema.TaggedError<DesktopConnectionCatalogStoreMigrationError>()(
  "DesktopConnectionCatalogStoreMigrationError",
  {
    operation: DesktopConnectionCatalogStoreMigrationOperation,
    catalogPath: Schema.String,
    environmentId: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const environment =
      this.environmentId === undefined ? "" : ` for environment ${this.environmentId}`;
    return `Legacy desktop saved-environment migration failed during ${this.operation}${environment} into ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreProtectionError extends Schema.TaggedError<DesktopConnectionCatalogStoreProtectionError>()(
  "DesktopConnectionCatalogStoreProtectionError",
  {
    operation: DesktopConnectionCatalogStoreProtectionOperation,
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog protection failed during ${this.operation} at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStore extends Context.Service<
  DesktopConnectionCatalogStore,
  {
    readonly storageMode: Effect.Effect<"v2" | "legacy", ConnectionTransientError>;
    readonly readV2: Effect.Effect<
      { readonly raw: string | null; readonly migrated: boolean },
      ConnectionTransientError
    >;
    readonly readLegacyForV2: Effect.Effect<string | null, ConnectionTransientError>;
    readonly compareAndSetV2: (
      expected: string | null,
      next: string,
      commit?: (
        write: Effect.Effect<boolean, ConnectionTransientError>,
      ) => Effect.Effect<boolean, ConnectionTransientError>,
    ) => Effect.Effect<boolean, ConnectionTransientError>;
    readonly markMigratedV2: Effect.Effect<void, ConnectionTransientError>;
    readonly createConnectKey: Effect.Effect<
      { readonly keyId: string; readonly publicJwk: DpopPublicJwk },
      ConnectionTransientError
    >;
    readonly loadConnectKey: (
      keyId: string,
    ) => Effect.Effect<DpopPublicJwk | null, ConnectionTransientError>;
    readonly signConnectProof: (
      keyId: string,
      input: Uint8Array,
    ) => Effect.Effect<Uint8Array, ConnectionTransientError>;
    readonly removeConnectKey: (keyId: string) => Effect.Effect<void, ConnectionTransientError>;
    readonly get: Effect.Effect<
      Option.Option<string>,
      | DesktopConnectionCatalogStoreReadError
      | DesktopConnectionCatalogStoreDocumentDecodeError
      | DesktopConnectionCatalogStoreDecodeError
      | DesktopConnectionCatalogStoreMigrationError
      | DesktopConnectionCatalogStoreProtectionError
      | DesktopConnectionCatalogStoreWriteError
    >;
    readonly set: (
      catalog: string,
    ) => Effect.Effect<
      boolean,
      DesktopConnectionCatalogStoreWriteError | DesktopConnectionCatalogStoreProtectionError
    >;
  }
>()("@t3tools/desktop/app/DesktopConnectionCatalogStore") {}

function decodeSecretBytes(
  catalogPath: string,
  encoded: string,
): Effect.Effect<Uint8Array, DesktopConnectionCatalogStoreDecodeError> {
  return Effect.fromResult(Base64.decode(encoded)).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreDecodeError({
          resource: "encryptedCatalog",
          catalogPath,
          cause,
        }),
    ),
  );
}

const readDocument = (fileSystem: FileSystem.FileSystem, catalogPath: string) =>
  fileSystem.readFileString(catalogPath).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed<string | null>(null)
        : Effect.fail(
            new DesktopConnectionCatalogStoreReadError({
              catalogPath,
              cause: error,
            }),
          ),
    ),
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeedNone
        : decodeEncryptedConnectionCatalogDocumentJson(raw).pipe(
            Effect.map((document) => ({ document, raw })),
            Effect.asSome,
            Effect.mapError(
              (cause) =>
                new DesktopConnectionCatalogStoreDocumentDecodeError({
                  catalogPath,
                  cause,
                }),
            ),
          ),
    ),
  );

const writeDocument = Effect.fn("desktop.connectionCatalogStore.writeDocument")(function* <
  E = never,
>(input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly catalogPath: string;
  readonly contents: string;
  readonly suffix: string;
  readonly beforeReplace?: (tempPath: string) => Effect.Effect<void, E>;
}): Effect.fn.Return<void, DesktopConnectionCatalogStoreWriteError | E> {
  const directory = input.path.dirname(input.catalogPath);
  const tempPath = `${input.catalogPath}.${process.pid}.${input.suffix}.tmp`;
  yield* input.fileSystem.makeDirectory(directory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreWriteError({
          operation: "create-directory",
          path: directory,
          cause,
        }),
    ),
  );
  yield* Effect.gen(function* () {
    yield* input.fileSystem.writeFileString(tempPath, input.contents).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "write-temporary-file",
            path: tempPath,
            cause,
          }),
      ),
    );
    if (input.beforeReplace) {
      yield* input.beforeReplace(tempPath);
    }
    yield* input.fileSystem.rename(tempPath, input.catalogPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "replace-catalog-file",
            path: input.catalogPath,
            cause,
          }),
      ),
    );
  }).pipe(
    Effect.ensuring(
      input.fileSystem.remove(tempPath, { force: true }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove a temporary connection catalog file.", {
            tempPath,
            error,
          }),
        ),
      ),
    ),
  );
});

function connectionId(prefix: "bearer" | "ssh", environmentId: string): string {
  return `${prefix}:${environmentId}`;
}

const migrateSavedEnvironmentRecords = Effect.fn(
  "desktop.connectionCatalogStore.migrateSavedEnvironmentRecords",
)(function* (
  records: readonly PersistedSavedEnvironmentRecord[],
  savedEnvironments: DesktopSavedEnvironments.DesktopSavedEnvironments["Service"],
  catalogPath: string,
): Effect.fn.Return<
  RuntimeConnectionCatalogDocumentType,
  DesktopConnectionCatalogStoreMigrationError
> {
  const targets: Array<RuntimeConnectionCatalogDocumentType["targets"][number]> = [];
  const profiles: Array<RuntimeConnectionCatalogDocumentType["profiles"][number]> = [];
  const credentials: Array<RuntimeConnectionCatalogDocumentType["credentials"][number]> = [];

  for (const record of records) {
    if (record.relayManaged !== undefined) {
      targets.push(
        new RelayConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
        }),
      );
      continue;
    }

    if (record.desktopSsh !== undefined) {
      const id = connectionId("ssh", record.environmentId);
      targets.push(
        new SshConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
          connectionId: id,
        }),
      );
      profiles.push(
        new SshConnectionProfile({
          connectionId: id,
          environmentId: record.environmentId,
          label: record.label,
          target: record.desktopSsh,
        }),
      );
      continue;
    }

    const id = connectionId("bearer", record.environmentId);
    targets.push(
      new BearerConnectionTarget({
        environmentId: record.environmentId,
        label: record.label,
        connectionId: id,
      }),
    );
    profiles.push(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId: record.environmentId,
        label: record.label,
        httpBaseUrl: record.httpBaseUrl,
        wsBaseUrl: record.wsBaseUrl,
      }),
    );
    const token = yield* savedEnvironments.getSecret(record.environmentId).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "read-legacy-secret",
            catalogPath,
            environmentId: record.environmentId,
            cause,
          }),
      ),
    );
    if (Option.isSome(token)) {
      credentials.push({
        connectionId: id,
        credential: new BearerConnectionCredential({ token: token.value }),
      });
    }
  }

  return {
    schemaVersion: 1,
    targets,
    profiles,
    credentials,
    remoteDpopTokens: [],
    disabledEnvironmentIds: [],
    pinnedEnvironmentIds: [],
  };
});

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const savedEnvironments = yield* DesktopSavedEnvironments.DesktopSavedEnvironments;
  const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
  const encryptionAvailable = safeStorage.isEncryptionAvailable.pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreProtectionError({
          operation: "check-encryption-availability",
          catalogPath,
          cause,
        }),
    ),
  );

  // An unreadable catalog may still hold another build's saved environments and credentials.
  const keepUnreadableCatalogFile = Effect.gen(function* () {
    const keptPath = `${catalogPath}.unreadable-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem.copyFile(catalogPath, keptPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "keep-unreadable-catalog",
            path: keptPath,
            cause,
          }),
      ),
    );
    yield* Effect.logWarning("Kept an unreadable connection catalog before replacing it.", {
      keptPath,
    });
  });

  const writeCatalog = Effect.fn("desktop.connectionCatalogStore.writeCatalog")(function* (
    catalog: string,
  ) {
    const encryptedCatalog = Base64.encode(
      yield* safeStorage.encryptString(catalog).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreProtectionError({
              operation: "encrypt-catalog",
              catalogPath,
              cause,
            }),
        ),
      ),
    );
    const encoded = yield* encodeEncryptedConnectionCatalogDocumentJson({
      version: 1,
      encryptedCatalog,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "encode-document",
            path: catalogPath,
            cause,
          }),
      ),
    );
    const suffix = (yield* random.uuidV4()).replace(/-/g, "");
    yield* writeDocument({
      fileSystem,
      path,
      catalogPath,
      contents: `${encoded}\n`,
      suffix,
    });
  });

  // Electron regenerates its key when the OS keyring entry is lost, orphaning the catalog for
  // good. Read it as empty so the user can reconnect, but keep a copy first: the catalog stays
  // in place until the next save replaces it, and the content-derived name keeps repeated and
  // concurrent reads to one backup.
  const preserveUndecryptableCatalog = Effect.fn(
    "desktop.connectionCatalogStore.preserveUndecryptableCatalog",
  )(function* (
    contents: string,
    encryptedCatalog: Uint8Array,
    decryptError: ElectronSafeStorage.ElectronSafeStorageDecryptError,
  ) {
    const digest = NodeCrypto.createHash("sha256").update(encryptedCatalog).digest("hex");
    const backupPath = `${catalogPath}.${digest}.undecryptable`;
    const preserveError = (cause: unknown) =>
      new DesktopConnectionCatalogStoreWriteError({
        operation: "preserve-undecryptable-catalog",
        path: backupPath,
        cause,
      });
    if (!(yield* fileSystem.exists(backupPath).pipe(Effect.mapError(preserveError)))) {
      const suffix = (yield* random.uuidV4()).replace(/-/g, "");
      // Back up the document that failed to decrypt, not the file at `catalogPath`: a
      // concurrent `set` may already have replaced it.
      yield* writeDocument({ fileSystem, path, catalogPath: backupPath, contents, suffix }).pipe(
        Effect.mapError(preserveError),
      );
      yield* Effect.logWarning(
        "The desktop connection catalog can no longer be decrypted; starting a new one.",
        { catalogPath, backupPath, reason: decryptError._tag },
      );
    }
  });

  const decryptDocument = Effect.fn("desktop.connectionCatalogStore.decryptDocument")(
    function* (snapshot: {
      readonly document: EncryptedConnectionCatalogDocument;
      readonly raw: string;
    }) {
      const encryptedCatalog = yield* decodeSecretBytes(
        catalogPath,
        snapshot.document.encryptedCatalog,
      );
      return yield* safeStorage.decryptString(encryptedCatalog).pipe(
        Effect.asSome,
        Effect.catchTags({
          ElectronSafeStorageDecryptError: (error) =>
            preserveUndecryptableCatalog(snapshot.raw, encryptedCatalog, error).pipe(
              Effect.as(Option.none<string>()),
            ),
        }),
      );
    },
  );

  const keepUnreadableCatalog = readDocument(fileSystem, catalogPath).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.succeedNone, onSome: decryptDocument })),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (catalog) =>
          decodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(Effect.asVoid),
      }),
    ),
    Effect.catchTags({
      DesktopConnectionCatalogStoreReadError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDocumentDecodeError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDecodeError: () => keepUnreadableCatalogFile,
      SchemaError: () => keepUnreadableCatalogFile,
    }),
  );

  const migrateLegacyCatalog = Effect.gen(function* () {
    if (!(yield* encryptionAvailable)) {
      return Option.none<string>();
    }
    const records = yield* savedEnvironments.getRegistry.pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "read-legacy-registry",
            catalogPath,
            cause,
          }),
      ),
    );
    if (records.length === 0) {
      return Option.none<string>();
    }
    const catalog = yield* migrateSavedEnvironmentRecords(records, savedEnvironments, catalogPath);
    const encoded = yield* encodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "encode-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    yield* writeCatalog(encoded).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "persist-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    return Option.some(encoded);
  });

  const v2Path = path.join(environment.stateDir, "connection-catalog-v2.json");
  const markerPath = path.join(environment.stateDir, "connection-catalog-v2.migrated");
  const v2Lock = yield* Semaphore.make(1);
  const storageFailure = () =>
    catalogStorageError(
      "Desktop Connect secure storage is unavailable or unreadable. Saved data has not been replaced.",
    );
  const requireEncryption = Effect.gen(function* () {
    const available = yield* safeStorage.isEncryptionAvailable;
    const backend = yield* safeStorage.selectedStorageBackend;
    if (!available || Option.getOrNull(backend) === "basic_text") return yield* storageFailure();
  }).pipe(Effect.mapError(storageFailure));

  const storageMode = Effect.gen(function* () {
    const secure = yield* requireEncryption.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (secure) return "v2" as const;
    // A locked migrated catalog must never fall back to old data.
    if ((yield* fileSystem.exists(v2Path)) || (yield* fileSystem.exists(markerPath)))
      return "v2" as const;
    return "legacy" as const;
  }).pipe(Effect.mapError(storageFailure));

  const readStrict = Effect.fn("desktop.connectionCatalogStore.readStrict")(function* (
    file: string,
  ) {
    yield* requireEncryption;
    const saved = yield* readDocument(fileSystem, file);
    if (Option.isNone(saved)) return null;
    const bytes = yield* decodeSecretBytes(file, saved.value.document.encryptedCatalog);
    return yield* safeStorage.decryptString(bytes);
  }, Effect.mapError(storageFailure));

  const writeStrict = Effect.fn("desktop.connectionCatalogStore.writeStrict")(function* (
    file: string,
    value: string,
  ) {
    yield* requireEncryption;
    const encryptedCatalog = Base64.encode(yield* safeStorage.encryptString(value));
    const contents = yield* encodeEncryptedConnectionCatalogDocumentJson({
      version: 1,
      encryptedCatalog,
    });
    const suffix = (yield* random.uuidV4()).replace(/-/g, "");
    yield* writeDocument({
      fileSystem,
      path,
      catalogPath: file,
      contents,
      suffix,
      beforeReplace: Effect.fnUntraced(function* (tempPath: string) {
        if ((yield* readStrict(tempPath)) !== value) {
          return yield* storageFailure();
        }
      }),
    });
  }, Effect.mapError(storageFailure));

  const migrated = Effect.gen(function* () {
    const marker = yield* readStrict(markerPath);
    if (marker !== null && marker !== "complete") return yield* storageFailure();
    return marker === "complete";
  });
  const readV2 = v2Lock.withPermit(
    Effect.gen(function* () {
      return { raw: yield* readStrict(v2Path), migrated: yield* migrated };
    }),
  );
  const readLegacyForV2 = Effect.gen(function* () {
    const existing = yield* readStrict(catalogPath);
    if (existing !== null) return existing;
    // The older desktop registry is also only an import source here.
    const records = yield* savedEnvironments.getRegistry;
    if (records.length === 0) return null;
    return yield* encodeRuntimeConnectionCatalogDocumentJson(
      yield* migrateSavedEnvironmentRecords(records, savedEnvironments, catalogPath),
    );
  }).pipe(Effect.mapError(storageFailure));
  const compareAndSetV2: DesktopConnectionCatalogStore["Service"]["compareAndSetV2"] = (
    expected,
    next,
    commit,
  ) =>
    v2Lock.withPermit(
      Effect.gen(function* () {
        const current = yield* readStrict(v2Path);
        if (current !== expected) return false;
        if (current === null && (yield* migrated)) return yield* storageFailure();
        if (current !== null) yield* decodeConnectCatalog(current);
        yield* decodeConnectCatalog(next);
        const write = writeStrict(v2Path, next).pipe(Effect.as(true));
        const saved = yield* commit ? commit(write) : write;
        if (!saved)
          return yield* catalogStorageError("The SSH connection save is no longer current.");
        return true;
      }).pipe(Effect.uninterruptible),
    );

  const markMigratedV2 = v2Lock.withPermit(
    Effect.gen(function* () {
      const current = yield* readStrict(v2Path);
      if (current === null) return yield* storageFailure();
      yield* decodeConnectCatalog(current);
      if (!(yield* migrated)) yield* writeStrict(markerPath, "complete");
    }),
  );

  const keyPath = (keyId: string) =>
    path.join(environment.stateDir, "connect-proof-keys-v2", keyId + ".json");
  const keyLock = yield* Semaphore.make(1);
  const loadedKeys = new Map<
    string,
    { privateKey: NodeCrypto.KeyObject; publicJwk: DpopPublicJwk }
  >();
  const loadKeyUnlocked = Effect.fn("desktop.connectionCatalogStore.loadConnectKey")(function* (
    keyId: string,
  ) {
    if (!isConnectProofKeyId(keyId)) return yield* storageFailure();
    const cached = loadedKeys.get(keyId);
    if (cached) return cached;
    const raw = yield* readStrict(keyPath(keyId));
    if (raw === null) return null;
    const jwk = yield* decodeConnectPrivateJwkJson(raw).pipe(Effect.mapError(storageFailure));
    const privateKey = yield* Effect.try({
      try: () => NodeCrypto.createPrivateKey({ key: jwk, format: "jwk" }),
      catch: storageFailure,
    });
    const publicJwk = yield* Effect.try({
      try: () => NodeCrypto.createPublicKey(privateKey).export({ format: "jwk" }),
      catch: storageFailure,
    }).pipe(Effect.flatMap(decodeConnectPublicJwk), Effect.mapError(storageFailure));
    yield* Effect.try({
      try: () => {
        const data = new TextEncoder().encode("kode-connect-proof-key");
        const signature = NodeCrypto.sign("sha256", data, {
          key: privateKey,
          dsaEncoding: "ieee-p1363",
        });
        const verifier = NodeCrypto.createPublicKey({ key: publicJwk, format: "jwk" });
        if (
          !NodeCrypto.verify(
            "sha256",
            data,
            { key: verifier, dsaEncoding: "ieee-p1363" },
            signature,
          )
        )
          throw new Error("invalid key pair");
      },
      catch: storageFailure,
    });
    const key = { privateKey, publicJwk };
    loadedKeys.set(keyId, key);
    return key;
  });
  const loadKey = (keyId: string) => keyLock.withPermit(loadKeyUnlocked(keyId));
  const createConnectKey = Effect.gen(function* () {
    const keyId = yield* random.uuidV4();
    const generated = yield* Effect.try({
      try: () =>
        NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
          format: "jwk",
        }),
      catch: storageFailure,
    });
    const jwk = yield* decodeConnectPrivateJwk(generated).pipe(Effect.mapError(storageFailure));
    const encoded = yield* encodeConnectPrivateJwkJson(jwk).pipe(Effect.mapError(storageFailure));
    yield* writeStrict(keyPath(keyId), encoded);
    const key = yield* loadKey(keyId);
    if (key === null) return yield* storageFailure();
    return { keyId, publicJwk: key.publicJwk };
  });
  const loadConnectKey = (keyId: string) =>
    loadKey(keyId).pipe(Effect.map((key) => key?.publicJwk ?? null));
  const signConnectProof = Effect.fn("desktop.connectionCatalogStore.signConnectProof")(function* (
    keyId: string,
    input: Uint8Array,
  ) {
    const key = yield* loadKeyUnlocked(keyId);
    if (key === null) return yield* storageFailure();
    return yield* Effect.try({
      try: () =>
        new Uint8Array(
          NodeCrypto.sign("sha256", input, { key: key.privateKey, dsaEncoding: "ieee-p1363" }),
        ),
      catch: storageFailure,
    });
  }, keyLock.withPermit);
  const removeConnectKey = Effect.fn("desktop.connectionCatalogStore.removeConnectKey")(function* (
    keyId: string,
  ) {
    if (!isConnectProofKeyId(keyId)) return yield* storageFailure();
    loadedKeys.delete(keyId);
    yield* fileSystem.remove(keyPath(keyId), { force: true }).pipe(Effect.mapError(storageFailure));
  }, keyLock.withPermit);

  return DesktopConnectionCatalogStore.of({
    storageMode,
    readV2,
    readLegacyForV2,
    compareAndSetV2,
    markMigratedV2,
    createConnectKey,
    loadConnectKey,
    signConnectProof,
    removeConnectKey,
    get: Effect.gen(function* () {
      const document = yield* readDocument(fileSystem, catalogPath);
      if (Option.isNone(document)) {
        return yield* migrateLegacyCatalog;
      }
      if (!(yield* encryptionAvailable)) {
        return Option.none<string>();
      }
      return yield* decryptDocument(document.value);
    }).pipe(Effect.withSpan("desktop.connectionCatalogStore.get")),
    set: Effect.fn("desktop.connectionCatalogStore.set")(function* (catalog) {
      if (!(yield* encryptionAvailable)) {
        return false;
      }
      yield* keepUnreadableCatalog;
      yield* writeCatalog(catalog);
      return true;
    }),
  });
});

export const layer = Layer.effect(DesktopConnectionCatalogStore, make);
