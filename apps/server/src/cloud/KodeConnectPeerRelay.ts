// oxlint-disable effecttsgo/node-builtin-import -- Kode Connect peer relay builds tunnel trust bundles with Node X.509 parsing.
import * as NodeCrypto from "node:crypto";
import * as NodeTls from "node:tls";
import type * as Undici from "undici";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KODE_CONNECT_PROOF_TYPES,
  KodeConnectHostIdentityClaims,
  KodeConnectHostPeerClaims,
  KodeConnectPeerRelayTarget,
  KodeConnectProofEnvelope,
  kodeConnectHostAudience,
} from "@t3tools/contracts/kode-connect";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import {
  kodeConnectSigningIdentity,
  verifyKodeConnectProof,
} from "@t3tools/shared/kodeConnectProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Url from "effect/http/Url";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { loadUndici } from "../outboundHttp.ts";
import { EnvironmentSigningKey } from "./environmentKeys.ts";
import { readKodeConnectBindings } from "./kodeConnectBindingState.ts";

export const KODE_CONNECT_PEER_ORIGIN = "https://kode-connect-peer.invalid";

const PEER_ROUTE_SECRET_PREFIX = "kode-connect-peer-route-";
const PEER_PROOF_HEADER = "x-kode-connect-peer-proof";
const RELAY_TIMEOUT = Duration.seconds(10);
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu;

const sha256Hex = (value: string) =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const tunnelCaCertificates = (hostTunnelCaPem: string) => {
  const certificates = [...hostTunnelCaPem.matchAll(CERTIFICATE_BLOCK)].map(([block]) =>
    new NodeCrypto.X509Certificate(block).toString(),
  );
  const tls = NodeTls as typeof NodeTls & {
    readonly getCACertificates?: (type: "default" | "extra") => ReadonlyArray<string>;
  };
  const base =
    typeof tls.getCACertificates === "function"
      ? [...tls.getCACertificates("default"), ...tls.getCACertificates("extra")]
      : [...NodeTls.rootCertificates];
  return [...new Set([...base, ...certificates])];
};

export const KodeConnectPeerRoute = Schema.Struct({
  serviceId: Schema.String,
  targetHostKeyId: Schema.String,
  targetHostPublicKey: Schema.String,
});
export type KodeConnectPeerRoute = typeof KodeConnectPeerRoute.Type;

const RouteJson = Schema.fromJsonString(KodeConnectPeerRoute);
const decodeRoute = Schema.decodeUnknownEffect(RouteJson);
const encodeRoute = Schema.encodeEffect(RouteJson);
const decodeTarget = Schema.decodeUnknownEffect(KodeConnectPeerRelayTarget);
const decodeProofEnvelope = Schema.decodeUnknownEffect(KodeConnectProofEnvelope);

const routeSecretName = (secretName: string) => `${PEER_ROUTE_SECRET_PREFIX}${secretName}`;

export interface ResolvedKodeConnectPeerRelay {
  readonly url: string;
  readonly httpClient: HttpClient.HttpClient;
  readonly route: KodeConnectPeerRoute;
}

