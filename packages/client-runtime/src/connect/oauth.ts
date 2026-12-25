import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ConnectionBlockedError, ConnectionTransientError } from "../connection/model.ts";
import { createProof, thumbprint, type DpopProofKey } from "../relay/dpopProof.ts";
import { ConnectControlPlaneHttp, type KodeConnectService } from "./kodeConnect.ts";
import type { ConnectPlatform, StoredConnectOAuthProfile } from "./catalogStore.ts";

export const connectSignInRequired = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "Kode Connect sign-in is no longer valid. Sign in again.",
  });
export const CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:device_code";

const deviceAuthorizationExpired = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "Kode Connect device authorization expired. Run the command again.",
  });
const deviceAuthorizationDenied = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "Kode Connect device authorization was denied.",
  });
const deviceAuthorizationInvalid = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    detail: "Kode Connect rejected the device authorization. Run the command again.",
  });
const invalidProfile = () =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: "The Kode Connect OAuth profile does not match the confirmed service.",
  });
const unavailable = () =>
  new ConnectionTransientError({
    reason: "relay-unavailable",
    detail: "The Kode Connect authorization service is unavailable.",
  });

const request = Effect.fn("ConnectOAuth.request")(function* (
  input: HttpClientRequest.HttpClientRequest,
) {
  const execute = yield* ConnectControlPlaneHttp;
  return yield* Effect.gen(function* () {
    const response = yield* execute(input);
    const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
    return { status: response.status, headers: response.headers, body };
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error", credentials: "omit" }),
    Effect.timeout("5 seconds"),
    Effect.mapError(unavailable),
  );
});

const ResourceMetadata = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.Array(Schema.String),
  dpop_signing_alg_values_supported: Schema.Array(Schema.String),
});
const AuthorizationMetadata = Schema.Struct({
  issuer: Schema.String,
  token_endpoint: Schema.String,
  authorization_endpoint: Schema.optionalKey(Schema.String),
  device_authorization_endpoint: Schema.optionalKey(Schema.String),
  revocation_endpoint: Schema.optionalKey(Schema.String),
  grant_types_supported: Schema.optionalKey(Schema.Array(Schema.String)),
  code_challenge_methods_supported: Schema.Array(Schema.String),
  dpop_signing_alg_values_supported: Schema.Array(Schema.String),
  authorization_response_iss_parameter_supported: Schema.Literal(true),
  token_endpoint_auth_methods_supported: Schema.Array(Schema.String),
});
const DeviceAuthorizationResponse = Schema.Struct({
  device_code: Schema.String.check(Schema.isMinLength(1)),
  user_code: Schema.String.check(Schema.isMinLength(1)),
  verification_uri: Schema.String.check(Schema.isMinLength(1)),
  verification_uri_complete: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  expires_in: Schema.Int.check(Schema.isGreaterThan(0)),
  interval: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
const TokenResponse = Schema.Struct({
  access_token: Schema.String.check(Schema.isMinLength(1)),
  token_type: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  expires_in: Schema.Int.check(Schema.isGreaterThan(0)),
});
const OAuthError = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optionalKey(Schema.String),
});
const decodeResourceMetadata = Schema.decodeUnknownEffect(ResourceMetadata);
const decodeAuthorizationMetadata = Schema.decodeUnknownEffect(AuthorizationMetadata);
const decodeDeviceAuthorizationResponse = Schema.decodeUnknownEffect(DeviceAuthorizationResponse);
const decodeTokenResponse = Schema.decodeUnknownEffect(TokenResponse);
const decodeOAuthError = Schema.decodeUnknownOption(OAuthError);

function sameIssuerOrigin(endpoint: string, issuer: string) {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === "https:" &&
      url.origin === new URL(issuer).origin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search
    );
  } catch {
    return false;
  }
}

