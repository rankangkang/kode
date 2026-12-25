// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test fixtures need Node key pairs and SHA-256 helpers.
import * as NodeCrypto from "node:crypto";
import {
  KODE_CONNECT_AUTH_PROFILE,
  KODE_CONNECT_CAPABILITIES,
  KODE_CONNECT_ENVIRONMENT_PROFILE,
  KODE_CONNECT_PROOF_TYPES,
  kodeConnectHostAudience,
  type KodeConnectSigningIdentity,
} from "@t3tools/contracts/kode-connect";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpClient from "effect/http/HttpClient";
import { signRelayJwt } from "@t3tools/shared/relayJwt";

import { makeKodeConnectClient, type KodeConnectService } from "./kodeConnect.ts";

const serviceId = "https://connect.example.test";
const serviceKeys = NodeCrypto.generateKeyPairSync("ed25519");
const hostKeys = NodeCrypto.generateKeyPairSync("ed25519");
const signingIdentity = (keys: typeof serviceKeys): KodeConnectSigningIdentity => ({
  keyId: NodeCrypto.createHash("sha256")
    .update(keys.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64url"),
  publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
});
const serviceIdentity = signingIdentity(serviceKeys);
const hostIdentity = signingIdentity(hostKeys);
const servicePrivateKey = serviceKeys.privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const hostPrivateKey = hostKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const hostTunnelCaPem = `-----BEGIN CERTIFICATE-----
TUlJQ2VydGlmaWNhdGVEYXRh
-----END CERTIFICATE-----
`;
const otherHostTunnelCaPem = `-----BEGIN CERTIFICATE-----
T3RoZXJDZXJ0aWZpY2F0ZURhdGE=
-----END CERTIFICATE-----
`;
const publicJwk = {
  kty: "EC" as const,
  crv: "P-256" as const,
  x: "A".repeat(43),
  y: "B".repeat(43),
};
const jkt = NodeCrypto.createHash("sha256")
  .update(JSON.stringify({ crv: "P-256", kty: "EC", x: publicJwk.x, y: publicJwk.y }))
  .digest("base64url");
const key = {
  publicJwk,
  sign: () => Effect.succeed(new Uint8Array(64)),
};
const hostTunnelCaSha256 = NodeCrypto.createHash("sha256")
  .update(hostTunnelCaPem, "utf8")
  .digest("hex");
const service: KodeConnectService = {
  discovery: {
    protocol: "kode-connect",
    serviceId,
    signingIdentity: serviceIdentity,
    versions: [
      {
        major: 1,
        apiBaseUrl: `${serviceId}/v1`,
        authentication: {
          profile: KODE_CONNECT_AUTH_PROFILE,
          issuer: serviceId,
          resourceMetadataUrl: `${serviceId}/.well-known/oauth-protected-resource`,
          clientIds: { web: "test-web" },
        },
        environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
        capabilities: [KODE_CONNECT_CAPABILITIES.hostTunnel],
        hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
      },
    ],
  },
  version: {
    major: 1,
    apiBaseUrl: `${serviceId}/v1`,
    authentication: {
      profile: KODE_CONNECT_AUTH_PROFILE,
      issuer: serviceId,
      resourceMetadataUrl: `${serviceId}/.well-known/oauth-protected-resource`,
      clientIds: { web: "test-web" },
    },
    environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
    capabilities: [KODE_CONNECT_CAPABILITIES.hostTunnel],
    hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
  },
};

type ChallengeMode =
  | "valid"
  | "no-ca"
  | "missing-claim"
  | "mismatched-claim"
  | "missing-host-tunnel-url";
type TunnelCaMode =
  | "valid"
  | "wrong-signer"
  | "wrong-binding"
  | "wrong-operation"
  | "hash-mismatch"
  | "version-mismatch"
  | "conflict";

interface TestWorld {
  challengeMode: ChallengeMode;
  tunnelCaMode: TunnelCaMode;
  tunnelCaRequests: number;
}

const respond = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));

const requestBodyText = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? (request.body.text ?? new TextDecoder().decode(request.body.body))
    : "";

