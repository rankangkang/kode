import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import {
  KODE_CONNECT_AUTH_PROFILE,
  KODE_CONNECT_ENVIRONMENT_PROFILE,
  KODE_CONNECT_HOST_PATH,
  KODE_CONNECT_PROOF_TYPES,
  type KodeConnectDiscovery,
  type KodeConnectSigningIdentity,
  kodeConnectHostAudience,
} from "@t3tools/contracts/kode-connect";
import { DpopPublicJwk } from "@t3tools/shared/dpop";
import { kodeConnectSigningIdentity } from "@t3tools/shared/kodeConnectProof";
import { signRelayJwt } from "@t3tools/shared/relayJwt";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as Jwk from "effect/jose/Jwk";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpClient from "effect/http/HttpClient";

import type { ConnectionCatalogEntry } from "../src/connection/catalog.ts";
import * as ConnectionDriver from "../src/connection/driver.ts";
import {
  EnvironmentRegistry,
  layer as environmentRegistryLayer,
} from "../src/connection/registry.ts";
import {
  type ConnectCatalogBackend,
  ConnectCatalogStore,
  makeConnectCatalogStore,
} from "../src/connect/catalogStore.ts";
import { type ConnectInstanceView } from "../src/connect/directory.ts";
import {
  KodeConnectInstances,
  layer as kodeConnectInstancesLayer,
} from "../src/connect/instances.ts";
import { ConnectProofKeyStore } from "../src/connect/proofKeys.ts";
import { ConnectRuntime, layer as connectRuntimeLayer } from "../src/connect/runtime.ts";
import { T3ConnectAccess } from "../src/connect/t3Access.ts";
import { type DpopProofKey, thumbprint } from "../src/relay/dpopProof.ts";
import {
  EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
  RelayEnvironmentDiscovery,
} from "../src/relay/discovery.ts";
import { ManagedRelayClient } from "../src/relay/managedRelay.ts";
import { makeFakePlatform, type FakePlatform } from "./FakePlatform.ts";

export const TEST_CONNECT_SERVICE_ID = "https://connect.example.test";
const TEST_CONNECT_RELAY_URL = "https://relay.example.test";
const TEST_CONNECT_HOST_ORIGIN = "https://host.example.test";
const TEST_CONNECT_REDIRECT_URI = "https://client.example.test/connect-callback";
export const TEST_CONNECT_HOST_A = EnvironmentId.make("connect-host-a");
export const TEST_CONNECT_HOST_B = EnvironmentId.make("connect-host-b");

const AUTH_ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

type HostAvailability = "online" | "offline" | "permission";

interface TestEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface TestKodeConnectServer {
  readonly serviceId: string;
  readonly issuer: string;
  readonly discovery: KodeConnectDiscovery;
  readonly hostIdentity: KodeConnectSigningIdentity;
  readonly hostPrivateKey: string;
  readonly environments: ReadonlyArray<TestEnvironment>;
  readonly hostStatuses: Map<EnvironmentId, HostAvailability>;
  readonly requests: Array<{ readonly method: string; readonly url: string }>;
  subject: string;
  accessTokenTtlSeconds: number;
  directoryProblem: "invalid_token" | undefined;
  refreshMode: "ok" | "invalid_grant" | "delayed_invalid_grant";
  refreshStarted: Deferred.Deferred<void> | undefined;
  releaseRefresh: Deferred.Deferred<void> | undefined;
  tokenSequence: number;
}

export interface TestKodeConnectWorld {
  readonly platform: FakePlatform;
  readonly server: TestKodeConnectServer;
  readonly keys: {
    readonly store: Map<string, DpopProofKey>;
    readonly service: ConnectProofKeyStore["Service"];
  };
  readonly catalogRaw: { raw: string | null; migrated: boolean };
  readonly driver: {
    readonly service: ConnectionDriver.ConnectionDriver["Service"];
    readonly active: SubscriptionRef.SubscriptionRef<number>;
  };
  readonly officialState: SubscriptionRef.SubscriptionRef<
    typeof EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE
  >;
  readonly officialAccess: SubscriptionRef.SubscriptionRef<{
    readonly enabled: boolean;
    readonly generation: number;
  }>;
}

