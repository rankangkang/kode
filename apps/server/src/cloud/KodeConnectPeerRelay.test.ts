import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  KODE_CONNECT_PROOF_TTL_SECONDS,
  KODE_CONNECT_PROOF_TYPES,
  KodeConnectHostPeerClaims,
  KodeConnectRequest,
  kodeConnectHostAudience,
  type KodeConnectBinding,
  type KodeConnectEndpoint,
  type KodeConnectSigningIdentity,
} from "@t3tools/contracts/kode-connect";
import {
  kodeConnectSigningIdentity,
  verifyKodeConnectProof,
} from "@t3tools/shared/kodeConnectProof";
import { signRelayJwt } from "@t3tools/shared/relayJwt";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Jwk from "effect/jose/Jwk";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ReversePeerRegistry from "../peer/ReversePeerRegistry.ts";
import { descriptorOf, servePeer } from "../peer/PeerLinks.testkit.ts";
import * as EnvironmentKeys from "./environmentKeys.ts";
import * as KodeConnectPeerRelay from "./KodeConnectPeerRelay.ts";
import { writeKodeConnectBindings } from "./kodeConnectBindingState.ts";

const SERVICE_ID = "https://connect.example.test";
const PEER_PROOF_HEADER = "x-kode-connect-peer-proof";

const decodeDescriptor = Schema.decodeUnknownEffect(ExecutionEnvironmentDescriptor);
const decodeConnectRequestJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(KodeConnectRequest),
);

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");

const makeHostSigner = Effect.gen(function* () {
  const signature = yield* Signature.Signature;
  const digest = yield* Digest.Digest;
  const pair = yield* Jwk.generateKeyPair({ algorithm: "EdDSA" });
  const publicKey = yield* Jwk.importPublic(pair.publicKey, "EdDSA").pipe(
    Effect.flatMap((key) => Jwk.exportSpki(key, { format: "pem" })),
  );
  const privateKey = yield* Jwk.importPrivate(pair.privateKey, "EdDSA").pipe(
    Effect.flatMap((key) => Jwk.exportPkcs8(key, { format: "pem" })),
  );
  const identity = yield* kodeConnectSigningIdentity(publicKey).pipe(
    Effect.provideService(Digest.Digest, digest),
  );
  const sign = (typ: string, payload: Readonly<Record<string, unknown>>) =>
    signRelayJwt({ privateKey: Redacted.value(privateKey), typ, payload }).pipe(
      Effect.provideService(Signature.Signature, signature),
    );
  return { identity, sign };
});

type HostSigner = Effect.Success<typeof makeHostSigner>;
type IdentityMode = "valid" | "invalid-signature" | "mismatched-claims";

interface MockTarget {
  readonly environmentId: EnvironmentId;
  readonly bindingId: string;
  readonly label: string;
  readonly hostIdentity: KodeConnectSigningIdentity;
  readonly endpoint: KodeConnectEndpoint;
  online: boolean;
  readonly localUrl?: string;
}

interface RelayRecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly claims: KodeConnectHostPeerClaims;
  readonly body: string;
}

interface ConnectRelayState {
  readonly serviceId: string;
  sourceEnvironmentId: EnvironmentId | undefined;
  sourceBindingId: string | undefined;
  sourceIdentity: KodeConnectSigningIdentity | undefined;
  target: MockTarget | undefined;
  targetSigner: HostSigner | undefined;
  wrongTargetSigner: HostSigner | undefined;
  targetStatus: number | undefined;
  identityMode: IdentityMode;
  relayedHandler:
    | ((input: {
        readonly request: HttpClientRequest.HttpClientRequest;
        readonly innerPath: string;
        readonly search: string;
      }) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>)
    | undefined;
  readonly requests: Array<RelayRecordedRequest>;
}