const makeHttpClient = (
  world: TestWorld,
  context: Context.Context<Digest.Digest | SecureRandom.SecureRandom | Signature.Signature>,
) =>
  HttpClient.make((request, url) =>
    Effect.gen(function* () {
      if (request.method === "GET" && url.pathname === "/v1/session") {
        const now = yield* Clock.currentTimeMillis;
        return yield* respond(request, 200, {
          issuer: serviceId,
          subject: "alice",
          serviceId,
          clientKeyThumbprint: jkt,
          scopes: ["environments:read", "host-links:write"],
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(now + 3_600_000)),
        });
      }
      if (request.method === "POST" && url.pathname === "/v1/host-link-challenges") {
        const requestBody = JSON.parse(requestBodyText(request)) as {
          transactionId: string;
          environmentId: string;
          label: string;
        };
        const binding = {
          environmentId: requestBody.environmentId,
          label: requestBody.label,
          hostIdentity,
          endpoint: {
            httpBaseUrl: `${serviceId}/e/bnd_1`,
            wsBaseUrl: "wss://connect.example.test/e/bnd_1",
          },
          bindingId: "bnd_1",
          serviceId,
          owner: { issuer: serviceId, subject: "alice" },
          serviceIdentity,
          ...(world.challengeMode === "missing-host-tunnel-url"
            ? {}
            : { hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel" }),
        };
        const claimedCa =
          world.challengeMode === "no-ca" || world.challengeMode === "missing-claim"
            ? undefined
            : world.challengeMode === "mismatched-claim"
              ? otherHostTunnelCaPem
              : hostTunnelCaPem;
        const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const challenge = yield* signRelayJwt({
          privateKey: servicePrivateKey,
          typ: KODE_CONNECT_PROOF_TYPES.challenge,
          payload: {
            iss: serviceId,
            aud: kodeConnectHostAudience(requestBody.environmentId),
            jti: "challenge-1",
            iat: nowSeconds,
            exp: nowSeconds + 600,
            binding,
            transactionId: requestBody.transactionId,
            ...(claimedCa === undefined ? {} : { hostTunnelCaPem: claimedCa }),
          },
        });
        return yield* respond(request, 200, {
          binding,
          transactionId: requestBody.transactionId,
          challenge,
          ...(world.challengeMode === "no-ca" ? {} : { hostTunnelCaPem }),
        });
      }
      if (request.method === "POST" && url.pathname === "/v1/host-links/bnd_1/tunnel-ca") {
        world.tunnelCaRequests += 1;
        if (world.tunnelCaMode === "conflict") {
          return yield* respond(request, 409, {
            type: "urn:kode-connect:problem:binding_conflict",
            title: "binding_conflict",
            status: 409,
            code: "binding_conflict",
          });
        }
        const binding = {
          environmentId: "host-a",
          label: "Test Host",
          hostIdentity,
          endpoint: {
            httpBaseUrl: `${serviceId}/e/bnd_1`,
            wsBaseUrl: "wss://connect.example.test/e/bnd_1",
          },
          bindingId: "bnd_1",
          serviceId,
          owner: { issuer: serviceId, subject: "alice" },
          serviceIdentity,
          hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
        };
        const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const commandClaims = {
          iss: serviceId,
          aud: kodeConnectHostAudience(binding.environmentId),
          jti: "command-1",
          iat: nowSeconds,
          exp: nowSeconds + 30,
          binding:
            world.tunnelCaMode === "wrong-binding" ? { ...binding, bindingId: "bnd_2" } : binding,
        };
        const proof = yield* signRelayJwt({
          privateKey: world.tunnelCaMode === "wrong-signer" ? hostPrivateKey : servicePrivateKey,
          typ: KODE_CONNECT_PROOF_TYPES.command,
          payload:
            world.tunnelCaMode === "wrong-operation"
              ? { ...commandClaims, operation: "health" }
              : {
                  ...commandClaims,
                  operation: "update-tunnel-ca",
                  hostTunnelCaPem,
                  caVersion: 2,
                },
        });
        return yield* respond(request, 200, {
          proof,
          hostTunnelCaSha256:
            world.tunnelCaMode === "hash-mismatch" ? "0".repeat(64) : hostTunnelCaSha256,
          caVersion: world.tunnelCaMode === "version-mismatch" ? 3 : 2,
        });
      }
      return yield* respond(request, 404, {
        type: "urn:kode-connect:problem:not_found",
        title: "not_found",
        status: 404,
        code: "not_found",
      });
    }).pipe(Effect.provideContext(context), Effect.orDie),
  );

const testLayer = (world: TestWorld) => {
  const signatureLayer = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));
  const cryptoLayer = Layer.mergeAll(
    Digest.layerWebCrypto,
    SecureRandom.layerWebCrypto,
    signatureLayer,
  );
  return Layer.mergeAll(
    cryptoLayer,
    Layer.effect(
      HttpClient.HttpClient,
      Effect.gen(function* () {
        const context = yield* Effect.context<
          Digest.Digest | SecureRandom.SecureRandom | Signature.Signature
        >();
        return makeHttpClient(world, context);
      }),
    ).pipe(Layer.provide(cryptoLayer)),
  );
};