export interface TestKodeConnectRuntime {
  readonly world: TestKodeConnectWorld;
  readonly runtime: ConnectRuntime["Service"];
  readonly registry: EnvironmentRegistry["Service"];
  readonly instances: KodeConnectInstances["Service"];
  readonly catalog: ConnectCatalogStore["Service"];
}

const testSignatureLayer = Signature.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

const testCryptoLayer = Layer.mergeAll(
  Digest.layerWebCrypto,
  SecureRandom.layerWebCrypto,
  testSignatureLayer,
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeDpopHeader = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ jwk: DpopPublicJwk })),
);

const stringField = (value: Record<string, unknown>, key: string) => {
  const field = value[key];
  return typeof field === "string" ? field : "";
};

const iso = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const requestBodyText = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? (request.body.text ?? new TextDecoder().decode(request.body.body))
    : "";

const decodeJsonObject = (text: string) =>
  decodeJson(text).pipe(
    Effect.map((parsed) => (isRecord(parsed) ? parsed : {})),
    Effect.orElseSucceed((): Record<string, unknown> => ({})),
  );

const respond = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));

const problem = (request: HttpClientRequest.HttpClientRequest, status: number, code: string) =>
  respond(request, status, {
    type: "https://kode-connect.test/problem",
    title: code,
    status,
    code,
  });

const makeDpopKey = (signature: Signature.Signature["Service"]) =>
  Effect.gen(function* () {
    const pair = yield* Effect.promise(
      () =>
        crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
          "sign",
          "verify",
        ]) as Promise<CryptoKeyPair>,
    );
    const publicJwk = yield* Effect.promise(() =>
      crypto.subtle.exportKey("jwk", pair.publicKey),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(DpopPublicJwk)), Effect.orDie);
    const privateKey = yield* Signature.privateKeyFromCryptoKey(
      Signature.ecdsaP256,
      pair.privateKey,
    ).pipe(Effect.orDie);
    return {
      publicJwk,
      sign: (data: Uint8Array) => signature.sign(privateKey, data).pipe(Effect.orDie),
    } satisfies DpopProofKey;
  });

const makeHostSigningKey = Effect.gen(function* () {
  const pair = yield* Jwk.generateKeyPair({ algorithm: "EdDSA" });
  const publicKey = yield* Jwk.importPublic(pair.publicKey, "EdDSA").pipe(
    Effect.flatMap((key) => Jwk.exportSpki(key, { format: "pem" })),
  );
  const privateKey = yield* Jwk.importPrivate(pair.privateKey, "EdDSA").pipe(
    Effect.flatMap((key) => Jwk.exportPkcs8(key, { format: "pem" })),
  );
  return {
    identity: yield* kodeConnectSigningIdentity(publicKey),
    privateKey: Redacted.value(privateKey),
  };
});

