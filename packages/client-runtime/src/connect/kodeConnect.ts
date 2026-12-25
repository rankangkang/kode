import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import {
  KODE_CONNECT_DISCOVERY_PATH,
  KODE_CONNECT_HOST_PATH,
  KODE_CONNECT_LINK_TTL_SECONDS,
  KodeConnectLinkChallenge,
  KodeConnectLinkChallengeClaims,
  KodeConnectHostLinkClaims,
  KodeConnectHostCommand,
  KodeConnectLinkState,
  KodeConnectTunnelCaUpdate,
  type KodeConnectHostRegistration,
  type KodeConnectBinding,
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KODE_CONNECT_PROOF_TYPES,
  KodeConnectDiscovery,
  KodeConnectDirectory,
  KodeConnectGrant,
  KodeConnectHostIdentityClaims,
  KodeConnectHostReceipt,
  KodeConnectOrigin,
  KodeConnectProblem,
  KodeConnectProofEnvelope,
  KodeConnectSession,
  KodeConnectStatus,
  kodeConnectHostAudience,
  selectKodeConnectVersion,
} from "@t3tools/contracts/kode-connect";
import {
  kodeConnectSigningIdentity,
  verifyKodeConnectProof,
} from "@t3tools/shared/kodeConnectProof";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import {
  exchangeRemoteDpopAccessToken,
  resolveRemoteDpopWebSocketConnectionUrl,
} from "../authorization/remote.ts";
import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "../connection/compatibility.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import { createProof, thumbprint, type DpopProofKey } from "../relay/dpopProof.ts";
import { kodeConnectHostTunnelCaMatches } from "./protocolCapabilities.ts";

export class KodeConnectClientError extends Schema.TaggedError<KodeConnectClientError>()(
  "KodeConnectClientError",
  {
    stage: Schema.Literals(["service", "host"]),
    code: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return `Kode Connect ${this.stage}: ${this.code}.`;
  }
}

const isConnectOrigin = Schema.is(KodeConnectOrigin);
const isClientError = Schema.is(KodeConnectClientError);
const same = (left: unknown, right: unknown) => stableStringify(left) === stableStringify(right);
const fail = (stage: KodeConnectClientError["stage"], code: string) =>
  new KodeConnectClientError({ stage, code });

/** Desktop preserves its renderer Origin for control-plane CORS, while host traffic uses the native proxy policy. */
export class ConnectControlPlaneHttp extends Context.Reference<typeof HttpClient.execute>(
  "@t3tools/client-runtime/connect/ConnectControlPlaneHttp",
  { defaultValue: () => HttpClient.execute },
) {}

const directRequest = Effect.fn("kodeConnectClient.request")(function* (
  request: HttpClientRequest.HttpClientRequest,
  stage: KodeConnectClientError["stage"],
  readErrors = false,
) {
  const execute = stage === "service" ? yield* ConnectControlPlaneHttp : HttpClient.execute;
  return yield* Effect.gen(function* () {
    const response = yield* execute(request);
    const isTransientStatus = response.status >= 500 || response.status === 429;
    const json =
      response.status === 200 || readErrors
        ? yield* response.json.pipe(
            Effect.mapError(
              (cause) =>
                new KodeConnectClientError({
                  stage,
                  code: isTransientStatus
                    ? stage === "service"
                      ? "service_unavailable"
                      : "host_unreachable"
                    : "invalid_response",
                  cause,
                }),
            ),
          )
        : undefined;
    return { status: response.status, headers: response.headers, json };
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout("5 seconds"),
    Effect.mapError((cause) =>
      isClientError(cause)
        ? cause
        : new KodeConnectClientError({
            stage,
            code: stage === "service" ? "service_unavailable" : "host_unreachable",
            cause,
          }),
    ),
  );
});

const decodeResponse = <A>(
  schema: Schema.ConstraintDecoder<A>,
  stage: KodeConnectClientError["stage"],
  body: unknown,
) =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError(
      (cause) => new KodeConnectClientError({ stage, code: "invalid_response", cause }),
    ),
  );

