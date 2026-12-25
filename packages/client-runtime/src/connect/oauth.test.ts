import {
  KODE_CONNECT_AUTH_PROFILE,
  KODE_CONNECT_ENVIRONMENT_PROFILE,
} from "@t3tools/contracts/kode-connect";
import { describe, expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import {
  matchesKodeConnectService,
  ConnectControlPlaneHttp,
  type KodeConnectService,
} from "./kodeConnect.ts";
import {
  CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE,
  discoverConnectOAuthEndpoints,
  isConnectRedirectUri,
  readConnectAuthorizationResponse,
  requestConnectDeviceAuthorization,
  waitForConnectDeviceAuthorization,
} from "./oauth.ts";
import { thumbprint, type DpopProofKey } from "../relay/dpopProof.ts";

describe("Connect OAuth callback identity", () => {
  const expected = {
    redirectUri: "https://client.example/connect-callback",
    issuer: "https://issuer.example",
    state: "transaction-a",
  };
  const reply = (fields: Record<string, string>) =>
    expected.redirectUri + "?" + new URLSearchParams(fields);
  const valid = reply({ state: expected.state, iss: expected.issuer, code: "one-time-code" });
  it("accepts only the exact callback, state and response issuer", () => {
    expect(readConnectAuthorizationResponse(valid, expected)).toEqual({
      type: "code",
      code: "one-time-code",
    });
    for (const wrong of [
      valid.replace("client.example", "another.example"),
      valid.replace("connect-callback", "connect-callback/"),
      valid.replace("transaction-a", "transaction-b"),
      valid.replace("issuer.example", "other.example"),
      valid + "&state=transaction-a",
      valid + "&iss=https%3A%2F%2Fissuer.example",
      valid + "&code=another",
      valid + "&error=access_denied",
      valid + "#unexpected",
      reply({ state: expected.state, code: "code" }),
    ])
      expect(readConnectAuthorizationResponse(wrong, expected)).toBeUndefined();
    expect(
      readConnectAuthorizationResponse(
        reply({ state: expected.state, iss: expected.issuer, error: "access_denied" }),
        expected,
      ),
    ).toEqual({ type: "denied" });
  });
  it("keeps registered platform callback boundaries distinct", () => {
    expect(isConnectRedirectUri(expected.redirectUri, "web")).toBe(true);
    expect(isConnectRedirectUri("http://localhost:5173/connect-callback", "web")).toBe(true);
    expect(isConnectRedirectUri("http://company.example/connect-callback", "web")).toBe(false);
    expect(
      isConnectRedirectUri(
        "https://client.example/connect-callback?next=https://elsewhere.example",
        "web",
      ),
    ).toBe(false);
    expect(isConnectRedirectUri("http://127.0.0.1:49153/kode-connect/callback", "desktop")).toBe(
      true,
    );
    expect(isConnectRedirectUri("http://127.0.0.1:49153/kode-connect/callback", "cli")).toBe(true);
    expect(isConnectRedirectUri("http://0.0.0.0:49153/kode-connect/callback", "desktop")).toBe(
      false,
    );
    expect(isConnectRedirectUri(expected.redirectUri, "desktop")).toBe(false);
    expect(isConnectRedirectUri("com.cmkk.kode-connect-dev://oauth/callback", "mobile")).toBe(true);
    expect(isConnectRedirectUri("t3code://oauth/callback", "mobile")).toBe(false);
    expect(isConnectRedirectUri("com.cmkk.kode-connect-dev://other/callback", "mobile")).toBe(
      false,
    );
  });
});

it("pins the current OAuth client across capability and platform changes", () => {
  const serviceId = "https://connect.example";
  const service = (
    desktop: string,
    web?: string,
    options: Partial<Pick<KodeConnectService["version"], "capabilities" | "hostTunnelUrl">> = {},
  ): KodeConnectService => {
    const version = {
      major: 1,
      apiBaseUrl: serviceId + "/v1",
      authentication: {
        profile: "oauth2-pkce-dpop-v1",
        issuer: serviceId,
        resourceMetadataUrl: serviceId + "/.well-known/oauth-protected-resource",
        clientIds: { desktop, ...(web ? { web } : {}) },
      },
      environmentAccessProfile: "kode-environment-dpop-v1",
      capabilities: [],
      ...options,
    };
    return {
      discovery: {
        protocol: "kode-connect",
        serviceId,
        signingIdentity: { keyId: "key", publicKey: "public-key" },
        versions: [version],
      },
      version,
    };
  };
  const saved = service("kode-desktop");
  const upgraded = service("kode-desktop", "kode-web");
  expect(matchesKodeConnectService(saved, upgraded, "desktop")).toBe(true);
  const extended = service("kode-desktop", "kode-web", { capabilities: ["directory-search-v1"] });
  expect(matchesKodeConnectService(upgraded, extended, "desktop")).toBe(true);
  const tunnel = (path: string) =>
    service("kode-desktop", "kode-web", {
      capabilities: ["host-tunnel-v1"],
      hostTunnelUrl: "wss://connect.example/v1/" + path,
    });
  expect(matchesKodeConnectService(tunnel("host"), tunnel("other"), "desktop")).toBe(false);
  const rotated = {
    ...upgraded,
    discovery: { ...upgraded.discovery, signingIdentity: { keyId: "new", publicKey: "new-key" } },
  };
  expect(matchesKodeConnectService(saved, rotated, "desktop")).toBe(false);
  expect(matchesKodeConnectService(saved, service("other"), "desktop")).toBe(false);
  expect(matchesKodeConnectService(upgraded, service("kode-desktop", "other"), "web")).toBe(false);
});

describe("Connect OAuth device authorization", () => {
  const serviceId = "https://connect.example.test";
  const tokenEndpoint = serviceId + "/oauth/token";
  const deviceEndpoint = serviceId + "/oauth/device_authorization";
  const clientId = "kode-cli";
  const version = {
    major: 1,
    apiBaseUrl: serviceId + "/v1",
    authentication: {
      profile: KODE_CONNECT_AUTH_PROFILE,
      issuer: serviceId,
      resourceMetadataUrl: serviceId + "/.well-known/oauth-protected-resource",
      clientIds: { cli: clientId },
    },
    environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
    capabilities: [],
  } as const;
  const service: KodeConnectService = {
    discovery: {
      protocol: "kode-connect",
      serviceId,
      signingIdentity: {
        keyId: "A".repeat(43),
        publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
      },
      versions: [version],
    },
    version,
  };
  const key: DpopProofKey = {
    publicJwk: {
      kty: "EC",
      crv: "P-256",
      x: "A".repeat(43),
      y: "B".repeat(43),
    },
    sign: () => Effect.succeed(new Uint8Array(64)),
  };
  const cryptoLayer = Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto);
  const testLayer = Layer.mergeAll(
    cryptoLayer,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected HTTP client execution")),
    ),
  );
  const requestBodyText = (request: HttpClientRequest.HttpClientRequest) =>
    request.body._tag === "Uint8Array"
      ? (request.body.text ?? new TextDecoder().decode(request.body.body))
      : "";
  const decodeJwtPart = (part: string) =>
    JSON.parse(Result.getOrThrow(Base64Url.decodeString(part))) as Record<string, unknown>;
  const decodeProof = (proof: string) => {
    const [header, payload] = proof.split(".");
    expect(header).toBeDefined();
    expect(payload).toBeDefined();
    return {
      header: decodeJwtPart(header!),
      payload: decodeJwtPart(payload!),
    };
  };
  const respond = (
    request: HttpClientRequest.HttpClientRequest,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status, headers })));
  type TokenReply = {
    readonly status: number;
    readonly body: unknown;
    readonly headers?: Record<string, string>;
    readonly networkError?: boolean;
    readonly delayMs?: number;
  };
  const makeWorld = (
    options: {
      readonly advertiseDevice?: boolean;
      readonly grantTypesSupported?: ReadonlyArray<string> | null;
      readonly device?: unknown;
      readonly tokenReplies?: ReadonlyArray<TokenReply>;
    } = {},
  ) => {
    const requests: Array<{
      readonly method: string;
      readonly path: string;
      readonly dpop: string | undefined;
      readonly body: string;
    }> = [];
    const tokenReplies = [...(options.tokenReplies ?? [])];
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.gen(function* () {
        const url = new URL(request.url);
        const body = requestBodyText(request);
        requests.push({
          method: request.method,
          path: url.pathname,
          dpop: request.headers["dpop"],
          body,
        });
        if (url.pathname === "/.well-known/oauth-protected-resource") {
          return yield* respond(request, 200, {
            resource: serviceId,
            authorization_servers: [serviceId],
            dpop_signing_alg_values_supported: ["ES256"],
          });
        }
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          const grantTypesSupported =
            options.grantTypesSupported === undefined
              ? ["authorization_code", "refresh_token", CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE]
              : options.grantTypesSupported;
          return yield* respond(request, 200, {
            issuer: serviceId,
            authorization_endpoint: serviceId + "/oauth/authorize",
            ...(options.advertiseDevice === false
              ? {}
              : { device_authorization_endpoint: deviceEndpoint }),
            token_endpoint: tokenEndpoint,
            revocation_endpoint: serviceId + "/oauth/revoke",
            ...(grantTypesSupported === null ? {} : { grant_types_supported: grantTypesSupported }),
            code_challenge_methods_supported: ["S256"],
            dpop_signing_alg_values_supported: ["ES256"],
            authorization_response_iss_parameter_supported: true,
            token_endpoint_auth_methods_supported: ["none"],
          });
        }
        if (url.pathname === "/oauth/device_authorization" && request.method === "POST") {
          return yield* respond(
            request,
            200,
            options.device ?? {
              device_code: "device-code",
              user_code: "BCDF-GHJK",
              verification_uri: serviceId + "/oauth/device",
              verification_uri_complete: serviceId + "/oauth/device?user_code=BCDF-GHJK",
              expires_in: 600,
              interval: 5,
            },
          );
        }
        if (url.pathname === "/oauth/token" && request.method === "POST") {
          const reply = tokenReplies.shift();
          if (!reply) return yield* Effect.die(new Error("Unexpected device-token poll"));
          if (reply.networkError)
            return yield* new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            });
          if (reply.delayMs) yield* Effect.sleep(Duration.millis(reply.delayMs));
          return yield* respond(request, reply.status, reply.body, reply.headers ?? {});
        }
        return yield* respond(request, 404, { error: "not_found" });
      });
    return { execute, requests, tokenReplies };
  };

  it.effect("uses an advertised device endpoint and sends dpop_jkt with a matching proof", () =>
    Effect.gen(function* () {
      const advertised = makeWorld();
      const endpoints = yield* discoverConnectOAuthEndpoints(service).pipe(
        Effect.provideService(ConnectControlPlaneHttp, advertised.execute),
      );
      expect(endpoints.deviceAuthorizationEndpoint).toBe(deviceEndpoint);

      const withoutGrant = makeWorld({
        grantTypesSupported: ["authorization_code", "refresh_token"],
      });
      expect(
        (yield* discoverConnectOAuthEndpoints(service).pipe(
          Effect.provideService(ConnectControlPlaneHttp, withoutGrant.execute),
        )).deviceAuthorizationEndpoint,
      ).toBeUndefined();

      const withoutField = makeWorld({ grantTypesSupported: null });
      expect(
        (yield* discoverConnectOAuthEndpoints(service).pipe(
          Effect.provideService(ConnectControlPlaneHttp, withoutField.execute),
        )).deviceAuthorizationEndpoint,
      ).toBe(deviceEndpoint);

      const world = makeWorld();
      const device = yield* requestConnectDeviceAuthorization({
        service,
        platform: "cli",
        key,
        purpose: "host",
      }).pipe(Effect.provideService(ConnectControlPlaneHttp, world.execute));
      expect(device).toMatchObject({
        deviceCode: "device-code",
        userCode: "BCDF-GHJK",
        verificationUri: serviceId + "/oauth/device",
        verificationUriComplete: serviceId + "/oauth/device?user_code=BCDF-GHJK",
        expiresInSeconds: 600,
        intervalSeconds: 5,
        deviceAuthorizationEndpoint: deviceEndpoint,
        profile: { tokenEndpoint, revocationEndpoint: serviceId + "/oauth/revoke" },
      });

      const request = world.requests.find((item) => item.path === "/oauth/device_authorization");
      expect(request?.method).toBe("POST");
      const body = new URLSearchParams(request?.body);
      expect(body.get("client_id")).toBe(clientId);
      expect(body.get("resource")).toBe(serviceId);
      expect(body.get("scope")).toBe(
        "openid offline_access environments:read environments:connect host-links:write",
      );
      expect(body.get("dpop_jkt")).toBe(yield* thumbprint(key.publicJwk));
      expect(request?.dpop).toBeDefined();
      const proof = decodeProof(request!.dpop!);
      expect(proof.header).toMatchObject({
        typ: "dpop+jwt",
        alg: "ES256",
        jwk: key.publicJwk,
      });
      expect(proof.payload).toMatchObject({ htm: "POST", htu: deviceEndpoint });
      expect(typeof proof.payload.jti).toBe("string");
      expect(typeof proof.payload.iat).toBe("number");
      expect(proof.payload.ath).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("honors nonce, interval, slow_down, single-use flow, and returns the bound token", () =>
    Effect.gen(function* () {
      const nonce = "device-nonce-1";
      const world = makeWorld({
        tokenReplies: [
          { status: 400, body: { error: "use_dpop_nonce" }, headers: { "dpop-nonce": nonce } },
          { status: 400, body: { error: "authorization_pending" } },
          { status: 400, body: { error: "slow_down" } },
          { status: 400, body: { error: "authorization_pending" } },
          {
            status: 200,
            body: {
              access_token: "access-1",
              token_type: "DPoP",
              refresh_token: "refresh-1",
              expires_in: 300,
            },
          },
        ],
      });
      const fiber = yield* waitForConnectDeviceAuthorization({
        service,
        platform: "cli",
        profile: { tokenEndpoint },
        key,
        deviceCode: "device-code",
        expiresInSeconds: 600,
        intervalSeconds: 5,
      }).pipe(
        Effect.provideService(ConnectControlPlaneHttp, world.execute),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(0);
      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(2);
      expect(decodeProof(world.requests[0]!.dpop!).payload.nonce).toBeUndefined();
      expect(decodeProof(world.requests[1]!.dpop!).payload.nonce).toBe(nonce);

      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(3);
      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(3);
      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(4);
      yield* TestClock.adjust("10 seconds");
      expect(world.requests).toHaveLength(5);

      const token = yield* Fiber.join(fiber);
      expect(token).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1" });
      expect(typeof token.expiresAtEpochMs).toBe("number");
      const jtis = new Set(
        world.requests.map((request) => decodeProof(request.dpop!).payload.jti as string),
      );
      expect(jtis.size).toBe(world.requests.length);
      for (const request of world.requests) {
        const body = new URLSearchParams(request.body);
        expect(body.get("grant_type")).toBe(CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE);
        expect(body.get("client_id")).toBe(clientId);
        expect(body.get("resource")).toBe(serviceId);
        expect(body.get("device_code")).toBe("device-code");
        const proof = decodeProof(request.dpop!);
        expect(proof.header).toMatchObject({ jwk: key.publicJwk });
        expect(proof.payload).toMatchObject({ htm: "POST", htu: tokenEndpoint });
        expect(proof.payload.ath).toBeUndefined();
      }
      expect(decodeProof(world.requests[2]!.dpop!).payload.nonce).toBe(nonce);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("retries transient poll failures with backoff and preserves the server nonce", () =>
    Effect.gen(function* () {
      const nonce = "transient-nonce";
      const world = makeWorld({
        tokenReplies: [
          { status: 0, body: null, networkError: true },
          {
            status: 503,
            body: { error: "service_unavailable" },
            headers: { "dpop-nonce": nonce },
          },
          {
            status: 200,
            body: {
              access_token: "access-1",
              token_type: "DPoP",
              refresh_token: "refresh-1",
              expires_in: 300,
            },
          },
        ],
      });
      const fiber = yield* waitForConnectDeviceAuthorization({
        service,
        platform: "cli",
        profile: { tokenEndpoint },
        key,
        deviceCode: "device-code",
        expiresInSeconds: 600,
        intervalSeconds: 5,
      }).pipe(
        Effect.provideService(ConnectControlPlaneHttp, world.execute),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(0);
      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(1);
      yield* TestClock.adjust("10 seconds");
      expect(world.requests).toHaveLength(2);
      yield* TestClock.adjust("20 seconds");
      expect(world.requests).toHaveLength(3);
      expect(decodeProof(world.requests[1]!.dpop!).payload.nonce).toBeUndefined();
      expect(decodeProof(world.requests[2]!.dpop!).payload.nonce).toBe(nonce);
      expect(yield* Fiber.join(fiber)).toMatchObject({
        accessToken: "access-1",
        refreshToken: "refresh-1",
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("stops retrying transient poll failures at the authorization deadline", () =>
    Effect.gen(function* () {
      const world = makeWorld({
        tokenReplies: Array.from({ length: 10 }, () => ({
          status: 0,
          body: null,
          networkError: true,
        })),
      });
      const fiber = yield* waitForConnectDeviceAuthorization({
        service,
        platform: "cli",
        profile: { tokenEndpoint },
        key,
        deviceCode: "device-code",
        expiresInSeconds: 20,
        intervalSeconds: 5,
      }).pipe(
        Effect.provideService(ConnectControlPlaneHttp, world.execute),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(0);
      yield* TestClock.adjust("5 seconds");
      expect(world.requests).toHaveLength(1);
      yield* TestClock.adjust("10 seconds");
      expect(world.requests).toHaveLength(2);
      yield* TestClock.adjust("5 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error).toMatchObject({ _tag: "ConnectionBlockedError" });
      expect(error).toHaveProperty("message", expect.stringContaining("expired"));
      expect(world.requests).toHaveLength(2);
      yield* TestClock.adjust("1 minute");
      expect(world.requests).toHaveLength(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("expires a hung or late-successful poll at the authorization deadline", () =>
    Effect.gen(function* () {
      const runUntilExpired = (
        delayMs: number,
        expiresInSeconds: number,
        intervalSeconds: number,
      ) =>
        Effect.gen(function* () {
          const world = makeWorld({
            tokenReplies: [
              {
                status: 200,
                body: {
                  access_token: "late-access",
                  token_type: "DPoP",
                  refresh_token: "late-refresh",
                  expires_in: 300,
                },
                delayMs,
              },
            ],
          });
          const fiber = yield* waitForConnectDeviceAuthorization({
            service,
            platform: "cli",
            profile: { tokenEndpoint },
            key,
            deviceCode: "device-code",
            expiresInSeconds,
            intervalSeconds,
          }).pipe(
            Effect.provideService(ConnectControlPlaneHttp, world.execute),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust(0);
          yield* TestClock.adjust(Duration.seconds(expiresInSeconds));
          const error = yield* Effect.flip(Fiber.join(fiber));
          expect(error).toMatchObject({ _tag: "ConnectionBlockedError" });
          expect(error).toHaveProperty("message", expect.stringContaining("expired"));
          expect(world.requests).toHaveLength(1);
          yield* TestClock.adjust("1 minute");
          expect(world.requests).toHaveLength(1);
        });
      yield* runUntilExpired(5000, 3, 2);
      yield* runUntilExpired(1000, 2, 1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "maps denial and expiry without issuing a token, and stops polling at its deadline",
    () =>
      Effect.gen(function* () {
        const waitForError = (
          tokenReplies: ReadonlyArray<TokenReply>,
          delays: ReadonlyArray<Duration.Duration>,
        ) =>
          Effect.gen(function* () {
            const world = makeWorld({ tokenReplies });
            const fiber = yield* waitForConnectDeviceAuthorization({
              service,
              platform: "cli",
              profile: { tokenEndpoint },
              key,
              deviceCode: "device-code",
              expiresInSeconds: 600,
              intervalSeconds: 5,
            }).pipe(
              Effect.provideService(ConnectControlPlaneHttp, world.execute),
              Effect.forkChild({ startImmediately: true }),
            );
            yield* TestClock.adjust(0);
            for (const delay of delays) yield* TestClock.adjust(delay);
            return { error: yield* Effect.flip(Fiber.join(fiber)), requests: world.requests };
          });

        const denied = yield* waitForError(
          [{ status: 400, body: { error: "access_denied" } }],
          [Duration.seconds(5)],
        );
        expect(denied.error).toMatchObject({ _tag: "ConnectionBlockedError" });
        expect(denied.error.message).toContain("denied");
        expect(denied.requests).toHaveLength(1);

        const expired = yield* waitForError(
          [{ status: 400, body: { error: "expired_token" } }],
          [Duration.seconds(5)],
        );
        expect(expired.error).toMatchObject({ _tag: "ConnectionBlockedError" });
        expect(expired.error.message).toContain("expired");
        expect(expired.requests).toHaveLength(1);

        for (const invalid of ["invalid_grant", "invalid_client", "invalid_dpop_proof"] as const) {
          const invalidResult = yield* waitForError(
            [{ status: 400, body: { error: invalid } }],
            [Duration.seconds(5)],
          );
          expect(invalidResult.error).toMatchObject({ _tag: "ConnectionBlockedError" });
          expect(invalidResult.requests).toHaveLength(1);
        }
        const permanent = yield* waitForError(
          [{ status: 401, body: { error: "invalid_token" } }],
          [Duration.seconds(5)],
        );
        expect(permanent.error).toMatchObject({ _tag: "ConnectionBlockedError" });
        expect(permanent.requests).toHaveLength(1);
        for (const response of [
          { status: 400, body: {} },
          { status: 401, body: null },
          { status: 403, body: null },
        ] as const) {
          const rejected = yield* waitForError([response], [Duration.seconds(5)]);
          expect(rejected.error).toMatchObject({ _tag: "ConnectionBlockedError" });
          expect(rejected.requests).toHaveLength(1);
        }

        const localExpiryWorld = makeWorld();
        const localExpiry = yield* waitForConnectDeviceAuthorization({
          service,
          platform: "cli",
          profile: { tokenEndpoint },
          key,
          deviceCode: "device-code",
          expiresInSeconds: 1,
          intervalSeconds: 5,
        }).pipe(
          Effect.provideService(ConnectControlPlaneHttp, localExpiryWorld.execute),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust(0);
        yield* TestClock.adjust("5 seconds");
        const localExpiryError = yield* Effect.flip(Fiber.join(localExpiry));
        expect(localExpiryError).toMatchObject({ _tag: "ConnectionBlockedError" });
        expect(localExpiryError.message).toContain("expired");
        expect(localExpiryWorld.requests).toHaveLength(0);
      }).pipe(Effect.provide(testLayer)),
  );
});