const makeProofKeyStore = Effect.gen(function* () {
  const signature = yield* Signature.Signature;
  const store = new Map<string, DpopProofKey>();
  let sequence = 0;
  const create = Effect.gen(function* () {
    const key = yield* makeDpopKey(signature);
    const keyId = `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
    store.set(keyId, key);
    return { keyId, key };
  });
  const service = ConnectProofKeyStore.of({
    create,
    load: (keyId) => Effect.sync(() => Option.fromNullishOr(store.get(keyId))),
    remove: (keyId) =>
      Effect.sync(() => {
        store.delete(keyId);
      }),
  });
  return { store, service };
});

const makeTestKodeConnectWorldEffect = Effect.fn("TestKodeConnect.makeWorld")(function* (options?: {
  readonly environments?: ReadonlyArray<TestEnvironment>;
  readonly subject?: string;
  readonly accessTokenTtlSeconds?: number;
}) {
  const platform = yield* makeFakePlatform({ initialCloudAccount: { accountId: "acct-1" } });
  const host = yield* makeHostSigningKey;
  const keys = yield* makeProofKeyStore;
  const environments = options?.environments ?? [
    { environmentId: TEST_CONNECT_HOST_A, label: "Alpha" },
  ];
  const discovery: KodeConnectDiscovery = {
    protocol: "kode-connect",
    serviceId: TEST_CONNECT_SERVICE_ID,
    signingIdentity: host.identity,
    versions: [
      {
        major: 1,
        apiBaseUrl: TEST_CONNECT_SERVICE_ID + "/v1",
        authentication: {
          profile: KODE_CONNECT_AUTH_PROFILE,
          issuer: TEST_CONNECT_SERVICE_ID,
          resourceMetadataUrl: TEST_CONNECT_SERVICE_ID + "/.well-known/oauth-protected-resource",
          clientIds: { web: "test-web" },
        },
        environmentAccessProfile: KODE_CONNECT_ENVIRONMENT_PROFILE,
        capabilities: [],
      },
    ],
  };
  const server: TestKodeConnectServer = {
    serviceId: TEST_CONNECT_SERVICE_ID,
    issuer: TEST_CONNECT_SERVICE_ID,
    discovery,
    hostIdentity: host.identity,
    hostPrivateKey: host.privateKey,
    environments,
    hostStatuses: new Map(environments.map(({ environmentId }) => [environmentId, "online"])),
    requests: [],
    subject: options?.subject ?? "user-1",
    accessTokenTtlSeconds: options?.accessTokenTtlSeconds ?? 3600,
    directoryProblem: undefined,
    refreshMode: "ok",
    refreshStarted: undefined,
    releaseRefresh: undefined,
    tokenSequence: 0,
  };
  const catalogRaw = { raw: null as string | null, migrated: false };
  const catalogBackend: ConnectCatalogBackend = {
    read: Effect.sync(() => ({ raw: catalogRaw.raw, migrated: catalogRaw.migrated })),
    readLegacy: Effect.succeed(null),
    compareAndSet: (expected, next) =>
      Effect.sync(() => {
        if (catalogRaw.raw !== expected) return false;
        catalogRaw.raw = next;
        return true;
      }),
    markMigrated: Effect.sync(() => {
      catalogRaw.migrated = true;
    }),
  };
  yield* makeConnectCatalogStore(catalogBackend, null).read;
  const connected = yield* SubscriptionRef.make(0);
  const driver = ConnectionDriver.ConnectionDriver.of({
    connect: () =>
      Effect.acquireRelease(
        SubscriptionRef.update(connected, (count) => count + 1),
        () => SubscriptionRef.update(connected, (count) => count - 1),
      ).pipe(Effect.andThen(Effect.never)),
    preflight: () => Effect.succeed("unchecked"),
    checkHost: () => Effect.succeed("answered"),
  });
  const officialState = yield* SubscriptionRef.make(EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
  const officialAccess = yield* SubscriptionRef.make({ enabled: false, generation: 0 });
  return {
    platform,
    server,
    keys,
    catalogRaw,
    driver: { service: driver, active: connected },
    officialState,
    officialAccess,
  } satisfies TestKodeConnectWorld;
});

export const makeTestKodeConnectWorld = (options?: {
  readonly environments?: ReadonlyArray<TestEnvironment>;
  readonly subject?: string;
  readonly accessTokenTtlSeconds?: number;
}) => makeTestKodeConnectWorldEffect(options).pipe(Effect.provide(testCryptoLayer));

const bindingIdFor = (environmentId: EnvironmentId) => `binding-${environmentId}`;
const endpointFor = (environmentId: EnvironmentId) => ({
  httpBaseUrl: `${TEST_CONNECT_HOST_ORIGIN}/connect/${environmentId}`,
  wsBaseUrl: `wss://host.example.test/connect/${environmentId}`,
});

const environmentLabel = (server: TestKodeConnectServer, environmentId: EnvironmentId) =>
  server.environments.find((environment) => environment.environmentId === environmentId)?.label ??
  environmentId;

const environmentRegistration = (server: TestKodeConnectServer, environmentId: EnvironmentId) => ({
  environmentId,
  label: environmentLabel(server, environmentId),
  hostIdentity: server.hostIdentity,
  endpoint: endpointFor(environmentId),
  bindingId: bindingIdFor(environmentId),
});

const bindingFor = (server: TestKodeConnectServer, environmentId: EnvironmentId) => {
  const registration = environmentRegistration(server, environmentId);
  return {
    ...registration,
    serviceId: server.serviceId,
    owner: { issuer: server.issuer, subject: server.subject },
    serviceIdentity: server.discovery.signingIdentity,
  };
};

const requestDpopThumbprint = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const proof = request.headers["dpop"];
    if (!proof) return yield* Effect.die("Missing DPoP proof");
    const header = proof.split(".")[0];
    if (!header) return yield* Effect.die("Invalid DPoP proof");
    const decoded = yield* Effect.fromResult(Base64Url.decodeString(header));
    const { jwk } = yield* decodeDpopHeader(decoded);
    return yield* thumbprint(jwk);
  });