const makeClient = () => makeKodeConnectClient({ service, accessToken: "access", key });

describe("KodeConnectClient host tunnel CA", () => {
  it.effect("requires the signed challenge CA and response CA to match the binding", () => {
    const world: TestWorld = {
      challengeMode: "valid",
      tunnelCaMode: "valid",
      tunnelCaRequests: 0,
    };
    return Effect.gen(function* () {
      const client = yield* makeClient();
      const registration = {
        environmentId: "host-a",
        label: "Test Host",
        hostIdentity,
        endpoint: {
          httpBaseUrl: `${serviceId}/e/bnd_1`,
          wsBaseUrl: "wss://connect.example.test/e/bnd_1",
        },
      };
      const challenge = yield* client.challengeLink(registration);
      expect(challenge.hostTunnelCaPem).toBe(hostTunnelCaPem);
      expect(challenge.binding.hostTunnelUrl).toBe(service.version.hostTunnelUrl);

      world.challengeMode = "no-ca";
      expect((yield* client.challengeLink(registration)).hostTunnelCaPem).toBeUndefined();

      for (const challengeMode of [
        "missing-claim",
        "mismatched-claim",
        "missing-host-tunnel-url",
      ] as const) {
        world.challengeMode = challengeMode;
        const error = yield* client.challengeLink(registration).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "KodeConnectClientError",
          code: "identity_conflict",
        });
      }
    }).pipe(Effect.provide(testLayer(world)));
  });

  it.effect("requests and verifies the service-signed update-tunnel-ca command", () => {
    const world: TestWorld = {
      challengeMode: "valid",
      tunnelCaMode: "valid",
      tunnelCaRequests: 0,
    };
    const binding = {
      environmentId: "host-a",
      label: "Test Host",
      hostIdentity,
      endpoint: {
        httpBaseUrl: `${serviceId}/e/bnd_1`,
        wsBaseUrl: "wss://connect.example.test/e/bnd_1",
      },
      bindingId: "bnd_1",
      serviceId,
      owner: { issuer: serviceId, subject: "alice" },
      serviceIdentity,
      hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
    };
    return Effect.gen(function* () {
      const client = yield* makeClient();
      const command = yield* client.issueTunnelCa(binding);
      expect(command).toMatchObject({
        hostTunnelCaSha256,
        caVersion: 2,
      });
      expect(command.proof.split(".")).toHaveLength(3);
      expect(world.tunnelCaRequests).toBe(1);

      for (const tunnelCaMode of ["wrong-signer", "wrong-binding", "wrong-operation"] as const) {
        world.tunnelCaMode = tunnelCaMode;
        const error = yield* client.issueTunnelCa(binding).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "KodeConnectClientError",
          code: "identity_conflict",
        });
      }
      for (const tunnelCaMode of ["hash-mismatch", "version-mismatch"] as const) {
        world.tunnelCaMode = tunnelCaMode;
        const error = yield* client.issueTunnelCa(binding).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "KodeConnectClientError",
          code: "invalid_response",
        });
      }
      world.tunnelCaMode = "conflict";
      expect(
        yield* client.issueTunnelCa(binding).pipe(
          Effect.flip,
          Effect.map((error) =>
            error._tag === "KodeConnectClientError" ? error.code : error._tag,
          ),
        ),
      ).toBe("binding_conflict");

      const requests = world.tunnelCaRequests;
      const wrongOwner = yield* client
        .issueTunnelCa({ ...binding, owner: { ...binding.owner, subject: "bob" } })
        .pipe(
          Effect.flip,
          Effect.map((error) =>
            error._tag === "KodeConnectClientError" ? error.code : error._tag,
          ),
        );
      expect(wrongOwner).toBe("identity_conflict");
      expect(world.tunnelCaRequests).toBe(requests);
    }).pipe(Effect.provide(testLayer(world)));
  });
});
