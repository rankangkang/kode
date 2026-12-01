// Controlled compatibility fixture: real T3 token and host connector implementations;
// substitute only the external Clerk identity and Cloudflare DNS/allocation infrastructure.
// No production Relay code or managed endpoint validation is changed.
import * as NodeAssert from "node:assert/strict";
import * as NodeHttps from "node:https";
import * as NodeCrypto from "node:crypto";
import { jwtVerify, SignJWT, generateKeyPair } from "jose";

const assert = NodeAssert.default;
const { createServer } = NodeHttps;
const { generateKeyPairSync, randomBytes, randomUUID } = NodeCrypto;

export async function controlledT3(f, host) {
  const {
    Effect,
    Layer,
    load,
    fromRepo,
    EffectNodeCrypto,
    FetchHttpClient,
    tls,
    listen,
    retainServer,
    adminApi,
    cleanup,
  } = f;
  const [
    ManagedRuntime,
    Redacted,
    Schema,
    Relay,
    Config,
    Links,
    Allocations,
    CloudMint,
    Tokens,
    Connector,
    Proof,
  ] = await Promise.all([
    load("effect/ManagedRuntime"),
    load("effect/Redacted"),
    load("effect/Schema"),
    fromRepo("packages/contracts/src/relay.ts"),
    ...[
      "Config.ts",
      "environments/EnvironmentLinks.ts",
      "environments/ManagedEndpointAllocations.ts",
      "auth/CloudMintSigner.ts",
      "auth/RelayTokens.ts",
      "environments/EnvironmentConnector.ts",
    ].map((p) => fromRepo("infra/relay/src/" + p)),
    fromRepo("packages/shared/src/dpop.ts"),
  ]);
  const decodeTokenRequest = Schema.decodeUnknownSync(Relay.RelayDpopAccessTokenRequest);
  const decodeConnectRequest = Schema.decodeUnknownSync(Relay.RelayEnvironmentConnectRequest);
  const owner = "t3-controlled-owner";
  const hostname = "controlled-host.relay.test";
  const endpoint = {
    httpBaseUrl: `https://${hostname}/`,
    wsBaseUrl: `wss://${hostname}/ws`,
    providerKind: "cloudflare_tunnel",
  };
  const minted = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const clerkFixture = await generateKeyPair("RS256");
  const clerkToken = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer("https://clerk-fixture.test")
    .setAudience("t3-code-relay")
    .setSubject(owner)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(clerkFixture.privateKey);
  const readClerkIdentity = async (token) =>
    (
      await jwtVerify(token, clerkFixture.publicKey, {
        issuer: "https://clerk-fixture.test",
        audience: "t3-code-relay",
        algorithms: ["RS256"],
      })
    ).payload.sub;
  const link = {
    environmentId: host.environmentId,
    label: "Controlled T3 host",
    endpoint,
    linkedAt: new Date().toISOString(),
    environmentPublicKey: host.hostIdentity.publicKey,
  };
  const allocation = {
    userId: owner,
    environmentId: host.environmentId,
    hostname,
    tunnelId: randomUUID(),
    tunnelName: "controlled",
    dnsRecordId: randomUUID(),
    readyAt: new Date().toISOString(),
    origin: host.local,
    updatedAt: new Date().toISOString(),
    generation: 1,
    tunnelReleasedAt: null,
  };
  assert.equal(
    Connector.validateManagedEndpoint({ link, allocation, baseDomain: "relay.test" })._tag,
    "Success",
  );
  assert.equal(
    Connector.validateManagedEndpoint({ link, allocation: null, baseDomain: "relay.test" })._tag,
    "Failure",
  );
  assert.equal(
    Connector.validateManagedEndpoint({
      link: { ...link, endpoint: { ...endpoint, providerKind: "manual" } },
      allocation,
      baseDomain: "relay.test",
    })._tag,
    "Failure",
  );
  const mappedFetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname !== hostname) return fetch(input, init);
    // Only this fixture's known virtual endpoint is routed to its isolated TLS proxy.
    const local = new URL(host.origin);
    url.host = local.host;
    const headers = new Headers(request.headers);
    headers.set("host", hostname);
    return fetch(url, {
      method: request.method,
      headers,
      ...(request.body ? { body: request.body, duplex: "half" } : {}),
      redirect: "error",
      signal: request.signal,
    });
  };
  const fetchLayer = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mappedFetch)),
  );
  let issuer, runner;
  let active = true;
  let listed = true;
  let tokenExchanges = 0,
    statuses = 0,
    grants = 0;
  const seen = new Set();
  const authenticatedProof = (request, accessToken, thumbprint) => {
    const result = Proof.verifyDpopProof({
      proof: request.headers.dpop,
      method: request.method,
      url: issuer + request.url,
      nowEpochSeconds: Math.floor(Date.now() / 1000),
      ...(accessToken ? { expectedAccessToken: accessToken, expectedThumbprint: thumbprint } : {}),
    });
    if (!result.ok) throw new Error("DPoP validation failed");
    const marker = result.thumbprint + ":" + result.jti;
    if (seen.has(marker)) throw new Error("Duplicate DPoP proof");
    seen.add(marker);
    return result.thumbprint;
  };
  const body = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    return req.headers["content-type"]?.includes("application/x-www-form-urlencoded")
      ? Object.fromEntries(new URLSearchParams(text))
      : JSON.parse(text);
  };
  const reply = (res, value) => {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(value));
  };
  const server = createServer(
    tls,
    (req, res) =>
      void (async () => {
        if (!active) {
          res.writeHead(503);
          res.end();
          return;
        }
        if (req.method === "GET" && req.url === "/v1/environments") {
          assert.equal(
            await readClerkIdentity(req.headers.authorization?.replace(/^Bearer /, "")),
            owner,
          );
          const { environmentPublicKey: _key, ...record } = link;
          return reply(res, { environments: listed ? [record] : [] });
        }
        if (req.method === "POST" && req.url === "/v1/client/dpop-token") {
          const input = decodeTokenRequest(await body(req));
          assert.equal(input.resource, issuer);
          assert.equal(await readClerkIdentity(input.subject_token), owner);
          const jkt = authenticatedProof(req);
          const token = await runner.runPromise(
            Effect.gen(function* () {
              const tokens = yield* Tokens.RelayTokens;
              const scopes = tokens.resolveDpopAccessTokenScopes({
                clientId: input.client_id,
                scope: input.scope,
              });
              assert(scopes);
              const now = Math.floor(Date.now() / 1000);
              const access_token = yield* tokens.issueDpopAccessToken({
                userId: owner,
                proofKeyThumbprint: jkt,
                jti: randomUUID(),
                issuedAtEpochSeconds: now,
                expiresAtEpochSeconds: now + 1800,
                clientId: input.client_id,
                scopes,
              });
              return {
                access_token,
                issued_token_type: Relay.RelayAccessTokenType,
                token_type: "DPoP",
                expires_in: 1800,
                scope: scopes.join(" "),
              };
            }),
          );
          tokenExchanges++;
          return reply(res, token);
        }
        const status = req.url === `/v1/environments/${host.environmentId}/status`;
        const connect = req.url === `/v1/environments/${host.environmentId}/connect`;
        if (req.method !== "POST" || (!status && !connect)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const accessToken = req.headers.authorization?.replace(/^DPoP /, "");
        const claims = await runner.runPromise(
          Effect.flatMap(Tokens.RelayTokens, (tokens) =>
            tokens.verifyDpopAccessToken({ token: accessToken }),
          ),
        );
        assert(claims && claims.sub === owner);
        assert(
          claims.scope.includes(
            status ? Relay.RelayEnvironmentStatusScope : Relay.RelayEnvironmentConnectScope,
          ),
        );
        const jkt = authenticatedProof(req, accessToken, claims.cnf.jkt);
        if (status) {
          statuses++;
          return reply(
            res,
            await runner.runPromise(
              Effect.flatMap(Connector.EnvironmentConnector, (connector) =>
                connector.status({ userId: owner, environmentId: host.environmentId }),
              ),
            ),
          );
        }
        const input = decodeConnectRequest(await body(req));
        assert.equal(input.clientProofKeyThumbprint ?? input.clientKeyThumbprint, jkt);
        grants++;
        return reply(
          res,
          await runner.runPromise(
            Effect.flatMap(Connector.EnvironmentConnector, (connector) =>
              connector.connect({
                userId: owner,
                environmentId: host.environmentId,
                clientProofKeyThumbprint: jkt,
              }),
            ),
          ),
        );
      })().catch((error) => {
        console.error(
          "controlled T3 request failed:",
          req.method,
          req.url,
          error?._tag ?? error?.name ?? "unknown",
        );
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "invalid_bearer" }));
      }),
  );
  retainServer(server);
  issuer = "https://127.0.0.1:" + (await listen(server));
  const config = Layer.succeed(Config.RelayConfiguration, {
    relayIssuer: issuer,
    apns: null,
    clerkSecretKey: Redacted.make("local-fixture-only"),
    clerkPublishableKey: "local-fixture-only",
    clerkJwtAudience: "t3-code-relay",
    apnsDeliveryJobSigningSecret: Redacted.make("local-fixture-only"),
    cloudMintPrivateKey: Redacted.make(minted.privateKey),
    cloudMintPublicKey: minted.publicKey,
    managedEndpointBaseDomain: "relay.test",
    managedEndpointNamespace: "controlled",
  });
  const storage = Layer.mergeAll(
    Layer.succeed(Links.EnvironmentLinks, {
      getForUser: ({ userId, environmentId }) =>
        Effect.succeed(userId === owner && environmentId === host.environmentId ? link : null),
    }),
    Layer.succeed(Allocations.ManagedEndpointAllocations, {
      get: ({ userId, environmentId }) =>
        Effect.succeed(
          userId === owner && environmentId === host.environmentId ? allocation : null,
        ),
    }),
  );
  runner = ManagedRuntime.make(
    Layer.mergeAll(Tokens.layer, Connector.layer).pipe(
      Layer.provideMerge(CloudMint.layer),
      Layer.provideMerge(Layer.mergeAll(config, storage, fetchLayer, EffectNodeCrypto.layer)),
    ),
  );
  cleanup.push(() => runner.dispose());
  const configured = await adminApi(host, "/api/connect/relay-config", "POST", {
    relayUrl: issuer,
    relayIssuer: issuer,
    cloudMintPublicKey: minted.publicKey,
    cloudUserId: owner,
    environmentCredential: randomBytes(32).toString("hex"),
    endpointRuntime: null,
  });
  assert(configured.ok);
  return {
    issuer,
    owner,
    clerkToken,
    hostname,
    endpoint,
    mappedFetch,
    fetchLayer,
    setActive: (value) => {
      active = value;
    },
    setListed: (value) => {
      listed = value;
    },
    metrics: () => ({ tokenExchanges, statuses, grants }),
  };
}