const handleOAuthToken = Effect.fn("TestKodeConnect.oauthToken")(function* (
  server: TestKodeConnectServer,
  request: HttpClientRequest.HttpClientRequest,
) {
  const params = new URLSearchParams(requestBodyText(request));
  const grantType = params.get("grant_type");
  if (grantType === "refresh_token") {
    if (server.refreshMode === "invalid_grant")
      return yield* respond(request, 400, { error: "invalid_grant" });
    if (server.refreshMode === "delayed_invalid_grant") {
      if (server.refreshStarted) yield* Deferred.succeed(server.refreshStarted, undefined);
      if (server.releaseRefresh) yield* Deferred.await(server.releaseRefresh);
      return yield* respond(request, 400, { error: "invalid_grant" });
    }
  }
  server.tokenSequence++;
  return yield* respond(request, 200, {
    access_token: `access-${server.tokenSequence}`,
    token_type: "DPoP",
    refresh_token: `refresh-${server.tokenSequence}`,
    expires_in: server.accessTokenTtlSeconds,
  });
});

const handleGrant = Effect.fn("TestKodeConnect.grant")(function* (
  server: TestKodeConnectServer,
  environmentId: EnvironmentId,
  request: HttpClientRequest.HttpClientRequest,
) {
  const body = yield* decodeJsonObject(requestBodyText(request));
  const nonce = stringField(body, "nonce");
  const bindingId = stringField(body, "bindingId");
  if (bindingId !== bindingIdFor(environmentId))
    return yield* respond(request, 409, {
      type: "https://kode-connect.test/problem",
      title: "binding_conflict",
      status: 409,
      code: "binding_conflict",
    });
  const registration = environmentRegistration(server, environmentId);
  const binding = bindingFor(server, environmentId);
  const now = yield* Clock.currentTimeMillis;
  const nowSeconds = Math.floor(now / 1000);
  const expiresAt = iso(now + 60_000);
  const grantNotAfter = iso(now + 600_000);
  const credential = `bootstrap-${environmentId}`;
  const jkt = yield* requestDpopThumbprint(request);
  const minted = {
    environmentId,
    bindingId: registration.bindingId,
    hostKeyId: registration.hostIdentity.keyId,
    endpoint: registration.endpoint,
    credential,
    expiresAt,
    grantNotAfter,
  };
  const hostProof = yield* signRelayJwt({
    privateKey: server.hostPrivateKey,
    typ: KODE_CONNECT_PROOF_TYPES.receipt,
    payload: {
      iss: kodeConnectHostAudience(environmentId),
      aud: server.serviceId,
      jti: `receipt-${nowSeconds}-${nonce}`,
      iat: nowSeconds,
      exp: nowSeconds + 30,
      operation: "mint",
      binding,
      requestId: `request-${nowSeconds}-${nonce}`,
      clientKeyThumbprint: jkt,
      nonce,
      ...minted,
    },
  });
  return yield* respond(request, 200, { ...minted, hostProof });
});