function isHttpsVerificationUri(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

const requestedScope = (purpose?: "connect" | "host") =>
  "openid offline_access environments:read environments:connect" +
  (purpose === "host" || purpose === undefined ? " host-links:write" : "");

const discoverProfile = Effect.fn("ConnectOAuth.discoverProfile")(function* (
  service: KodeConnectService,
) {
  const { issuer, resourceMetadataUrl } = service.version.authentication;
  const resource = yield* request(HttpClientRequest.get(resourceMetadataUrl));
  if (resource.status !== 200) return yield* unavailable();
  const metadata = yield* decodeResourceMetadata(resource.body).pipe(
    Effect.mapError(invalidProfile),
  );
  if (
    metadata.resource !== service.discovery.serviceId ||
    metadata.authorization_servers.length !== 1 ||
    metadata.authorization_servers[0] !== issuer ||
    !metadata.dpop_signing_alg_values_supported.includes("ES256")
  )
    return yield* invalidProfile();
  const issuerUrl = new URL(issuer);
  const path = issuerUrl.pathname === "/" ? "" : issuerUrl.pathname;
  const response = yield* request(
    HttpClientRequest.get(issuerUrl.origin + "/.well-known/oauth-authorization-server" + path),
  );
  if (response.status !== 200) return yield* unavailable();
  const as = yield* decodeAuthorizationMetadata(response.body).pipe(
    Effect.mapError(invalidProfile),
  );
  if (
    as.issuer !== issuer ||
    !as.code_challenge_methods_supported.includes("S256") ||
    !as.dpop_signing_alg_values_supported.includes("ES256") ||
    !as.token_endpoint_auth_methods_supported.includes("none") ||
    !sameIssuerOrigin(as.token_endpoint, issuer) ||
    (as.revocation_endpoint !== undefined && !sameIssuerOrigin(as.revocation_endpoint, issuer)) ||
    (as.device_authorization_endpoint !== undefined &&
      !sameIssuerOrigin(as.device_authorization_endpoint, issuer))
  )
    return yield* invalidProfile();
  const deviceAuthorizationEndpoint =
    as.device_authorization_endpoint !== undefined &&
    (as.grant_types_supported === undefined ||
      as.grant_types_supported.includes(CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE))
      ? as.device_authorization_endpoint
      : undefined;
  return {
    oauth: {
      tokenEndpoint: as.token_endpoint,
      ...(as.revocation_endpoint === undefined
        ? {}
        : { revocationEndpoint: as.revocation_endpoint }),
    } satisfies StoredConnectOAuthProfile,
    authorizationEndpoint: as.authorization_endpoint,
    deviceAuthorizationEndpoint,
  };
});

export const discoverConnectOAuthProfile = (service: KodeConnectService) =>
  discoverProfile(service).pipe(Effect.map(({ oauth }) => oauth));

export const discoverConnectOAuthEndpoints = (service: KodeConnectService) =>
  discoverProfile(service).pipe(
    Effect.map((profile) => ({
      oauth: profile.oauth,
      ...(profile.authorizationEndpoint === undefined
        ? {}
        : { authorizationEndpoint: profile.authorizationEndpoint }),
      ...(profile.deviceAuthorizationEndpoint === undefined
        ? {}
        : { deviceAuthorizationEndpoint: profile.deviceAuthorizationEndpoint }),
    })),
  );

const discoverConnectAuthorizationProfile = Effect.fn("ConnectOAuth.discoverAuthorization")(
  function* (service: KodeConnectService) {
    const profile = yield* discoverProfile(service);
    if (
      !profile.authorizationEndpoint ||
      !sameIssuerOrigin(profile.authorizationEndpoint, service.version.authentication.issuer)
    )
      return yield* invalidProfile();
    return { ...profile.oauth, authorizationEndpoint: profile.authorizationEndpoint };
  },
);

export const requestConnectDeviceAuthorization = Effect.fn(
  "ConnectOAuth.requestDeviceAuthorization",
)(function* (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly key: DpopProofKey;
  readonly purpose?: "connect" | "host";
}) {
  const { service, platform, key } = input;
  const clientId = service.version.authentication.clientIds[platform];
  if (!clientId) return yield* invalidProfile();
  const profile = yield* discoverProfile(service);
  if (
    !profile.deviceAuthorizationEndpoint ||
    !sameIssuerOrigin(profile.deviceAuthorizationEndpoint, service.version.authentication.issuer)
  )
    return yield* invalidProfile();
  const dpopJkt = yield* thumbprint(key.publicJwk);
  const proof = yield* createProof({
    key,
    url: profile.deviceAuthorizationEndpoint,
    method: "POST",
  }).pipe(Effect.mapError(connectSignInRequired));
  const response = yield* request(
    HttpClientRequest.post(profile.deviceAuthorizationEndpoint).pipe(
      HttpClientRequest.setHeader("DPoP", proof),
      HttpClientRequest.bodyUrlParams({
        client_id: clientId,
        scope: requestedScope(input.purpose),
        resource: service.discovery.serviceId,
        dpop_jkt: dpopJkt,
      }),
    ),
  );
  if (response.status !== 200) {
    if (response.status >= 500 || response.status === 429) return yield* unavailable();
    if (decodeOAuthError(response.body)._tag === "Some") return yield* invalidProfile();
    return yield* unavailable();
  }
  const device = yield* decodeDeviceAuthorizationResponse(response.body).pipe(
    Effect.mapError(invalidProfile),
  );
  if (
    !isHttpsVerificationUri(device.verification_uri) ||
    (device.verification_uri_complete !== undefined &&
      !isHttpsVerificationUri(device.verification_uri_complete))
  )
    return yield* invalidProfile();
  return {
    deviceCode: device.device_code,
    userCode: device.user_code,
    verificationUri: device.verification_uri,
    verificationUriComplete: device.verification_uri_complete,
    expiresInSeconds: device.expires_in,
    intervalSeconds: device.interval ?? 5,
    deviceAuthorizationEndpoint: profile.deviceAuthorizationEndpoint,
    profile: profile.oauth,
  };
});

