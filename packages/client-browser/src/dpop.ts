import { ConnectProofKeyId, ConnectProofKeyStore } from "@t3tools/client-runtime/platform";
import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import { msg, mSource, type M } from "gt-i18n";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { DpopProof } from "@t3tools/client-runtime/relay";
import { computeDpopJwkThumbprint, DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export interface BrowserDpopKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: DpopPublicJwk;
  readonly thumbprint: string;
}

export class BrowserDpopError extends Schema.TaggedError<BrowserDpopError>()("BrowserDpopError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export function createBrowserDpop(options: {
  namespace: string;
  m?: M;
  desktopBridge?: () => DesktopBridge | undefined;
}) {
  const namespace = options.namespace;
  const m = options.m ?? mSource;
  const isConnectProofKeyId = Schema.is(ConnectProofKeyId);

  const isBrowserDpopError = Schema.is(BrowserDpopError);

  const DPOP_DATABASE_NAME = `${namespace}:cloud-auth`;
  const DPOP_DATABASE_VERSION = 1;
  const CONNECT_KEY_DATABASE_NAME = `${namespace}:connect-proof-keys:v2`;
  const DPOP_KEY_STORE_NAME = "keys";
  const DPOP_KEY_ID = "relay-dpop-proof-key";
  const decodeDpopPublicJwk = Schema.decodeUnknownEffect(DpopPublicJwk);

  const layer = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto).pipe(
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );

  function dpopError(message: string, cause?: unknown) {
    return new BrowserDpopError({ message, ...(cause === undefined ? {} : { cause }) });
  }

  function openDpopDatabase(
    databaseName = DPOP_DATABASE_NAME,
  ): Effect.Effect<IDBDatabase, BrowserDpopError> {
    return Effect.callback<IDBDatabase, BrowserDpopError>((resume) => {
      const request = indexedDB.open(databaseName, DPOP_DATABASE_VERSION);
      request.addEventListener("error", () =>
        resume(
          Effect.fail(
            dpopError(m(msg("Could not open DPoP key storage.")), request.error ?? undefined),
          ),
        ),
      );
      request.addEventListener("upgradeneeded", () => {
        if (!request.result.objectStoreNames.contains(DPOP_KEY_STORE_NAME)) {
          request.result.createObjectStore(DPOP_KEY_STORE_NAME);
        }
      });
      request.addEventListener("success", () => resume(Effect.succeed(request.result)));
    });
  }

  function readStoredBrowserDpopKey(
    databaseName = DPOP_DATABASE_NAME,
    keyId = DPOP_KEY_ID,
  ): Effect.Effect<BrowserDpopKey | null, BrowserDpopError> {
    if (typeof indexedDB === "undefined") {
      return Effect.succeed(null);
    }
    return Effect.acquireUseRelease(
      openDpopDatabase(databaseName),
      (database) =>
        Effect.callback<BrowserDpopKey | null, BrowserDpopError>((resume) => {
          const request = database
            .transaction(DPOP_KEY_STORE_NAME, "readonly")
            .objectStore(DPOP_KEY_STORE_NAME)
            .get(keyId);
          request.addEventListener("error", () =>
            resume(
              Effect.fail(
                dpopError(m(msg("Could not read DPoP key.")), request.error ?? undefined),
              ),
            ),
          );
          request.addEventListener("success", () =>
            resume(Effect.succeed((request.result as BrowserDpopKey | undefined) ?? null)),
          );
        }),
      (database) => Effect.sync(() => database.close()),
    );
  }

  function writeStoredBrowserDpopKey(
    key: BrowserDpopKey,
    databaseName = DPOP_DATABASE_NAME,
    keyId = DPOP_KEY_ID,
  ): Effect.Effect<void, BrowserDpopError> {
    if (typeof indexedDB === "undefined") {
      return Effect.void;
    }
    return Effect.acquireUseRelease(
      openDpopDatabase(databaseName),
      (database) =>
        Effect.callback<void, BrowserDpopError>((resume) => {
          const transaction = database.transaction(DPOP_KEY_STORE_NAME, "readwrite");
          transaction.addEventListener("abort", () =>
            resume(
              Effect.fail(
                dpopError(m(msg("Could not write DPoP key.")), transaction.error ?? undefined),
              ),
            ),
          );
          transaction.addEventListener("complete", () => resume(Effect.void));
          transaction.objectStore(DPOP_KEY_STORE_NAME).put(key, keyId);
        }),
      (database) => Effect.sync(() => database.close()),
    );
  }

  const generateBrowserDpopKey = Effect.gen(function* () {
    const generated = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
          "sign",
          "verify",
        ]) as Promise<CryptoKeyPair>,
      catch: (cause) => dpopError(m(msg("Could not generate DPoP proof key.")), cause),
    });
    const privateJwk = yield* Effect.tryPromise({
      try: () => crypto.subtle.exportKey("jwk", generated.privateKey),
      catch: (cause) => dpopError(m(msg("Could not export DPoP private key.")), cause),
    });
    const publicJwk = yield* Effect.tryPromise({
      try: () => crypto.subtle.exportKey("jwk", generated.publicKey),
      catch: (cause) => dpopError(m(msg("Could not export DPoP public key.")), cause),
    }).pipe(
      Effect.flatMap((jwk) => decodeDpopPublicJwk(jwk)),
      Effect.mapError((cause) =>
        isBrowserDpopError(cause)
          ? cause
          : dpopError(m(msg("Generated DPoP public key is invalid.")), cause),
      ),
    );
    const privateKey = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, [
          "sign",
        ]),
      catch: (cause) => dpopError(m(msg("Could not import DPoP private key.")), cause),
    });
    return {
      privateKey,
      publicJwk,
      thumbprint: computeDpopJwkThumbprint(publicJwk),
    };
  });

  /** The stored key, or a new one persisted on first use, as a DPoP proof key. */
  const loadOrCreateProofKey = Effect.fn("dpop.loadOrCreateProofKey")(function* () {
    const signature = yield* Signature.Signature;
    const stored = yield* readStoredBrowserDpopKey();
    const browserKey = stored ?? (yield* generateBrowserDpopKey);
    if (stored === null) yield* writeStoredBrowserDpopKey(browserKey);
    const privateKey = yield* Signature.privateKeyFromCryptoKey(
      Signature.ecdsaP256,
      browserKey.privateKey,
    ).pipe(Effect.mapError((cause) => dpopError(m(msg("Could not load DPoP proof key.")), cause)));
    return {
      publicJwk: browserKey.publicJwk,
      sign: (signingInput) =>
        signature.sign(privateKey, signingInput).pipe(
          Effect.mapError(
            (cause) =>
              new DpopProof.DpopProofError({
                message: m(msg("Could not sign DPoP proof.")),
                cause,
              }),
          ),
        ),
    } satisfies DpopProof.DpopProofKey;
  });

  function connectKeyFailure() {
    return new ConnectionBlockedError({
      reason: "authentication",
      detail: "The saved Connect proof key is unavailable. Sign in again.",
    });
  }

  function makeConnectProofKeyStore(): ConnectProofKeyStore["Service"] {
    const bridge = options.desktopBridge?.()?.connectStorageV2;
    if (bridge !== undefined) {
      const call = <A>(run: () => Promise<A>) =>
        Effect.tryPromise({ try: run, catch: connectKeyFailure });
      const proofKey = (keyId: string, publicJwk: DpopPublicJwk): DpopProof.DpopProofKey => ({
        publicJwk,
        sign: (input) =>
          call(() => bridge.sign(keyId, input)).pipe(
            Effect.mapError(
              (cause) =>
                new DpopProof.DpopProofError({ cause, message: "Could not sign Connect proof." }),
            ),
          ),
      });
      return ConnectProofKeyStore.of({
        create: call(() => bridge.createKey()).pipe(
          Effect.map(({ keyId, publicJwk }) => ({ keyId, key: proofKey(keyId, publicJwk) })),
        ),
        load: Effect.fn("ConnectProofKeyStore.load")((keyId) =>
          call(() => bridge.loadKey(keyId)).pipe(
            Effect.map((jwk) => (jwk === null ? Option.none() : Option.some(proofKey(keyId, jwk)))),
          ),
        ),
        remove: Effect.fn("ConnectProofKeyStore.remove")((keyId) =>
          call(() => bridge.removeKey(keyId)),
        ),
      });
    }

    const load = Effect.fn("web.connectProofKeys.load")(function* (keyId: string) {
      if (!isConnectProofKeyId(keyId) || typeof indexedDB === "undefined")
        return yield* connectKeyFailure();
      const stored = yield* readStoredBrowserDpopKey(CONNECT_KEY_DATABASE_NAME, keyId).pipe(
        Effect.mapError(connectKeyFailure),
      );
      if (stored === null) return Option.none<DpopProof.DpopProofKey>();
      const publicJwk = yield* decodeDpopPublicJwk(stored.publicJwk).pipe(
        Effect.mapError(connectKeyFailure),
      );
      const key = yield* Effect.tryPromise({
        try: async () => {
          if (stored.privateKey.extractable || stored.privateKey.type !== "private")
            throw new Error("not a protected key");
          const publicKey = await crypto.subtle.importKey(
            "jwk",
            publicJwk,
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
          );
          const data = new Uint8Array([1, 2, 3]);
          const algorithm = { name: "ECDSA", hash: "SHA-256" };
          const signature = await crypto.subtle.sign(algorithm, stored.privateKey, data);
          if (!(await crypto.subtle.verify(algorithm, publicKey, signature, data)))
            throw new Error("key mismatch");
          return {
            publicJwk,
            sign: (input) =>
              Effect.tryPromise({
                try: async () =>
                  new Uint8Array(
                    await crypto.subtle.sign(algorithm, stored.privateKey, new Uint8Array(input)),
                  ),
                catch: () =>
                  new DpopProof.DpopProofError({ message: "Could not sign Connect proof." }),
              }),
          } satisfies DpopProof.DpopProofKey;
        },
        catch: connectKeyFailure,
      });
      return Option.some(key);
    });
    return ConnectProofKeyStore.of({
      create: Effect.gen(function* () {
        if (typeof indexedDB === "undefined") return yield* connectKeyFailure();
        const keyId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
        const generated = yield* generateBrowserDpopKey.pipe(Effect.mapError(connectKeyFailure));
        yield* writeStoredBrowserDpopKey(generated, CONNECT_KEY_DATABASE_NAME, keyId).pipe(
          Effect.mapError(connectKeyFailure),
        );
        const saved = yield* load(keyId);
        if (Option.isNone(saved)) return yield* connectKeyFailure();
        return { keyId, key: saved.value };
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
      load,
      remove: Effect.fn("ConnectProofKeyStore.remove")(function* (keyId) {
        if (!isConnectProofKeyId(keyId)) return yield* connectKeyFailure();
        const database = yield* openDpopDatabase(CONNECT_KEY_DATABASE_NAME).pipe(
          Effect.mapError(connectKeyFailure),
        );
        yield* Effect.callback<void, ConnectionBlockedError>((resume) => {
          const tx = database.transaction(DPOP_KEY_STORE_NAME, "readwrite");
          tx.addEventListener("abort", () => resume(Effect.fail(connectKeyFailure())));
          tx.addEventListener("complete", () => resume(Effect.void));
          tx.objectStore(DPOP_KEY_STORE_NAME).delete(keyId);
        }).pipe(Effect.ensuring(Effect.sync(() => database.close())));
      }),
    });
  }

  return { layer, loadOrCreateProofKey, makeConnectProofKeyStore, CONNECT_KEY_DATABASE_NAME };
}