const handleHostRequest = Effect.fn("TestKodeConnect.hostRequest")(function* (
  server: TestKodeConnectServer,
  environmentId: EnvironmentId,
  path: string,
  request: HttpClientRequest.HttpClientRequest,
) {
  if (request.method === "GET" && path === "/.well-known/t3/environment")
    return yield* respond(request, 200, {
      environmentId,
      label: environmentLabel(server, environmentId),
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "1.0.0",
      product: "kode",
      orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      capabilities: {},
    });
  if (request.method === "POST" && path === `${KODE_CONNECT_HOST_PATH}/identity`) {
    const body = yield* decodeJsonObject(requestBodyText(request));
    const nonce = stringField(body, "nonce");
    const bindingId = stringField(body, "bindingId");
    const registration = environmentRegistration(server, environmentId);
    const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const proof = yield* signRelayJwt({
      privateKey: server.hostPrivateKey,
      typ: KODE_CONNECT_PROOF_TYPES.identity,
      payload: {
        iss: kodeConnectHostAudience(environmentId),
        aud: server.serviceId,
        jti: `identity-${nowSeconds}-${nonce}`,
        iat: nowSeconds,
        exp: nowSeconds + 30,
        environmentId,
        bindingId,
        hostKeyId: registration.hostIdentity.keyId,
        endpoint: registration.endpoint,
        nonce,
      },
    });
    return yield* respond(request, 200, { proof });
  }
  if (request.method === "POST" && path === "/oauth/token") {
    server.tokenSequence++;
    return yield* respond(request, 200, {
      access_token: `host-access-${server.tokenSequence}`,
      issued_token_type: AUTH_ACCESS_TOKEN_TYPE,
      token_type: "DPoP",
      expires_in: 60,
      scope: "environments:read",
    });
  }
  return yield* problem(request, 404, "not_found");
});

const makeTestHttpClient = (
  server: TestKodeConnectServer,
  context: Context.Context<Digest.Digest | Signature.Signature>,
) =>
  HttpClient.make((request, url) =>
    Effect.gen(function* () {
      server.requests.push({ method: request.method, url: url.toString() });
      const { origin, pathname } = url;
      if (origin === server.serviceId) {
        if (request.method === "GET" && pathname === "/.well-known/kode-connect")
          return yield* respond(request, 200, server.discovery);
        if (request.method === "GET" && pathname === "/.well-known/oauth-protected-resource")
          return yield* respond(request, 200, {
            resource: server.serviceId,
            authorization_servers: [server.issuer],
            dpop_signing_alg_values_supported: ["ES256"],
          });
        if (request.method === "GET" && pathname === "/.well-known/oauth-authorization-server")
          return yield* respond(request, 200, {
            issuer: server.issuer,
            token_endpoint: server.serviceId + "/oauth/token",
            authorization_endpoint: server.serviceId + "/oauth/authorize",
            code_challenge_methods_supported: ["S256"],
            dpop_signing_alg_values_supported: ["ES256"],
            authorization_response_iss_parameter_supported: true,
            token_endpoint_auth_methods_supported: ["none"],
          });
        if (request.method === "POST" && pathname === "/oauth/token")
          return yield* handleOAuthToken(server, request);
        if (request.method === "GET" && pathname === "/v1/session") {
          const jkt = yield* requestDpopThumbprint(request);
          const now = yield* Clock.currentTimeMillis;
          return yield* respond(request, 200, {
            issuer: server.issuer,
            subject: server.subject,
            serviceId: server.serviceId,
            clientKeyThumbprint: jkt,
            scopes: ["environments:read", "environments:connect"],
            expiresAt: iso(now + server.accessTokenTtlSeconds * 1000),
          });
        }
        if (request.method === "GET" && pathname === "/v1/environments") {
          if (server.directoryProblem) {
            const code = server.directoryProblem;
            return yield* problem(request, 401, code);
          }
          return yield* respond(request, 200, {
            snapshotId: "snapshot-1",
            environments: server.environments.map(({ environmentId }) => ({
              ...environmentRegistration(server, environmentId),
              status: "online",
            })),
            nextCursor: null,
          });
        }
        const environmentMatch = /^\/v1\/environments\/([^/]+)\/(status|connect)$/u.exec(pathname);
        if (environmentMatch) {
          const environmentId = EnvironmentId.make(decodeURIComponent(environmentMatch[1]!));
          if (
            !server.environments.some((environment) => environment.environmentId === environmentId)
          )
            return yield* problem(request, 404, "not_found");
          if (environmentMatch[2] === "status" && request.method === "GET") {
            const status = server.hostStatuses.get(environmentId) ?? "online";
            if (status === "permission")
              return yield* problem(request, 403, "environment_access_denied");
            const now = yield* Clock.currentTimeMillis;
            return yield* respond(request, 200, {
              ...environmentRegistration(server, environmentId),
              status,
              checkedAt: iso(now),
            });
          }
          if (environmentMatch[2] === "connect" && request.method === "POST")
            return yield* handleGrant(server, environmentId, request);
        }
        return yield* problem(request, 404, "not_found");
      }
      if (origin === TEST_CONNECT_HOST_ORIGIN) {
        const hostMatch = /^\/connect\/([^/]+)(\/.*)$/u.exec(pathname);
        if (hostMatch) {
          const environmentId = EnvironmentId.make(decodeURIComponent(hostMatch[1]!));
          if (
            server.environments.some((environment) => environment.environmentId === environmentId)
          )
            return yield* handleHostRequest(server, environmentId, hostMatch[2]!, request);
        }
      }
      return yield* problem(request, 404, "not_found");
    }).pipe(Effect.provideContext(context), Effect.orDie),
  );