export function isConnectRedirectUri(value: string, platform: ConnectPlatform) {
  try {
    const url = new URL(value);
    if (url.href !== value || url.username || url.password || url.search || url.hash) return false;
    const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port;
    switch (platform) {
      case "web":
        return (
          url.pathname === "/connect-callback" &&
          (url.protocol === "https:" ||
            (url.protocol === "http:" &&
              (url.hostname === "localhost" || url.hostname === "127.0.0.1")))
        );
      case "desktop":
      case "cli":
        return loopback && url.pathname === "/kode-connect/callback";
      case "mobile":
        return (
          /^([a-z][a-z0-9]*\.)+kode-connect(-dev|-preview)?:$/u.test(url.protocol) &&
          url.hostname === "oauth" &&
          url.pathname === "/callback"
        );
    }
  } catch {
    return false;
  }
}

export const prepareConnectAuthorization = Effect.fn("ConnectOAuth.prepareAuthorization")(
  function* (input: {
    readonly service: KodeConnectService;
    readonly platform: ConnectPlatform;
    readonly redirectUri: string;
    readonly key: DpopProofKey;
    readonly purpose?: "connect" | "host";
  }) {
    const { service, platform, redirectUri, key } = input;
    const clientId = service.version.authentication.clientIds[platform];
    if (!clientId || !isConnectRedirectUri(redirectUri, platform)) return yield* invalidProfile();
    const profile = yield* discoverConnectAuthorizationProfile(service);
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const verifier = Base64Url.encode(yield* random.randomBytes(32));
    const state = Base64Url.encode(yield* random.randomBytes(32));
    const challenge = Base64Url.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)),
    );
    const url = new URL(profile.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      prompt: "login consent",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: requestedScope(input.purpose),
      resource: service.discovery.serviceId,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      dpop_jkt: yield* thumbprint(key.publicJwk),
    }).toString();
    return { authorizationUrl: url.href, state, verifier, profile };
  },
);

// The callback carries no authority until it matches the exact, unconsumed local transaction.
export function readConnectAuthorizationResponse(
  callbackUrl: string,
  expected: { readonly redirectUri: string; readonly issuer: string; readonly state: string },
) {
  try {
    const url = new URL(callbackUrl);
    if (url.hash || url.username || url.password) return undefined;
    const params = url.searchParams;
    const state = params.getAll("state");
    const issuer = params.getAll("iss");
    const codes = params.getAll("code");
    const errors = params.getAll("error");
    url.search = "";
    if (
      url.href !== expected.redirectUri ||
      state.length !== 1 ||
      state[0] !== expected.state ||
      issuer.length !== 1 ||
      issuer[0] !== expected.issuer
    )
      return undefined;
    if (errors.length === 1 && errors[0] && codes.length === 0) return { type: "denied" as const };
    if (errors.length || codes.length !== 1 || !codes[0]) return undefined;
    return { type: "code" as const, code: codes[0] };
  } catch {
    return undefined;
  }
}

