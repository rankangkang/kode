import { ed25519 } from "@noble/curves/ed25519";
import * as CryptoError from "effect/crypto/CryptoError";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const unsupported = () =>
  Effect.fail(
    new CryptoError.CryptoError({
      module: "Signature",
      method: "verify",
      reason: new CryptoError.Unsupported({
        description: "Only Ed25519 public-key verification is available.",
      }),
    }),
  );

// Hermes uses native P-256 for client proofs; Connect host and service proofs are Ed25519.
export const layer = Layer.succeed(
  Signature.Signature,
  Signature.Signature.of({
    generateKeyPair: unsupported,
    sign: unsupported,
    publicKeyOf: unsupported,
    verify: Effect.fn("Ed25519.verify")(function* (publicKey, signature, data) {
      if (publicKey.algorithm._tag !== "Ed25519") return yield* unsupported();
      const bytes = yield* Signature.toBytes(publicKey);
      if (signature.length !== 64 || bytes.length !== 32) return false;
      return yield* Effect.try({
        try: () => ed25519.verify(signature, data, bytes, { zip215: false }),
        catch: () =>
          new CryptoError.CryptoError({
            module: "Signature",
            method: "verify",
            reason: new CryptoError.InvalidKey({ description: "Invalid Ed25519 public key." }),
          }),
      });
    }),
  }),
);