const makeWorldLayer = (world: TestKodeConnectWorld) => {
  const catalogBackend: ConnectCatalogBackend = {
    read: Effect.sync(() => ({
      raw: world.catalogRaw.raw,
      migrated: world.catalogRaw.migrated,
    })),
    readLegacy: Effect.succeed(null),
    compareAndSet: (expected, next) =>
      Effect.sync(() => {
        if (world.catalogRaw.raw !== expected) return false;
        world.catalogRaw.raw = next;
        return true;
      }),
    markMigrated: Effect.sync(() => {
      world.catalogRaw.migrated = true;
    }),
  };
  const httpClientLayer = Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const context = yield* Effect.context<Digest.Digest | Signature.Signature>();
      return makeTestHttpClient(world.server, context);
    }),
  ).pipe(Layer.provide(testCryptoLayer));
  const base = Layer.mergeAll(
    world.platform.makeLayer(),
    Layer.succeed(ConnectionDriver.ConnectionDriver, world.driver.service),
    Layer.succeed(ConnectCatalogStore, makeConnectCatalogStore(catalogBackend, null)),
    Layer.succeed(ConnectProofKeyStore, world.keys.service),
    httpClientLayer,
    testCryptoLayer,
    Layer.succeed(
      RelayEnvironmentDiscovery,
      RelayEnvironmentDiscovery.of({
        state: world.officialState,
        refresh: Effect.void,
      }),
    ),
    Layer.succeed(ManagedRelayClient, {
      relayUrl: TEST_CONNECT_RELAY_URL,
      resetTokenCache: Effect.void,
    } as unknown as ManagedRelayClient["Service"]),
    Layer.succeed(T3ConnectAccess, world.officialAccess),
  );
  const kode = kodeConnectInstancesLayer.pipe(Layer.provide(base));
  const registry = environmentRegistryLayer.pipe(Layer.provide(Layer.mergeAll(kode, base)));
  return connectRuntimeLayer.pipe(Layer.provideMerge(Layer.mergeAll(registry, kode, base)));
};

export const withTestKodeConnectRuntime = <A, E>(
  world: TestKodeConnectWorld,
  use: (runtime: TestKodeConnectRuntime) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const runtime = yield* ConnectRuntime;
      const registry = yield* EnvironmentRegistry;
      const instances = yield* KodeConnectInstances;
      const catalog = yield* ConnectCatalogStore;
      return yield* use({
        world,
        runtime,
        registry,
        instances,
        catalog,
      });
    }).pipe(Effect.provide(Layer.fresh(makeWorldLayer(world)))),
  );