const exchangeToken = Effect.fn("ConnectOAuth.exchangeToken")(function* (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly key: DpopProofKey;
  readonly grant:
    | { readonly grant_type: "refresh_token"; readonly refresh_token: string }
    | {
        readonly grant_type: "authorization_code";
        readonly code: string;
        readonly code_verifier: string;
        readonly redirect_uri: string;
      };
}) {
  const { service, platform, profile, key } = input;
  const clientId = service.version.authentication.clientIds[platform];
  if (!clientId || !sameIssuerOrigin(profile.tokenEndpoint, service.version.authentication.issuer))
    return yield* invalidProfile();
  let nonce: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = yield* createProof({
      key,
      url: profile.tokenEndpoint,
      method: "POST",
      ...(nonce ? { nonce } : {}),
    }).pipe(Effect.mapError(connectSignInRequired));
    const response = yield* request(
      HttpClientRequest.post(profile.tokenEndpoint).pipe(
        HttpClientRequest.setHeader("DPoP", proof),
        HttpClientRequest.bodyUrlParams({
          ...input.grant,
          client_id: clientId,
          resource: service.discovery.serviceId,
        }),
      ),
    );
    if (response.status === 200) {
      const token = yield* decodeTokenResponse(response.body).pipe(Effect.mapError(invalidProfile));
      if (token.token_type.toLowerCase() !== "dpop") return yield* invalidProfile();
      const refreshToken =
        token.refresh_token ??
        (input.grant.grant_type === "refresh_token" ? input.grant.refresh_token : undefined);
      if (!refreshToken) return yield* invalidProfile();
      return {
        accessToken: token.access_token,
        refreshToken,
        expiresAtEpochMs: (yield* Clock.currentTimeMillis) + token.expires_in * 1000,
      };
    }
    const parsed = decodeOAuthError(response.body);
    if (parsed._tag === "Some") {
      nonce = response.headers["dpop-nonce"];
      if (parsed.value.error === "use_dpop_nonce" && nonce && attempt === 0) continue;
      if (
        ["invalid_grant", "invalid_client", "invalid_dpop_proof", "use_dpop_nonce"].includes(
          parsed.value.error,
        )
      )
        return yield* connectSignInRequired();
    }
    return yield* unavailable();
  }
  return yield* connectSignInRequired();
});

export const refreshConnectOAuth = (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly refreshToken: string;
  readonly key: DpopProofKey;
}) =>
  exchangeToken({
    ...input,
    grant: { grant_type: "refresh_token", refresh_token: input.refreshToken },
  });

export const exchangeConnectAuthorization = (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly key: DpopProofKey;
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
}) =>
  exchangeToken({
    ...input,
    grant: {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
    },
  });

const pollDeviceTokenOnce = Effect.fn("ConnectOAuth.pollDeviceToken")(function* (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly key: DpopProofKey;
  readonly deviceCode: string;
  readonly nonce?: string;
}) {
  const { service, platform, profile, key, deviceCode } = input;
  const clientId = service.version.authentication.clientIds[platform];
  if (!clientId || !sameIssuerOrigin(profile.tokenEndpoint, service.version.authentication.issuer))
    return yield* invalidProfile();
  let nonce = input.nonce;
  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = yield* createProof({
      key,
      url: profile.tokenEndpoint,
      method: "POST",
      ...(nonce ? { nonce } : {}),
    }).pipe(Effect.mapError(connectSignInRequired));
    const response = yield* request(
      HttpClientRequest.post(profile.tokenEndpoint).pipe(
        HttpClientRequest.setHeader("DPoP", proof),
        HttpClientRequest.bodyUrlParams({
          grant_type: CONNECT_DEVICE_AUTHORIZATION_GRANT_TYPE,
          client_id: clientId,
          resource: service.discovery.serviceId,
          device_code: deviceCode,
        }),
      ),
    );
    const nextNonce = response.headers["dpop-nonce"];
    if (nextNonce) nonce = nextNonce;
    if (response.status === 200) {
      const token = yield* decodeTokenResponse(response.body).pipe(Effect.mapError(invalidProfile));
      if (token.token_type.toLowerCase() !== "dpop" || !token.refresh_token)
        return yield* invalidProfile();
      return {
        type: "authorized" as const,
        nonce,
        token: {
          accessToken: token.access_token,
          refreshToken: token.refresh_token,
          expiresAtEpochMs: (yield* Clock.currentTimeMillis) + token.expires_in * 1000,
        },
      };
    }
    const parsed = decodeOAuthError(response.body);
    if (parsed._tag === "Some") {
      if (parsed.value.error === "use_dpop_nonce" && nonce && attempt === 0) continue;
      switch (parsed.value.error) {
        case "authorization_pending":
          return { type: "pending" as const, nonce };
        case "slow_down":
          return { type: "slow_down" as const, nonce };
        case "expired_token":
          return { type: "expired" as const, nonce };
        case "access_denied":
          return { type: "denied" as const, nonce };
        case "invalid_grant":
        case "invalid_client":
        case "invalid_dpop_proof":
          return yield* deviceAuthorizationInvalid();
        default:
          break;
      }
    }
    if (response.status === 429 || response.status >= 500) {
      return { type: "transient" as const, nonce };
    }
    return yield* deviceAuthorizationInvalid();
  }
  return yield* deviceAuthorizationInvalid();
});

