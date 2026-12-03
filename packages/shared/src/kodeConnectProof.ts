import {
  kodeConnectProofLifetimeIsValid,
  type KodeConnectSigningIdentity,
} from "@t3tools/contracts/kode-connect";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import type * as Jwk from "effect/jose/Jwk";
import * as Schema from "effect/Schema";

import { verifyRelayJwt } from "./relayJwt.ts";

export class KodeConnectProofError extends Schema.TaggedError<KodeConnectProofError>()(
  "KodeConnectProofError",
  {
    reason: Schema.Literals(["key", "signature", "lifetime"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return "Invalid Kode Connect proof.";
  }
}

// RFC 8410 Ed25519 SPKI has one fixed DER header followed by the 32-byte public key.
// Import raw bytes so verification also works on Hermes, which lacks crypto.subtle.
const readSigningKey = Effect.fn("kodeConnect.readSigningKey")(
  function* (pem: string) {
    const match =
      /^-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END PUBLIC KEY-----$/u.exec(
        pem.replace(/\\n/gu, "\n").trim(),
      );
    const body = match?.[1]?.replace(/[\r\n]/gu, "");
    if (!body || !/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/u.test(body)) {
      return yield* new KodeConnectProofError({ reason: "key" });
    }
    const der = yield* Effect.fromResult(Base64.decode(body));
    if (Base64.encode(der) !== body) return yield* new KodeConnectProofError({ reason: "key" });
    const raw = der.subarray(12);
    const key = {
      _tag: "PublicKey",
      algorithm: "EdDSA",
      kid: undefined,
      jwk: { kty: "OKP", crv: "Ed25519", x: Base64Url.encode(raw) },
      key: yield* Signature.publicKey(Signature.ed25519, raw),
    } satisfies Jwk.PublicKey;
    const digest = yield* Digest.Digest;
    const keyId = Base64Url.encode(yield* digest.digest(Digest.sha256, der));
    const publicKey = `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----\n`;
    return { key, identity: { keyId, publicKey } satisfies KodeConnectSigningIdentity };
  },
  Effect.mapError((cause) => new KodeConnectProofError({ reason: "key", cause })),
);

export const kodeConnectSigningIdentity = (pem: string) =>
  readSigningKey(pem).pipe(Effect.map(({ identity }) => identity));

export const verifyKodeConnectProof = Effect.fn("kodeConnect.verifyProof")(function* <
  A extends { readonly iat: number; readonly exp: number },
>(
  schema: Schema.ConstraintDecoder<A>,
  input: {
    readonly identity: KodeConnectSigningIdentity;
    readonly token: string;
    readonly typ: string;
    readonly issuer: string;
    readonly audience: string;
    readonly ttlSeconds: number;
  },
) {
  const { identity, key } = yield* readSigningKey(input.identity.publicKey);
  if (identity.keyId !== input.identity.keyId) {
    return yield* new KodeConnectProofError({ reason: "key" });
  }
  const claims = yield* verifyRelayJwt(schema, {
    publicKey: key,
    token: input.token,
    typ: input.typ,
    issuer: input.issuer,
    audience: input.audience,
    maxTokenAge: input.ttlSeconds * 1000,
  }).pipe(Effect.mapError((cause) => new KodeConnectProofError({ reason: "signature", cause })));
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
  if (!kodeConnectProofLifetimeIsValid(claims, now, input.ttlSeconds)) {
    return yield* new KodeConnectProofError({ reason: "lifetime" });
  }
  return claims;
});