export const discoverKodeConnect = Effect.fn("kodeConnectClient.discover")(function* (
  origin: string,
  platform: keyof KodeConnectDiscovery["versions"][number]["authentication"]["clientIds"],
) {
  if (!isConnectOrigin(origin)) return yield* fail("service", "invalid_request");
  const response = yield* directRequest(
    HttpClientRequest.get(origin + KODE_CONNECT_DISCOVERY_PATH),
    "service",
  );
  if (response.status !== 200) return yield* fail("service", "service_unavailable");
  const discovery = yield* decodeResponse(KodeConnectDiscovery, "service", response.json);
  const version = selectKodeConnectVersion(discovery, origin, platform);
  if (!version) return yield* fail("service", "unsupported_profile");
  const identity = yield* kodeConnectSigningIdentity(discovery.signingIdentity.publicKey).pipe(
    Effect.mapError(
      (cause) => new KodeConnectClientError({ stage: "service", code: "identity_conflict", cause }),
    ),
  );
  if (identity.keyId !== discovery.signingIdentity.keyId)
    return yield* fail("service", "identity_conflict");
  return { discovery, version };
});

export function matchesKodeConnectService(
  saved: KodeConnectService,
  discovered: KodeConnectService,
  platform: keyof KodeConnectService["version"]["authentication"]["clientIds"],
) {
  // Version selection validates required capabilities. Only pin trust and routing for this client.
  const pins = ({ discovery, version }: KodeConnectService) => ({
    serviceId: discovery.serviceId,
    signingIdentity: discovery.signingIdentity,
    major: version.major,
    apiBaseUrl: version.apiBaseUrl,
    hostTunnelUrl: version.hostTunnelUrl,
    environmentAccessProfile: version.environmentAccessProfile,
    profile: version.authentication.profile,
    issuer: version.authentication.issuer,
    resourceMetadataUrl: version.authentication.resourceMetadataUrl,
    clientId: version.authentication.clientIds[platform],
  });
  return same(pins(saved), pins(discovered));
}

export type KodeConnectDirectoryEntry = (typeof KodeConnectDirectory.Type)["environments"][number];

export type KodeConnectService = Effect.Success<ReturnType<typeof discoverKodeConnect>>;

/** The confirmed endpoint, not a directory label or a public descriptor alone, proves host identity. */
export const confirmKodeConnectTarget = Effect.fn("kodeConnectClient.confirmTarget")(function* (
  service: KodeConnectService,
  entry: KodeConnectDirectoryEntry,
) {
  const random = yield* SecureRandom.SecureRandom;
  const nonce = yield* random.uuidV4();
  const request = yield* HttpClientRequest.bodyJson(
    HttpClientRequest.post(entry.endpoint.httpBaseUrl + KODE_CONNECT_HOST_PATH + "/identity"),
    { bindingId: entry.bindingId, nonce },
  );
  const response = yield* directRequest(request, "host");
  if (response.status === 403 || response.status === 404)
    return yield* fail("host", "environment_access_denied");
  if (response.status === 409) return yield* fail("host", "identity_conflict");
  if (response.status !== 200) return yield* fail("host", "host_unreachable");
  const envelope = yield* decodeResponse(KodeConnectProofEnvelope, "host", response.json);
  const proof = yield* verifyKodeConnectProof(KodeConnectHostIdentityClaims, {
    identity: entry.hostIdentity,
    token: envelope.proof,
    typ: KODE_CONNECT_PROOF_TYPES.identity,
    issuer: kodeConnectHostAudience(entry.environmentId),
    audience: service.discovery.serviceId,
    ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
  }).pipe(
    Effect.mapError(
      (cause) => new KodeConnectClientError({ stage: "host", code: "identity_conflict", cause }),
    ),
  );
  if (
    proof.nonce !== nonce ||
    proof.environmentId !== entry.environmentId ||
    proof.bindingId !== entry.bindingId ||
    proof.hostKeyId !== entry.hostIdentity.keyId ||
    !same(proof.endpoint, entry.endpoint)
  )
    return yield* fail("host", "identity_conflict");
  const descriptor = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: entry.endpoint.httpBaseUrl,
    timeoutMs: 5000,
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
  if (descriptor.environmentId !== entry.environmentId)
    return yield* fail("host", "identity_conflict");
  return descriptor;
});