export const waitForConnectDeviceAuthorization = Effect.fn(
  "ConnectOAuth.waitForDeviceAuthorization",
)(function* (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly key: DpopProofKey;
  readonly deviceCode: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}) {
  if (
    !input.service.version.authentication.clientIds[input.platform] ||
    !sameIssuerOrigin(input.profile.tokenEndpoint, input.service.version.authentication.issuer) ||
    !Number.isFinite(input.expiresInSeconds) ||
    input.expiresInSeconds <= 0 ||
    !Number.isFinite(input.intervalSeconds) ||
    input.intervalSeconds <= 0
  )
    return yield* invalidProfile();
  const deadlineEpochMs = (yield* Clock.currentTimeMillis) + input.expiresInSeconds * 1000;
  let intervalSeconds = input.intervalSeconds;
  let nextDelayMs = intervalSeconds * 1000;
  let nonce: string | undefined;
  while (true) {
    const now = yield* Clock.currentTimeMillis;
    if (now >= deadlineEpochMs) return yield* deviceAuthorizationExpired();
    const sleepMs = Math.min(nextDelayMs, deadlineEpochMs - now);
    if (sleepMs > 0) yield* Effect.sleep(Duration.millis(sleepMs));
    if ((yield* Clock.currentTimeMillis) >= deadlineEpochMs)
      return yield* deviceAuthorizationExpired();
    const remainingMs = deadlineEpochMs - (yield* Clock.currentTimeMillis);
    if (remainingMs <= 0) return yield* deviceAuthorizationExpired();
    const outcome = yield* pollDeviceTokenOnce({
      service: input.service,
      platform: input.platform,
      profile: input.profile,
      key: input.key,
      deviceCode: input.deviceCode,
      ...(nonce === undefined ? {} : { nonce }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(remainingMs),
        orElse: () => Effect.fail(deviceAuthorizationExpired()),
      }),
      Effect.result,
    );
    if ((yield* Clock.currentTimeMillis) >= deadlineEpochMs)
      return yield* deviceAuthorizationExpired();
    if (outcome._tag === "Failure") {
      if (outcome.failure._tag !== "ConnectionTransientError") return yield* outcome.failure;
      nextDelayMs = Math.min(Math.max(nextDelayMs * 2, intervalSeconds * 1000), 30_000);
      continue;
    }
    const result = outcome.success;
    nonce = result.nonce;
    if (result.type === "authorized") return result.token;
    if (result.type === "expired") return yield* deviceAuthorizationExpired();
    if (result.type === "denied") return yield* deviceAuthorizationDenied();
    if (result.type === "transient") {
      nextDelayMs = Math.min(Math.max(nextDelayMs * 2, intervalSeconds * 1000), 30_000);
      continue;
    }
    if (result.type === "slow_down") {
      intervalSeconds += 5;
      nextDelayMs = intervalSeconds * 1000;
      continue;
    }
    nextDelayMs = intervalSeconds * 1000;
  }
});

export const revokeConnectOAuth = Effect.fn("ConnectOAuth.revoke")(function* (input: {
  readonly service: KodeConnectService;
  readonly platform: ConnectPlatform;
  readonly profile: StoredConnectOAuthProfile;
  readonly token: string;
  readonly hint: "access_token" | "refresh_token";
}) {
  const { service, platform, profile } = input;
  const endpoint = profile.revocationEndpoint;
  if (endpoint === undefined) return;
  const clientId = service.version.authentication.clientIds[platform];
  if (!clientId || !sameIssuerOrigin(endpoint, service.version.authentication.issuer))
    return yield* invalidProfile();
  const response = yield* request(
    HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.bodyUrlParams({
        client_id: clientId,
        token: input.token,
        token_type_hint: input.hint,
      }),
    ),
  );
  if (response.status !== 200) return yield* unavailable();
});