const makeConnectRelayState = (serviceId = SERVICE_ID): ConnectRelayState => ({
  serviceId,
  sourceEnvironmentId: undefined,
  sourceBindingId: undefined,
  sourceIdentity: undefined,
  target: undefined,
  targetSigner: undefined,
  wrongTargetSigner: undefined,
  targetStatus: undefined,
  identityMode: "valid",
  relayedHandler: undefined,
  requests: [],
});

const respond = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    Response.json(body, { status, headers: { "cache-control": "no-store" } }),
  );

const forwardFetch = (
  fetch: typeof globalThis.fetch,
  request: HttpClientRequest.HttpClientRequest,
  destination: URL,
  signal: AbortSignal,
) =>
  Effect.gen(function* () {
    if (request.body._tag !== "Empty" && request.body._tag !== "Uint8Array") {
      return yield* new HttpClientError.HttpClientError({
        reason: new HttpClientError.EncodeError({
          request,
          description: "The test relay forwards only byte bodies.",
        }),
      });
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (key === "host" || key === "connection" || key === "content-length") continue;
      headers[key] = value;
    }
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(destination, {
          method: request.method,
          headers,
          ...(request.body._tag === "Uint8Array" ? { body: request.body.body } : {}),
          redirect: "manual",
          signal,
        }),
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    });
    return HttpClientResponse.fromWeb(request, response);
  });

const handleConnectRelay = Effect.fn("test.handleConnectRelay")(function* (
  state: ConnectRelayState,
  request: HttpClientRequest.HttpClientRequest,
  url: URL,
  signal: AbortSignal,
) {
  const signature = yield* Signature.Signature;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const fetchRef = yield* FetchHttpClient.Fetch;
  const sourceIdentity = state.sourceIdentity;
  const sourceEnvironmentId = state.sourceEnvironmentId;
  const proofHeader = request.headers[PEER_PROOF_HEADER];
  if (
    typeof proofHeader !== "string" ||
    sourceIdentity === undefined ||
    sourceEnvironmentId === undefined
  ) {
    return respond(request, 401, { code: "invalid_token" });
  }
  const verified = yield* verifyKodeConnectProof(KodeConnectHostPeerClaims, {
    identity: sourceIdentity,
    token: proofHeader,
    typ: KODE_CONNECT_PROOF_TYPES.peer,
    issuer: kodeConnectHostAudience(sourceEnvironmentId),
    audience: state.serviceId,
    ttlSeconds: KODE_CONNECT_PROOF_TTL_SECONDS,
  }).pipe(
    Effect.provideService(Signature.Signature, signature),
    Effect.provideService(Digest.Digest, digest),
    Effect.option,
  );
  if (Option.isNone(verified)) return respond(request, 401, { code: "invalid_token" });
  const claims = verified.value;
  if (
    claims.sourceBindingId !== state.sourceBindingId ||
    claims.sourceEnvironmentId !== sourceEnvironmentId ||
    claims.sourceHostKeyId !== sourceIdentity.keyId
  ) {
    return respond(request, 401, { code: "invalid_token" });
  }
  const target = state.target;
  if (target === undefined) return respond(request, 404, { code: "not_found" });
  const body =
    request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
  const record: RelayRecordedRequest = { method: request.method, url: url.href, claims, body };
  const targetsPath = `/v1/peer-relay-targets/${encodeURIComponent(target.environmentId)}`;
  if (request.method === "GET" && url.pathname === targetsPath) {
    if (claims.method !== "GET" || claims.path !== "/v1/peer-relay-targets") {
      return respond(request, 401, { code: "invalid_token" });
    }
    state.requests.push(record);
    if (state.targetStatus !== undefined) {
      return respond(request, state.targetStatus, { code: "test" });
    }
    return respond(request, 200, {
      environmentId: target.environmentId,
      bindingId: target.bindingId,
      label: target.label,
      hostIdentity: target.hostIdentity,
      endpoint: target.endpoint,
      online: target.online,
    });
  }
  const relayPrefix = `/v1/peer-relay/${encodeURIComponent(target.environmentId)}`;
  if (!url.pathname.startsWith(`${relayPrefix}/`)) {
    return respond(request, 404, { code: "not_found" });
  }
  const innerPath = url.pathname.slice(relayPrefix.length);
  if (
    claims.method !== request.method ||
    claims.path !== innerPath ||
    claims.targetEnvironmentId !== target.environmentId
  ) {
    return respond(request, 401, { code: "invalid_token" });
  }
  state.requests.push(record);
  if (request.method === "POST" && innerPath === "/api/kode-connect/v1/identity") {
    const decoded = decodeConnectRequestJson(body);
    if (Option.isNone(decoded)) return respond(request, 400, { code: "invalid_request" });
    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const identityClaims = {
      iss: kodeConnectHostAudience(target.environmentId),
      aud: state.serviceId,
      jti: yield* random.uuidV4(),
      iat: now,
      exp: now + KODE_CONNECT_PROOF_TTL_SECONDS,
      environmentId: target.environmentId,
      bindingId: decoded.value.bindingId,
      hostKeyId: target.hostIdentity.keyId,
      endpoint: target.endpoint,
      nonce: state.identityMode === "mismatched-claims" ? "wrong-nonce" : decoded.value.nonce,
    };
    const signer =
      state.identityMode === "invalid-signature" ? state.wrongTargetSigner : state.targetSigner;
    if (signer === undefined) return respond(request, 503, { code: "service_unavailable" });
    const proof = yield* signer.sign(KODE_CONNECT_PROOF_TYPES.identity, identityClaims).pipe(
      Effect.mapError(
        (cause) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause }),
          }),
      ),
    );
    return respond(request, 200, { proof });
  }
  if (state.relayedHandler !== undefined) {
    return yield* state.relayedHandler({ request, innerPath, search: url.search });
  }
  if (target.localUrl === undefined) return respond(request, 502, { code: "host_unreachable" });
  return yield* forwardFetch(
    fetchRef,
    request,
    new URL(`${innerPath}${url.search}`, target.localUrl),
    signal,
  );
});

