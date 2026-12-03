import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Ed25519Verification from "./ed25519Verification.ts";
import {
  KODE_CONNECT_PROOF_TYPES,
  KODE_CONNECT_LINK_TTL_SECONDS,
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KodeConnectHostCommand,
  KodeConnectHostIdentityClaims,
  KodeConnectHostLinkClaims,
  KodeConnectHostReceipt,
  KodeConnectLinkChallengeClaims,
} from "@t3tools/contracts/kode-connect";
import { describe, expect, it } from "@effect/vitest";
import * as WebCrypto from "effect/crypto/WebCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import vectorBundle from "../../../docs/connect/experimental-v1.vectors.json" with { type: "json" };
import { kodeConnectSigningIdentity, verifyKodeConnectProof } from "./kodeConnectProof.ts";

const schemas = {
  KodeConnectHostCommand,
  KodeConnectHostIdentityClaims,
  KodeConnectHostLinkClaims,
  KodeConnectHostReceipt,
  KodeConnectLinkChallengeClaims,
};

describe("Kode Connect public Ed25519 vectors", () => {
  it.effect("verifies independent request and receipt vectors, not a shared signer roundtrip", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(vectorBundle.nowSeconds * 1000);
      for (const vector of vectorBundle.vectors) {
        const schema = schemas[vector.schema as keyof typeof schemas];
        const input = {
          identity: vector.identity,
          token: vector.proof,
          typ: vector.typ,
          issuer: vector.payload.iss,
          audience: vector.payload.aud,
          ttlSeconds:
            vector.typ === KODE_CONNECT_PROOF_TYPES.challenge
              ? KODE_CONNECT_LINK_TTL_SECONDS
              : KODE_CONNECT_PROOF_TTL_SECONDS,
        };
        expect((yield* kodeConnectSigningIdentity(vector.identity.publicKey)).keyId).toBe(
          vector.identity.keyId,
        );
        const verify = (options: typeof input) =>
          verifyKodeConnectProof(
            schema as Schema.ConstraintDecoder<{ readonly iat: number; readonly exp: number }>,
            options,
          );
        expect(yield* verify(input)).toEqual(vector.payload);
        expect(yield* Effect.flip(verify({ ...input, audience: "different-host" }))).toMatchObject({
          reason: "signature",
        });
        expect(yield* Effect.flip(verify({ ...input, typ: "other-purpose+jwt" }))).toMatchObject({
          reason: "signature",
        });
        expect(
          yield* Effect.flip(
            verify({ ...input, identity: { ...input.identity, keyId: "A".repeat(43) } }),
          ),
        ).toMatchObject({ reason: "key" });
      }
      const vector = vectorBundle.vectors.find(({ name }) => name === "identity")!;
      yield* TestClock.adjust("30 seconds");
      expect(
        yield* Effect.flip(
          verifyKodeConnectProof(KodeConnectHostIdentityClaims, {
            identity: vector.identity,
            token: vector.proof,
            typ: vector.typ,
            issuer: vector.payload.iss,
            audience: vector.payload.aud,
            ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
          }),
        ),
      ).toMatchObject({ reason: "lifetime" });
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  it.effect(
    "verifies the independent host identity vector with the native-compatible Ed25519 layer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(vectorBundle.nowSeconds * 1000);
        const vector = vectorBundle.vectors.find(({ name }) => name === "identity")!;
        const input = {
          identity: vector.identity,
          token: vector.proof,
          typ: vector.typ,
          issuer: vector.payload.iss,
          audience: vector.payload.aud,
          ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
        };
        expect(yield* verifyKodeConnectProof(KodeConnectHostIdentityClaims, input)).toEqual(
          vector.payload,
        );
        for (const invalid of [
          vector.identity.publicKey.replace("MCowBQYDK2Vw", "MCowBQYDK2Vu"),
          vector.identity.publicKey.replace("AyEA", "AyEB"),
          vector.identity.publicKey.replace("-----END", "AAAA\n-----END"),
        ]) {
          expect(yield* Effect.flip(kodeConnectSigningIdentity(invalid))).toMatchObject({
            reason: "key",
          });
        }
        const [header, claims, signature] = vector.proof.split(".");
        const changed = (signature!.startsWith("A") ? "B" : "A") + signature!.slice(1);
        expect(
          yield* Effect.flip(
            verifyKodeConnectProof(KodeConnectHostIdentityClaims, {
              ...input,
              token: [header, claims, changed].join("."),
            }),
          ),
        ).toMatchObject({ reason: "signature" });
      }).pipe(
        Effect.provideService(
          WebCrypto.WebCrypto,
          new Proxy(globalThis.crypto, {
            get() {
              throw new Error("WebCrypto is unavailable in Hermes");
            },
          }),
        ),
        Effect.provide(Layer.merge(NodeCrypto.layerDigest, Ed25519Verification.layer)),
      ),
  );
});