export class KodeConnectPeerRelay extends Context.Service<
  KodeConnectPeerRelay,
  {
    readonly readRoute: (secretName: string) => Effect.Effect<Option.Option<KodeConnectPeerRoute>>;
    readonly writeRoute: (
      secretName: string,
      route: KodeConnectPeerRoute,
    ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
    readonly removeRoute: (secretName: string) => Effect.Effect<void>;
    readonly resolve: (
      targetEnvironmentId: EnvironmentId,
      expectedRoute?: KodeConnectPeerRoute,
    ) => Effect.Effect<ResolvedKodeConnectPeerRelay, PeerLinkError>;
  }
>()("t3/cloud/KodeConnectPeerRelay") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const signingKey = yield* EnvironmentSigningKey;
  const signature = yield* Signature.Signature;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const httpClient = yield* HttpClient.HttpClient;

  const caTransports = new Map<
    string,
    { readonly agent: Undici.Agent; readonly fetch: typeof globalThis.fetch }
  >();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const transport of caTransports.values()) {
        void transport.agent.destroy().catch(() => undefined);
      }
      caTransports.clear();
    }),
  );

  const manualRedirect = HttpClient.transform(httpClient, (effect) =>
    Effect.provideService(effect, FetchHttpClient.RequestInit, { redirect: "manual" }),
  );

  const transportFor = Effect.fn("KodeConnectPeerRelay.transport")(function* (
    hostTunnelCaPem: string | undefined,
  ) {
    if (hostTunnelCaPem === undefined) return manualRedirect;
    const caFetch = yield* Effect.try({
      try: () => {
        const cacheKey = sha256Hex(hostTunnelCaPem);
        const cached = caTransports.get(cacheKey);
        if (cached !== undefined) return cached.fetch;
        const undici = loadUndici();
        const connector = undici.buildConnector({
          allowH2: false,
          ca: tunnelCaCertificates(hostTunnelCaPem),
        });
        const agent = new undici.Agent({ allowH2: false, connect: connector });
        const fetch = ((
          input: Parameters<typeof globalThis.fetch>[0],
          init?: Parameters<typeof globalThis.fetch>[1],
        ) =>
          undici.fetch(
            input as Undici.RequestInfo,
            {
              ...init,
              dispatcher: agent,
            } as Undici.RequestInit,
          )) as typeof globalThis.fetch;
        caTransports.set(cacheKey, { agent, fetch });
        return fetch;
      },
      catch: (cause) =>
        new PeerLinkError({
          reason: "unreachable",
          message: "This environment's Kode Connect tunnel CA could not be used.",
          cause,
        }),
    });
    return HttpClient.transform(manualRedirect, (effect) =>
      Effect.provideService(effect, FetchHttpClient.Fetch, caFetch),
    );
  });

  const readRoute: KodeConnectPeerRelay["Service"]["readRoute"] = Effect.fn(
    "KodeConnectPeerRelay.readRoute",
  )(function* (secretName) {
    const name = routeSecretName(secretName);
    const stored = yield* secrets.get(name).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read Kode Connect peer route metadata", {
          secretName: name,
          cause,
        }).pipe(Effect.as(Option.none<Uint8Array>())),
      ),
    );
    if (Option.isNone(stored)) return Option.none<KodeConnectPeerRoute>();
    const decoded = yield* decodeRoute(new TextDecoder().decode(stored.value)).pipe(Effect.option);
    if (Option.isNone(decoded)) {
      yield* Effect.logWarning("Could not decode Kode Connect peer route metadata", {
        secretName: name,
      });
      return Option.none<KodeConnectPeerRoute>();
    }
    return Option.some(decoded.value);
  });

  const writeRoute: KodeConnectPeerRelay["Service"]["writeRoute"] = Effect.fn(
    "KodeConnectPeerRelay.writeRoute",
  )(function* (secretName, route) {
    const name = routeSecretName(secretName);
    const json = yield* encodeRoute(route).pipe(
      Effect.mapError(
        (cause) => new ServerSecretStore.SecretStoreEncodeError({ resource: name, cause }),
      ),
    );
    yield* secrets.set(name, new TextEncoder().encode(json));
  });

  const removeRoute: KodeConnectPeerRelay["Service"]["removeRoute"] = (secretName) => {
    const name = routeSecretName(secretName);
    return secrets.remove(name).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove Kode Connect peer route metadata", {
          secretName: name,
          cause,
        }),
      ),
    );
  };

  const resolve: KodeConnectPeerRelay["Service"]["resolve"] = Effect.fn(
    "KodeConnectPeerRelay.resolve",
  )(function* (targetEnvironmentId, expectedRoute) {
    const bindings = yield* readKodeConnectBindings(secrets).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read Kode Connect bindings for peer relay", { cause }).pipe(
          Effect.andThen(
            Effect.fail(
              new PeerLinkError({
                reason: "storage",
                message:
                  "Kode Connect bindings could not be read here. The server log has details.",
                cause,
              }),
            ),
          ),
        ),
      ),
    );
    const active = bindings.findLast((record) => record.state === "active");
    if (active === undefined) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: "This environment is not actively bound to Kode Connect.",
      });
    }
    if (expectedRoute !== undefined && active.binding.serviceId !== expectedRoute.serviceId) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message:
          "This environment is no longer bound to the Kode Connect service this link was created on. Forget and link again.",
      });
    }
    const localEnvironmentId = yield* environment.getEnvironmentId;
    const hostAudience = kodeConnectHostAudience(localEnvironmentId);
    const hostIdentity = yield* kodeConnectSigningIdentity(signingKey.publicKey).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: "This environment's Kode Connect signing identity could not be read.",
            cause,
          }),
      ),
    );
    if (
      active.binding.environmentId !== localEnvironmentId ||
      active.binding.hostIdentity.keyId !== hostIdentity.keyId
    ) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message:
          "This environment's Kode Connect binding does not match its current host identity. Forget and link again.",
      });
    }
    const transport = yield* transportFor(active.hostTunnelCaPem);

    const signPeerProof = Effect.fn("KodeConnectPeerRelay.signPeerProof")(function* (input: {
      readonly method: KodeConnectHostPeerClaims["method"];
      readonly path: string;
    }) {
      const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      return yield* signingKey
        .sign({
          typ: KODE_CONNECT_PROOF_TYPES.peer,
          payload: {
            iss: hostAudience,
            aud: active.binding.serviceId,
            jti: yield* random.uuidV4(),
            iat: now,
            exp: now + KODE_CONNECT_PROOF_TTL_SECONDS,
            sourceBindingId: active.binding.bindingId,
            sourceEnvironmentId: localEnvironmentId,
            sourceHostKeyId: hostIdentity.keyId,
            targetEnvironmentId,
            method: input.method,
            path: input.path,
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new PeerLinkError({
                reason: "unreachable",
                message: "This environment could not sign its Kode Connect peer proof.",
                cause,
              }),
          ),
        );
    });

    const targetsPath = `/v1/peer-relay-targets/${encodeURIComponent(targetEnvironmentId)}`;
    const targetRequest = HttpClientRequest.get(`${active.binding.serviceId}${targetsPath}`).pipe(
      HttpClientRequest.setHeader(
        PEER_PROOF_HEADER,
        yield* signPeerProof({ method: "GET", path: "/v1/peer-relay-targets" }),
      ),
    );
    const targetResponse = yield* transport.execute(targetRequest).pipe(
      Effect.timeout(RELAY_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: "Kode Connect did not answer the peer relay target lookup.",
            cause,
          }),
      ),
    );
    if (targetResponse.status === 404) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: "The target environment is not available on your Kode Connect account.",
      });
    }
    if (targetResponse.status === 401 || targetResponse.status === 403) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message:
          "Kode Connect refused this environment's peer relay request. Manage Kode Connect and try again.",
      });
    }
    if (targetResponse.status === 503) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: "Kode Connect is temporarily unavailable.",
      });
    }
    if (targetResponse.status !== 200) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `Kode Connect answered the peer relay target lookup with HTTP ${targetResponse.status}.`,
      });
    }
    const target = yield* targetResponse.json.pipe(
      Effect.timeout(RELAY_TIMEOUT),
      Effect.flatMap(decodeTarget),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message:
              "Kode Connect answered the peer relay target lookup in a shape this version cannot read.",
            cause,
          }),
      ),
    );
    if (!target.online) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `${target.label} is offline on Kode Connect.`,
      });
    }
    if (target.environmentId !== targetEnvironmentId) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: "Kode Connect answered the peer relay target lookup for a different environment.",
      });
    }
    const targetIdentity = yield* kodeConnectSigningIdentity(target.hostIdentity.publicKey).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: "The target environment's Kode Connect host identity could not be read.",
            cause,
          }),
      ),
    );
    if (targetIdentity.keyId !== target.hostIdentity.keyId) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message:
          "The target environment's Kode Connect host identity does not match its registered key.",
      });
    }
    if (
      expectedRoute !== undefined &&
      (target.hostIdentity.keyId !== expectedRoute.targetHostKeyId ||
        target.hostIdentity.publicKey !== expectedRoute.targetHostPublicKey)
    ) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message:
          "The environment answering on Kode Connect has a different host key than the one this link was paired with.",
      });
    }

    const nonce = yield* random.uuidV4();
    const identityPath = "/api/kode-connect/v1/identity";
    const identityRequest = HttpClientRequest.bodyJsonUnsafe(
      HttpClientRequest.post(
        `${active.binding.serviceId}/v1/peer-relay/${encodeURIComponent(targetEnvironmentId)}${identityPath}`,
      ).pipe(
        HttpClientRequest.setHeader(
          PEER_PROOF_HEADER,
          yield* signPeerProof({ method: "POST", path: identityPath }),
        ),
      ),
      { bindingId: target.bindingId, nonce },
    );
    const identityResponse = yield* transport.execute(identityRequest).pipe(
      Effect.timeout(RELAY_TIMEOUT),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: `${target.label} did not answer the Kode Connect identity check.`,
            cause,
          }),
      ),
    );
    if (identityResponse.status === 503) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `${target.label} is unavailable through Kode Connect.`,
      });
    }
    if (identityResponse.status !== 200) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `${target.label} did not prove its identity through Kode Connect (HTTP ${identityResponse.status}).`,
      });
    }
    const envelope = yield* identityResponse.json.pipe(
      Effect.timeout(RELAY_TIMEOUT),
      Effect.flatMap(decodeProofEnvelope),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: `${target.label} answered the Kode Connect identity check in a shape this version cannot read.`,
            cause,
          }),
      ),
    );
    const claims = yield* verifyKodeConnectProof(KodeConnectHostIdentityClaims, {
      identity: target.hostIdentity,
      token: envelope.proof,
      typ: KODE_CONNECT_PROOF_TYPES.identity,
      issuer: kodeConnectHostAudience(targetEnvironmentId),
      audience: active.binding.serviceId,
      ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
    }).pipe(
      Effect.provideService(Signature.Signature, signature),
      Effect.provideService(Digest.Digest, digest),
      Effect.mapError(
        (cause) =>
          new PeerLinkError({
            reason: "unreachable",
            message: `${target.label} did not prove its Kode Connect host identity.`,
            cause,
          }),
      ),
    );
    if (
      claims.nonce !== nonce ||
      claims.environmentId !== targetEnvironmentId ||
      claims.bindingId !== target.bindingId ||
      claims.hostKeyId !== target.hostIdentity.keyId ||
      claims.endpoint.httpBaseUrl !== target.endpoint.httpBaseUrl
    ) {
      return yield* new PeerLinkError({
        reason: "unreachable",
        message: `${target.label} answered the Kode Connect identity check with claims that do not match this peer.`,
      });
    }

    const route: KodeConnectPeerRoute = {
      serviceId: active.binding.serviceId,
      targetHostKeyId: target.hostIdentity.keyId,
      targetHostPublicKey: target.hostIdentity.publicKey,
    };
    const relayPrefix = `${active.binding.serviceId}/v1/peer-relay/${encodeURIComponent(targetEnvironmentId)}`;
    const relayHttpClient = HttpClient.transform(transport, (effect, request) =>
      Effect.gen(function* () {
        const parsed = Url.make(
          request.url,
          request.urlParams,
          Option.getOrUndefined(request.hash),
        );
        if (Result.isFailure(parsed)) return yield* effect;
        const requestUrl = parsed.success;
        if (requestUrl.origin !== KODE_CONNECT_PEER_ORIGIN) return yield* effect;
        const method = request.method;
        if (method !== "GET" && method !== "POST" && method !== "DELETE") {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: `Kode Connect peer links do not support ${method} requests.`,
            }),
          });
        }
        const proof = yield* signPeerProof({ method, path: requestUrl.pathname }).pipe(
          Effect.mapError(
            (cause) =>
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description: "Could not sign the Kode Connect peer proof.",
                  cause,
                }),
              }),
          ),
        );
        const rewritten = new URL(`${relayPrefix}${requestUrl.pathname}${requestUrl.search}`);
        return yield* transport.execute(
          HttpClientRequest.setUrl(
            HttpClientRequest.setUrlParams(
              HttpClientRequest.setHeader(request, PEER_PROOF_HEADER, proof),
              [],
            ),
            rewritten,
          ),
        );
      }),
    );
    return {
      url: KODE_CONNECT_PEER_ORIGIN,
      httpClient: relayHttpClient,
      route,
    };
  });

  return KodeConnectPeerRelay.of({ readRoute, writeRoute, removeRoute, resolve });
});

export const layer = Layer.effect(KodeConnectPeerRelay, make);