const makeConnectRouterClient = (input: {
  readonly state: ConnectRelayState;
  readonly rewrites?: ReadonlyArray<{
    readonly origin: string;
    readonly targetOrigin: string;
  }>;
}) =>
  Effect.gen(function* () {
    const signature = yield* Signature.Signature;
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const fetchRef = yield* FetchHttpClient.Fetch;
    return HttpClient.make((request, url, signal) => {
      if (url.origin === input.state.serviceId) {
        return handleConnectRelay(input.state, request, url, signal).pipe(
          Effect.provideService(Signature.Signature, signature),
          Effect.provideService(Digest.Digest, digest),
          Effect.provideService(SecureRandom.SecureRandom, random),
        );
      }
      const rewrite = input.rewrites?.find((candidate) => candidate.origin === url.origin);
      if (rewrite !== undefined) {
        return forwardFetch(
          fetchRef,
          request,
          new URL(`${url.pathname}${url.search}`, rewrite.targetOrigin),
          signal,
        );
      }
      return forwardFetch(fetchRef, request, url, signal);
    });
  });

const serviceIdentity: KodeConnectSigningIdentity = {
  keyId: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
  publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
};

const activeBinding = (
  environmentId: EnvironmentId,
  hostIdentity: KodeConnectSigningIdentity,
  bindingId: string,
  serviceId = SERVICE_ID,
): KodeConnectBinding => ({
  environmentId,
  label: "Laptop",
  hostIdentity,
  endpoint: {
    httpBaseUrl: `${serviceId}/e/${bindingId}`,
    wsBaseUrl: `${serviceId.replace(/^https:/, "wss:")}/e/${bindingId}`,
  },
  bindingId,
  serviceId,
  owner: { issuer: "https://auth.example.test", subject: "alice" },
  serviceIdentity,
});