/** Single authenticated V1 control-plane session. */
export const makeKodeConnectClient = Effect.fn("kodeConnectClient.make")(function* (input: {
  readonly service: KodeConnectService;
  readonly accessToken: string;
  readonly key: DpopProofKey;
  readonly clientMetadata?: AuthClientPresentationMetadata;
}) {
  const { discovery, version } = input.service;
  const jkt = yield* thumbprint(input.key.publicJwk);
  const nonce = yield* Ref.make<string | undefined>(undefined);
  const request = Effect.fn("kodeConnectClient.api")(function* <A>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: Schema.ConstraintDecoder<A>,
    body?: unknown,
  ) {
    const url = version.apiBaseUrl + path;
    for (let attempt = 0; attempt < 2; attempt++) {
      const currentNonce = yield* Ref.get(nonce);
      const proof = yield* createProof({
        method,
        url,
        accessToken: input.accessToken,
        key: input.key,
        ...(currentNonce ? { nonce: currentNonce } : {}),
      });
      const base = HttpClientRequest.make(method)(url, {
        headers: { authorization: `DPoP ${input.accessToken}`, dpop: proof },
      });
      const req = body === undefined ? base : yield* HttpClientRequest.bodyJson(base, body);
      const response = yield* directRequest(req, "service", true);
      const nextNonce = response.headers["dpop-nonce"];
      if (nextNonce) yield* Ref.set(nonce, nextNonce);
      if (response.status === 200) return yield* decodeResponse(schema, "service", response.json);
      const isTransientStatus = response.status >= 500 || response.status === 429;
      const error = yield* decodeResponse(KodeConnectProblem, "service", response.json).pipe(
        Effect.mapError((cause) =>
          isTransientStatus
            ? new KodeConnectClientError({ stage: "service", code: "service_unavailable", cause })
            : cause,
        ),
      );
      if (response.status === 401 && error.code === "use_dpop_nonce" && nextNonce && attempt === 0)
        continue;
      return yield* fail("service", error.code);
    }
    return yield* fail("service", "invalid_dpop_proof");
  });

  const session = yield* request("GET", "/session", KodeConnectSession);
  if (
    session.serviceId !== discovery.serviceId ||
    session.issuer !== version.authentication.issuer ||
    session.clientKeyThumbprint !== jkt
  )
    return yield* fail("service", "identity_conflict");

  const list = Effect.fn("kodeConnectClient.list")(function* () {
    let page = yield* request("GET", "/environments", KodeConnectDirectory);
    const snapshotId = page.snapshotId;
    const environments = [...page.environments];
    for (let pages = 1; page.nextCursor !== null; pages++) {
      if (pages >= 100) return yield* fail("service", "snapshot_expired");
      page = yield* request(
        "GET",
        "/environments?cursor=" + encodeURIComponent(page.nextCursor),
        KodeConnectDirectory,
      );
      if (page.snapshotId !== snapshotId) return yield* fail("service", "snapshot_expired");
      environments.push(...page.environments);
    }
    return environments;
  });

  const status = (entry: KodeConnectDirectoryEntry) =>
    request(
      "GET",
      `/environments/${encodeURIComponent(entry.environmentId)}/status?bindingId=${encodeURIComponent(entry.bindingId)}`,
      KodeConnectStatus,
    ).pipe(
      Effect.filterOrFail(
        (result) =>
          result.environmentId === entry.environmentId &&
          result.bindingId === entry.bindingId &&
          same(result.endpoint, entry.endpoint) &&
          same(result.hostIdentity, entry.hostIdentity),
        () => fail("service", "identity_conflict"),
      ),
    );

  const grant = Effect.fn("kodeConnectClient.grant")(function* (entry: KodeConnectDirectoryEntry) {
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const requestNonce = yield* random.uuidV4();
    const result = yield* request(
      "POST",
      `/environments/${encodeURIComponent(entry.environmentId)}/connect`,
      KodeConnectGrant,
      { bindingId: entry.bindingId, nonce: requestNonce },
    );
    const proof = yield* verifyKodeConnectProof(KodeConnectHostReceipt, {
      identity: entry.hostIdentity,
      token: result.hostProof,
      typ: KODE_CONNECT_PROOF_TYPES.receipt,
      issuer: kodeConnectHostAudience(entry.environmentId),
      audience: discovery.serviceId,
      ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new KodeConnectClientError({ stage: "service", code: "identity_conflict", cause }),
      ),
    );
    const { hostProof: _proof, ...mintGrant } = result;
    const time = yield* Clock.currentTimeMillis;
    const grantDeadline = DateTime.makeUnsafe(result.grantNotAfter).epochMilliseconds;
    const bootstrapDeadline = DateTime.makeUnsafe(result.expiresAt).epochMilliseconds;
    if (
      proof.operation !== "mint" ||
      proof.nonce !== requestNonce ||
      proof.clientKeyThumbprint !== jkt ||
      proof.binding.serviceId !== session.serviceId ||
      proof.binding.owner.issuer !== session.issuer ||
      proof.binding.owner.subject !== session.subject ||
      proof.binding.bindingId !== entry.bindingId ||
      proof.binding.environmentId !== entry.environmentId ||
      !same(proof.binding.endpoint, entry.endpoint) ||
      !same(proof.binding.hostIdentity, entry.hostIdentity) ||
      !same(proof.binding.serviceIdentity, discovery.signingIdentity) ||
      result.environmentId !== entry.environmentId ||
      result.bindingId !== entry.bindingId ||
      result.hostKeyId !== entry.hostIdentity.keyId ||
      !same(result.endpoint, entry.endpoint) ||
      !Object.entries(mintGrant).every(([field, value]) =>
        same(value, proof[field as keyof typeof proof]),
      ) ||
      bootstrapDeadline <= time ||
      bootstrapDeadline > grantDeadline ||
      grantDeadline > (proof.iat + 3600) * 1000
    ) {
      return yield* fail("service", "identity_conflict");
    }

    const confirmTarget = Effect.fn("kodeConnectClient.confirmTarget")(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (grantDeadline <= now) return yield* fail("host", "environment_access_denied");
      const descriptor = yield* confirmKodeConnectTarget(input.service, entry);
      const compatibility = orchestrationProtocolCompatibilityError(descriptor);
      if (compatibility) return yield* compatibility;
      return descriptor;
    });

    const exchange = Effect.fn("kodeConnectClient.exchange")(function* () {
      if (bootstrapDeadline <= (yield* Clock.currentTimeMillis))
        return yield* fail("host", "environment_access_denied");
      const descriptor = yield* confirmTarget();
      const dpopProof = yield* createProof({
        method: "POST",
        url: entry.endpoint.httpBaseUrl + "/oauth/token",
        key: input.key,
      });
      const token = yield* exchangeRemoteDpopAccessToken({
        httpBaseUrl: entry.endpoint.httpBaseUrl,
        credential: result.credential,
        dpopProof,
        timeoutMs: 5000,
        clientMetadata: input.clientMetadata ?? { deviceType: "desktop" },
      }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
      if (
        token.token_type !== "DPoP" ||
        token.expires_in <= 0 ||
        (yield* Clock.currentTimeMillis) + token.expires_in * 1000 > grantDeadline + 1000
      ) {
        return yield* fail("host", "invalid_response");
      }
      return { token, descriptor };
    });
    const socketUrl = Effect.fn("kodeConnectClient.socketUrl")(function* (accessToken: string) {
      yield* confirmTarget();
      return appendOrchestrationProtocol(
        yield* resolveRemoteDpopWebSocketConnectionUrl({
          ...entry.endpoint,
          accessToken,
          timeoutMs: 5000,
          includeClientOwner: false,
          clientMetadata: input.clientMetadata ?? { deviceType: "desktop" },
          createProof: (params) =>
            createProof({ ...params, key: input.key }).pipe(
              Effect.provideService(SecureRandom.SecureRandom, random),
              Effect.provideService(Digest.Digest, digest),
            ),
        }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })),
      );
    });
    return {
      result,
      exchange,
      socketUrl,
      transport: proof.binding.hostTunnelUrl === undefined ? "direct" : "relay",
    } as const;
  });

  const ownsBinding = (binding: KodeConnectBinding) =>
    binding.serviceId === session.serviceId &&
    binding.owner.issuer === session.issuer &&
    binding.owner.subject === session.subject &&
    same(binding.serviceIdentity, discovery.signingIdentity);

  const challengeLink = Effect.fn("kodeConnectClient.challengeLink")(function* (
    registration: Omit<KodeConnectHostRegistration, "endpoint"> & {
      readonly endpoint?: KodeConnectHostRegistration["endpoint"];
    },
  ) {
    if (registration.endpoint === undefined && version.hostTunnelUrl === undefined)
      return yield* fail("service", "unsupported_profile");
    const transactionId = yield* (yield* SecureRandom.SecureRandom).uuidV4();
    const challenge = yield* request("POST", "/host-link-challenges", KodeConnectLinkChallenge, {
      environmentId: registration.environmentId,
      label: registration.label,
      hostIdentity: registration.hostIdentity,
      ...(registration.endpoint ? { endpoint: registration.endpoint } : {}),
      transactionId,
    });
    const claims = yield* verifyKodeConnectProof(KodeConnectLinkChallengeClaims, {
      identity: discovery.signingIdentity,
      token: challenge.challenge,
      typ: KODE_CONNECT_PROOF_TYPES.challenge,
      issuer: discovery.serviceId,
      audience: kodeConnectHostAudience(registration.environmentId),
      ttlSeconds: KODE_CONNECT_LINK_TTL_SECONDS,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new KodeConnectClientError({ stage: "service", code: "identity_conflict", cause }),
      ),
    );
    const tunnelValid =
      challenge.binding.hostTunnelUrl === undefined
        ? registration.endpoint !== undefined
        : version.hostTunnelUrl !== undefined &&
          challenge.binding.hostTunnelUrl === version.hostTunnelUrl &&
          new URL(challenge.binding.endpoint.httpBaseUrl).origin === discovery.serviceId;
    if (
      !ownsBinding(challenge.binding) ||
      !same(challenge.binding, claims.binding) ||
      challenge.transactionId !== transactionId ||
      claims.transactionId !== transactionId ||
      !tunnelValid ||
      !kodeConnectHostTunnelCaMatches(challenge, claims) ||
      challenge.binding.environmentId !== registration.environmentId ||
      challenge.binding.label !== registration.label ||
      !same(challenge.binding.hostIdentity, registration.hostIdentity) ||
      (registration.endpoint !== undefined &&
        !same(challenge.binding.endpoint, registration.endpoint))
    )
      return yield* fail("service", "identity_conflict");
    return challenge;
  });

  const completeLink = Effect.fn("kodeConnectClient.completeLink")(function* (
    challenge: typeof KodeConnectLinkChallenge.Type,
    proof: typeof KodeConnectProofEnvelope.Type,
  ) {
    if (!ownsBinding(challenge.binding)) return yield* fail("service", "identity_conflict");
    const claims = yield* verifyKodeConnectProof(KodeConnectLinkChallengeClaims, {
      identity: discovery.signingIdentity,
      token: challenge.challenge,
      typ: KODE_CONNECT_PROOF_TYPES.challenge,
      issuer: discovery.serviceId,
      audience: kodeConnectHostAudience(challenge.binding.environmentId),
      ttlSeconds: KODE_CONNECT_LINK_TTL_SECONDS,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new KodeConnectClientError({ stage: "service", code: "identity_conflict", cause }),
      ),
    );
    const host = yield* verifyKodeConnectProof(KodeConnectHostLinkClaims, {
      identity: challenge.binding.hostIdentity,
      token: proof.proof,
      typ: KODE_CONNECT_PROOF_TYPES.link,
      issuer: kodeConnectHostAudience(challenge.binding.environmentId),
      audience: discovery.serviceId,
      ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
    }).pipe(
      Effect.mapError(
        (cause) => new KodeConnectClientError({ stage: "host", code: "identity_conflict", cause }),
      ),
    );
    if (
      !same(host.binding, challenge.binding) ||
      !same(claims.binding, challenge.binding) ||
      host.challengeId !== claims.jti ||
      challenge.transactionId !== claims.transactionId
    )
      return yield* fail("host", "identity_conflict");
    const result = yield* request("POST", "/host-links", KodeConnectLinkState, {
      bindingId: challenge.binding.bindingId,
      proof: proof.proof,
    });
    if (result.state !== "active" || !same(result.binding, challenge.binding))
      return yield* fail("service", "identity_conflict");
    return result;
  });

  const unlinkHost = Effect.fn("kodeConnectClient.unlinkHost")(function* (
    binding: KodeConnectBinding,
  ) {
    if (!ownsBinding(binding)) return yield* fail("service", "identity_conflict");
    const result = yield* request(
      "DELETE",
      "/host-links/" + encodeURIComponent(binding.bindingId),
      KodeConnectLinkState,
    );
    if (result.state !== "revoked" || !same(result.binding, binding))
      return yield* fail("service", "identity_conflict");
    return result;
  });

  const issueTunnelCa = Effect.fn("kodeConnectClient.issueTunnelCa")(function* (
    binding: KodeConnectBinding,
  ) {
    if (!ownsBinding(binding)) return yield* fail("service", "identity_conflict");
    if (binding.hostTunnelUrl === undefined) return yield* fail("service", "invalid_request");
    const result = yield* request(
      "POST",
      "/host-links/" + encodeURIComponent(binding.bindingId) + "/tunnel-ca",
      KodeConnectTunnelCaUpdate,
    );
    const claims = yield* verifyKodeConnectProof(KodeConnectHostCommand, {
      identity: discovery.signingIdentity,
      token: result.proof,
      typ: KODE_CONNECT_PROOF_TYPES.command,
      issuer: discovery.serviceId,
      audience: kodeConnectHostAudience(binding.environmentId),
      ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new KodeConnectClientError({ stage: "service", code: "identity_conflict", cause }),
      ),
    );
    if (claims.operation !== "update-tunnel-ca" || !same(claims.binding, binding)) {
      return yield* fail("service", "identity_conflict");
    }
    const digest = yield* Digest.Digest;
    const hostTunnelCaSha256 = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(claims.hostTunnelCaPem)),
    );
    if (result.hostTunnelCaSha256 !== hostTunnelCaSha256 || result.caVersion !== claims.caVersion) {
      return yield* fail("service", "invalid_response");
    }
    return result;
  });

  return {
    session,
    list,
    status,
    grant,
    challengeLink,
    completeLink,
    unlinkHost,
    issueTunnelCa,
    ownsBinding,
  };
});