const waitForMatch = <A, E, R>(
  current: Effect.Effect<A, E, R>,
  changes: Stream.Stream<A, E, R>,
  predicate: (value: A) => boolean,
) =>
  Effect.gen(function* () {
    const initial = yield* current;
    if (predicate(initial)) return initial;
    const result = yield* changes.pipe(
      Stream.filter(predicate),
      Stream.runHead,
      Effect.timeoutOption("5 seconds"),
    );
    return Option.getOrThrow(Option.flatten(result));
  });

export const awaitTestSnapshot = (
  runtime: ConnectRuntime["Service"],
  predicate: (instances: ReadonlyArray<ConnectInstanceView>) => boolean,
) => waitForMatch(runtime.snapshot(), runtime.changes, predicate);

export const awaitTestRegistry = (
  registry: EnvironmentRegistry["Service"],
  predicate: (entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>) => boolean,
) =>
  waitForMatch(
    SubscriptionRef.get(registry.entries),
    SubscriptionRef.changes(registry.entries),
    predicate,
  );

export const awaitTestDriverConnections = (world: TestKodeConnectWorld, count: number) =>
  waitForMatch(
    SubscriptionRef.get(world.driver.active),
    SubscriptionRef.changes(world.driver.active),
    (active) => active === count,
  );

export const beginTestConnectLogin = (
  harness: TestKodeConnectRuntime,
  input: {
    readonly instanceId: string;
    readonly ownerId?: string;
    readonly redirectUri?: string;
  },
) => {
  const ownerId = input.ownerId ?? "owner-1";
  const redirectUri = input.redirectUri ?? TEST_CONNECT_REDIRECT_URI;
  return harness.runtime.kodeConnect
    .beginLogin({ instanceId: input.instanceId, ownerId, redirectUri })
    .pipe(Effect.map((login) => ({ ...login, ownerId, redirectUri })));
};

export const finishTestConnectLogin = (
  harness: TestKodeConnectRuntime,
  input: {
    readonly instanceId: string;
    readonly ownerId?: string;
    readonly redirectUri?: string;
    readonly state?: string;
  },
) =>
  Effect.gen(function* () {
    const ownerId = input.ownerId ?? "owner-1";
    const redirectUri = input.redirectUri ?? TEST_CONNECT_REDIRECT_URI;
    const state =
      input.state ??
      (yield* beginTestConnectLogin(harness, {
        instanceId: input.instanceId,
        ownerId,
        redirectUri,
      })).state;
    yield* harness.runtime.kodeConnect.finishLogin({
      ownerId,
      callbackUrl:
        `${redirectUri}?code=test-code&state=${encodeURIComponent(state)}` +
        `&iss=${encodeURIComponent(TEST_CONNECT_SERVICE_ID)}`,
    });
  });

export const activateTestConnectHosts = Effect.fn("TestKodeConnect.activate")(function* (
  harness: TestKodeConnectRuntime,
  environmentIds: ReadonlyArray<EnvironmentId> = [TEST_CONNECT_HOST_A],
) {
  const service = yield* harness.runtime.kodeConnect.discover(TEST_CONNECT_SERVICE_ID, "web");
  const instanceId = yield* harness.runtime.kodeConnect.add({
    name: "Private Connect",
    service,
    platform: "web",
  });
  yield* finishTestConnectLogin(harness, { instanceId });
  yield* awaitTestSnapshot(harness.runtime, (rows) => {
    const row = rows.find((value) => value.id === instanceId);
    return (
      row?.listed === true &&
      environmentIds.every((environmentId) =>
        row.environments.some(
          (environment) =>
            environment.environmentId === environmentId && environment.availability === "online",
        ),
      )
    );
  });
  for (const environmentId of environmentIds) {
    yield* harness.runtime.select({
      providerId: "kode-connect",
      instanceId,
      environmentId,
    });
    yield* awaitTestRegistry(harness.registry, (entries) => entries.has(environmentId));
  }
  yield* awaitTestDriverConnections(harness.world, environmentIds.length);
  return { instanceId, service };
});