const storeActiveBinding = Effect.fn("test.storeActiveBinding")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
  binding: KodeConnectBinding,
) {
  const challengeExpiresAt = Math.floor((yield* Clock.currentTimeMillis) / 1000) + 3600;
  yield* writeKodeConnectBindings(secrets, [
    {
      binding,
      state: "active",
      revocations: [],
      transactionId: "tx-peer-relay",
      challengeId: "challenge-peer-relay",
      challengeExpiresAt,
    },
  ]);
});

const layerRelay = (
  descriptor: ExecutionEnvironmentDescriptor,
  connectClient: HttpClient.HttpClient,
) =>
  KodeConnectPeerRelay.layer.pipe(
    Layer.provideMerge(EnvironmentKeys.layer),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, connectClient)),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(descriptor.environmentId),
        getDescriptor: Effect.succeed(descriptor),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-relay-test-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );

const layerLinking = (
  descriptor: ExecutionEnvironmentDescriptor,
  connectClient: HttpClient.HttpClient,
) =>
  PeerLinks.layer.pipe(
    Layer.provide(KodeConnectPeerRelay.layer.pipe(Layer.provideMerge(EnvironmentKeys.layer))),
    Layer.provideMerge(ReversePeerRegistry.layer),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, connectClient)),
    Layer.provide(Layer.succeed(PeerLinks.LoopbackHost, (host) => host === "localhost")),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(descriptor.environmentId),
        getDescriptor: Effect.succeed(descriptor),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-peer-relay-links-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );

const testLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.layer(testLayer)("KodeConnectPeerRelay", (it) => {
  it.effect(
    "resolves a target, verifies its identity proof, and forwards synthetic-origin streams",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const digest = yield* Digest.Digest;
          const state = makeConnectRelayState();
          const targetSigner = yield* makeHostSigner;
          const wrongSigner = yield* makeHostSigner;
          const connectClient = yield* makeConnectRouterClient({ state });
          const context = yield* Layer.build(layerRelay(laptop, connectClient));
          const relay = Context.get(context, KodeConnectPeerRelay.KodeConnectPeerRelay);
          const secrets = Context.get(context, ServerSecretStore.ServerSecretStore);
          const signingKey = Context.get(context, EnvironmentKeys.EnvironmentSigningKey);
          const sourceIdentity = yield* kodeConnectSigningIdentity(signingKey.publicKey).pipe(
            Effect.provideService(Digest.Digest, digest),
          );
          const target = {
            environmentId: box.environmentId,
            bindingId: "bnd_b",
            label: "Box",
            hostIdentity: targetSigner.identity,
            endpoint: {
              httpBaseUrl: `${SERVICE_ID}/e/bnd_b`,
              wsBaseUrl: `wss://connect.example.test/e/bnd_b`,
            },
            online: true,
          } satisfies MockTarget;
          state.sourceEnvironmentId = laptop.environmentId;
          state.sourceBindingId = "bnd_a";
          state.sourceIdentity = sourceIdentity;
          state.target = target;
          state.targetSigner = targetSigner;
          state.wrongTargetSigner = wrongSigner;
          yield* storeActiveBinding(
            secrets,
            activeBinding(laptop.environmentId, sourceIdentity, "bnd_a"),
          );

          let releaseSecond: (() => void) | undefined;
          const secondGate = new Promise<void>((resolve) => {
            releaseSecond = resolve;
          });
          state.relayedHandler = ({ request, innerPath, search }) => {
            if (innerPath === "/stream") {
              const stream = new ReadableStream<Uint8Array>({
                async start(controller) {
                  controller.enqueue(new TextEncoder().encode("first"));
                  await secondGate;
                  controller.enqueue(new TextEncoder().encode("second"));
                  controller.close();
                },
              });
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(stream, {
                    status: 200,
                    headers: { "content-type": "text/plain" },
                  }),
                ),
              );
            }
            if (innerPath === "/echo") {
              return Effect.succeed(
                respond(request, 200, {
                  method: request.method,
                  path: innerPath,
                  search,
                  body:
                    request.body._tag === "Uint8Array"
                      ? new TextDecoder().decode(request.body.body)
                      : "",
                }),
              );
            }
            return Effect.succeed(respond(request, 404, { code: "not_found" }));
          };

          const resolved = yield* relay.resolve(box.environmentId);
          expect(resolved).toMatchObject({
            url: KodeConnectPeerRelay.KODE_CONNECT_PEER_ORIGIN,
            route: {
              serviceId: SERVICE_ID,
              targetHostKeyId: targetSigner.identity.keyId,
              targetHostPublicKey: targetSigner.identity.publicKey,
            },
          });

          const response = yield* resolved.httpClient.execute(
            HttpClientRequest.get(`${resolved.url}/stream?x=1`),
          );
          expect(response.status).toBe(200);
          const chunks = yield* Queue.unbounded<Uint8Array>();
          const streamFiber = yield* response.stream.pipe(
            Stream.runForEach((chunk) => Queue.offer(chunks, chunk)),
            Effect.orDie,
            Effect.forkScoped,
          );
          const first = yield* Queue.take(chunks).pipe(Effect.timeout(Duration.seconds(2)));
          expect(new TextDecoder().decode(first)).toBe("first");
          releaseSecond?.();
          const second = yield* Queue.take(chunks).pipe(Effect.timeout(Duration.seconds(2)));
          expect(new TextDecoder().decode(second)).toBe("second");
          yield* Fiber.join(streamFiber);

          const echoed = yield* resolved.httpClient.execute(
            HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(`${resolved.url}/echo`), {
              hello: "world",
            }),
          );
          expect(echoed.status).toBe(200);
          const echoedBody = yield* echoed.json;
          expect(echoedBody).toMatchObject({
            method: "POST",
            path: "/echo",
            search: "",
            body: JSON.stringify({ hello: "world" }),
          });

          const [lookup, identity, streamed, echo] = state.requests;
          expect(lookup?.method).toBe("GET");
          expect(lookup?.url).toBe(
            `${SERVICE_ID}/v1/peer-relay-targets/${encodeURIComponent(box.environmentId)}`,
          );
          expect(lookup?.claims).toMatchObject({
            iss: kodeConnectHostAudience(laptop.environmentId),
            aud: SERVICE_ID,
            sourceBindingId: "bnd_a",
            sourceEnvironmentId: laptop.environmentId,
            sourceHostKeyId: sourceIdentity.keyId,
            targetEnvironmentId: box.environmentId,
            method: "GET",
            path: "/v1/peer-relay-targets",
          });
          expect(identity?.method).toBe("POST");
          expect(identity?.claims).toMatchObject({
            method: "POST",
            path: "/api/kode-connect/v1/identity",
          });
          expect(streamed?.method).toBe("GET");
          expect(streamed?.url).toBe(
            `${SERVICE_ID}/v1/peer-relay/${encodeURIComponent(box.environmentId)}/stream?x=1`,
          );
          expect(streamed?.claims).toMatchObject({ method: "GET", path: "/stream" });
          expect(echo?.claims).toMatchObject({ method: "POST", path: "/echo" });
          expect(streamed?.claims.jti).not.toBe(echo?.claims.jti);
          expect(streamed?.claims.exp).toBe(streamed!.claims.iat + KODE_CONNECT_PROOF_TTL_SECONDS);
        }),
      ),
  );

  it.effect("stores route metadata under the link's secret name", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = makeConnectRelayState();
        const connectClient = yield* makeConnectRouterClient({ state });
        const context = yield* Layer.build(layerRelay(laptop, connectClient));
        const relay = Context.get(context, KodeConnectPeerRelay.KodeConnectPeerRelay);
        const secrets = Context.get(context, ServerSecretStore.ServerSecretStore);
        const route = {
          serviceId: SERVICE_ID,
          targetHostKeyId: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          targetHostPublicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
        };

        expect(Option.isNone(yield* relay.readRoute("missing"))).toBe(true);
        yield* relay.writeRoute("peer-link-1", route);
        expect(yield* relay.readRoute("peer-link-1")).toEqual(Option.some(route));
        expect(Option.isSome(yield* secrets.get("kode-connect-peer-route-peer-link-1"))).toBe(true);

        yield* secrets.set(
          "kode-connect-peer-route-peer-link-2",
          new TextEncoder().encode("{not json"),
        );
        expect(Option.isNone(yield* relay.readRoute("peer-link-2"))).toBe(true);

        yield* relay.removeRoute("peer-link-1");
        expect(Option.isNone(yield* relay.readRoute("peer-link-1"))).toBe(true);
      }),
    ),
  );

  it.effect("fails closed when unbound, rebound, or the target identity does not match", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const digest = yield* Digest.Digest;
        const state = makeConnectRelayState();
        const targetSigner = yield* makeHostSigner;
        const anotherSigner = yield* makeHostSigner;
        const connectClient = yield* makeConnectRouterClient({ state });
        const context = yield* Layer.build(layerRelay(laptop, connectClient));
        const relay = Context.get(context, KodeConnectPeerRelay.KodeConnectPeerRelay);
        const secrets = Context.get(context, ServerSecretStore.ServerSecretStore);
        const signingKey = Context.get(context, EnvironmentKeys.EnvironmentSigningKey);
        const sourceIdentity = yield* kodeConnectSigningIdentity(signingKey.publicKey).pipe(
          Effect.provideService(Digest.Digest, digest),
        );
        const target = {
          environmentId: box.environmentId,
          bindingId: "bnd_b",
          label: "Box",
          hostIdentity: targetSigner.identity,
          endpoint: {
            httpBaseUrl: `${SERVICE_ID}/e/bnd_b`,
            wsBaseUrl: `wss://connect.example.test/e/bnd_b`,
          },
          online: true,
        } satisfies MockTarget;
        state.sourceEnvironmentId = laptop.environmentId;
        state.sourceBindingId = "bnd_a";
        state.sourceIdentity = sourceIdentity;
        state.target = target;
        state.targetSigner = targetSigner;
        state.wrongTargetSigner = anotherSigner;

        const unbound = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(unbound).toMatchObject({
          reason: "unreachable",
          message: "This environment is not actively bound to Kode Connect.",
        });

        const binding = activeBinding(laptop.environmentId, sourceIdentity, "bnd_a");
        yield* storeActiveBinding(secrets, binding);
        const pinned = yield* relay.resolve(box.environmentId);
        expect(pinned.route.targetHostKeyId).toBe(targetSigner.identity.keyId);

        const changedService = yield* relay
          .resolve(box.environmentId, {
            ...pinned.route,
            serviceId: "https://old.example.test",
          })
          .pipe(Effect.flip);
        expect(changedService).toMatchObject({
          reason: "unreachable",
          message:
            "This environment is no longer bound to the Kode Connect service this link was created on. Forget and link again.",
        });

        const changedKey = yield* relay
          .resolve(box.environmentId, {
            ...pinned.route,
            targetHostKeyId: anotherSigner.identity.keyId,
            targetHostPublicKey: anotherSigner.identity.publicKey,
          })
          .pipe(Effect.flip);
        expect(changedKey).toMatchObject({
          reason: "unreachable",
          message:
            "The environment answering on Kode Connect has a different host key than the one this link was paired with.",
        });

        const changedPublicKey = yield* relay
          .resolve(box.environmentId, {
            ...pinned.route,
            targetHostPublicKey: anotherSigner.identity.publicKey,
          })
          .pipe(Effect.flip);
        expect(changedPublicKey.message).toBe(changedKey.message);

        state.targetStatus = 404;
        const missing = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(missing).toMatchObject({
          reason: "unreachable",
          message: "The target environment is not available on your Kode Connect account.",
        });
        state.targetStatus = 503;
        const unavailable = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(unavailable.reason).toBe("unreachable");
        state.targetStatus = 403;
        const refused = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(refused.reason).toBe("unreachable");
        state.targetStatus = undefined;

        state.target = { ...target, online: false };
        const offline = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(offline).toMatchObject({
          reason: "unreachable",
          message: "Box is offline on Kode Connect.",
        });
        state.target = target;

        state.identityMode = "invalid-signature";
        const badSignature = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(badSignature).toMatchObject({
          reason: "unreachable",
          message: "Box did not prove its Kode Connect host identity.",
        });
        state.identityMode = "mismatched-claims";
        const badClaims = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(badClaims).toMatchObject({
          reason: "unreachable",
          message:
            "Box answered the Kode Connect identity check with claims that do not match this peer.",
        });
        state.identityMode = "valid";

        state.target = {
          ...target,
          hostIdentity: { ...targetSigner.identity, keyId: "A".repeat(43) },
        };
        const wrongTarget = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(wrongTarget.reason).toBe("unreachable");
        state.target = target;

        yield* storeActiveBinding(
          secrets,
          activeBinding(laptop.environmentId, anotherSigner.identity, "bnd_a"),
        );
        const rebound = yield* relay.resolve(box.environmentId).pipe(Effect.flip);
        expect(rebound).toMatchObject({
          reason: "unreachable",
          message:
            "This environment's Kode Connect binding does not match its current host identity. Forget and link again.",
        });
      }),
    ),
  );

  it.effect(
    "links, lists, resolves, and unlinks through Kode Connect, and refuses plain http downgrades",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const b = yield* servePeer(box, Layer.empty);
          const digest = yield* Digest.Digest;
          const targetSigner = yield* makeHostSigner;
          const wrongSigner = yield* makeHostSigner;
          const bPort = new URL(b.url).port;
          const lanOrigin = `http://192.168.1.20:${bPort}`;
          const state = makeConnectRelayState();
          const connectClient = yield* makeConnectRouterClient({
            state,
            rewrites: [{ origin: lanOrigin, targetOrigin: b.url }],
          });
          const context = yield* Layer.build(layerLinking(laptop, connectClient));
          const links = Context.get(context, PeerLinks.PeerLinks);
          const secrets = Context.get(context, ServerSecretStore.ServerSecretStore);
          const sql = Context.get(context, SqlClient.SqlClient);
          const keyPair =
            yield* EnvironmentKeys.getOrCreateEnvironmentKeyPairFromSecretStore(secrets);
          const sourceIdentity = yield* kodeConnectSigningIdentity(keyPair.publicKey).pipe(
            Effect.provideService(Digest.Digest, digest),
          );
          state.sourceEnvironmentId = laptop.environmentId;
          state.sourceBindingId = "bnd_a";
          state.sourceIdentity = sourceIdentity;
          state.target = {
            environmentId: box.environmentId,
            bindingId: "bnd_b",
            label: "Box",
            hostIdentity: targetSigner.identity,
            endpoint: {
              httpBaseUrl: `${SERVICE_ID}/e/bnd_b`,
              wsBaseUrl: `wss://connect.example.test/e/bnd_b`,
            },
            online: true,
            localUrl: b.url,
          };
          state.targetSigner = targetSigner;
          state.wrongTargetSigner = wrongSigner;
          yield* storeActiveBinding(
            secrets,
            activeBinding(laptop.environmentId, sourceIdentity, "bnd_a"),
          );

          const invalidCombinations = [
            {
              viaKodeConnect: true,
              viaReverseTunnel: true,
              expectedEnvironmentId: box.environmentId,
            },
            { viaKodeConnect: true },
            { viaKodeConnect: true, expectedEnvironmentId: box.environmentId, url: b.url },
            {
              viaKodeConnect: true,
              expectedEnvironmentId: box.environmentId,
              alternateUrls: [b.url],
            },
          ];
          for (const combination of invalidCombinations) {
            const refused = yield* links
              .link({ ...combination, pairingCode: "unused", access: "auto" })
              .pipe(Effect.flip);
            expect(refused.reason).toBe("unreachable");
          }

          const pairing = yield* b.auth.issuePairingCredential({
            access: "auto",
            purpose: "peer-link",
          });
          const linked = yield* links.link({
            viaKodeConnect: true,
            expectedEnvironmentId: box.environmentId,
            pairingCode: pairing.credential,
            access: "auto",
          });
          expect(linked).toMatchObject({
            environmentId: box.environmentId,
            label: "Box",
            urls: [],
            viaKodeConnect: true,
            access: "auto",
          });
          expect(linked.viaReverseTunnel).toBe(false);
          expect((yield* b.linkedSessions).map((session) => session.client.label)).toEqual([
            "T3 Code · Laptop",
          ]);

          const listed = yield* links.list;
          expect(listed).toHaveLength(1);
          expect(listed[0]).toMatchObject({
            environmentId: box.environmentId,
            label: "Box",
            urls: [],
            viaKodeConnect: true,
            status: "reachable",
          });
          const stored = yield* links.get(box.environmentId);
          expect(Option.isSome(stored) && stored.value.viaKodeConnect).toBe(true);

          const rows = yield* sql<{ readonly secret_name: string }>`
          SELECT secret_name FROM peer_environment_links WHERE environment_id = ${box.environmentId}
        `;
          const routeSecret = yield* secrets.get(`kode-connect-peer-route-${rows[0]!.secret_name}`);
          expect(Option.isSome(routeSecret)).toBe(true);
          expect(JSON.parse(new TextDecoder().decode(Option.getOrThrow(routeSecret)))).toEqual({
            serviceId: SERVICE_ID,
            targetHostKeyId: targetSigner.identity.keyId,
            targetHostPublicKey: targetSigner.identity.publicKey,
          });

          const resolved = yield* links.resolve(box.environmentId);
          expect(resolved.url).toBe(KodeConnectPeerRelay.KODE_CONNECT_PEER_ORIGIN);
          expect(resolved.link.viaKodeConnect).toBe(true);
          expect(resolved.capabilities.linkFence).toBe(true);
          expect(resolved.token.length).toBeGreaterThan(0);
          const described = yield* resolved.httpClient
            .execute(HttpClientRequest.get(`${resolved.url}/.well-known/t3/environment`))
            .pipe(
              Effect.flatMap((response) => response.json),
              Effect.flatMap(decodeDescriptor),
            );
          expect(described.environmentId).toBe(box.environmentId);

          const downgrade = yield* links
            .link({
              url: lanOrigin,
              expectedEnvironmentId: box.environmentId,
              pairingCode: (yield* b.auth.issuePairingCredential({
                access: "auto",
                purpose: "peer-link",
              })).credential,
              access: "auto",
            })
            .pipe(Effect.flip);
          expect(downgrade).toMatchObject({ reason: "pairing_rejected" });
          expect(downgrade.message).toContain("linked through Kode Connect");
          expect(yield* b.linkedSessions).toHaveLength(1);
          expect(
            Option.isSome(yield* secrets.get(`kode-connect-peer-route-${rows[0]!.secret_name}`)),
          ).toBe(true);

          const unlinked = yield* links.unlink(box.environmentId);
          expect(unlinked).toEqual({ removed: true, endedThere: true });
          expect(yield* b.linkedSessions).toEqual([]);
          expect(
            Option.isNone(yield* secrets.get(`kode-connect-peer-route-${rows[0]!.secret_name}`)),
          ).toBe(true);
          expect(yield* links.list).toEqual([]);
        }),
      ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
