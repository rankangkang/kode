// Real isolated integration runner: two Kode hosts, TLS reverse proxies, an independent
// control plane and oidc-provider AS. Only the client side imports Kode runtime modules.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeTls from "node:tls";
import * as oauth from "oauth4webapi";
import { WebSocket } from "ws";

const assert = NodeAssert.default;
const { spawn, fork, execFileSync } = NodeChildProcess;
const { randomBytes, randomUUID } = NodeCrypto;
const { once } = NodeEvents;
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, chmodSync } = NodeFS;
const { createServer: httpServer, request: httpRequest } = NodeHttp;
const { createServer: httpsServer } = NodeHttps;
const { createServer: netServer, connect: netConnect } = NodeNet;
const { createRequire } = NodeModule;
const { tmpdir } = NodeOS;
const { join, resolve } = NodePath;
const { pathToFileURL, fileURLToPath } = NodeURL;
const { getCACertificates, setDefaultCACertificates } = NodeTls;

const repo = resolve(process.argv[2] ?? ".");
const root = mkdtempSync(join(tmpdir(), "kode-connect-p1-"));
chmodSync(root, 0o700);
const fixture = fileURLToPath(new URL(".", import.meta.url));
const hostBin = process.argv[3] ? resolve(process.argv[3]) : join(repo, "apps/server/src/bin.ts");
const req = createRequire(join(repo, "apps/server/package.json"));
const load = (name) => import(pathToFileURL(req.resolve(name)).href);
const fromRepo = (path) => import(pathToFileURL(join(repo, path)).href);
const [
  Effect,
  Layer,
  Scope,
  Exit,
  Stream,
  Socket,
  EffectNodeCrypto,
  FetchHttpClient,
  Contracts,
  Client,
  RemoteAuth,
  Dpop,
  RpcSession,
  Compatibility,
] = await Promise.all([
  load("effect/Effect"),
  load("effect/Layer"),
  load("effect/Scope"),
  load("effect/Exit"),
  load("effect/Stream"),
  load("effect/socket/Socket"),
  load("@effect/platform-node/NodeCrypto"),
  load("effect/http/FetchHttpClient"),
  fromRepo("packages/contracts/src/index.ts"),
  fromRepo("packages/client-runtime/src/connect/kodeConnect.ts"),
  fromRepo("packages/client-runtime/src/authorization/remote.ts"),
  fromRepo("packages/client-runtime/src/relay/dpopProof.ts"),
  fromRepo("packages/client-runtime/src/rpc/session.ts"),
  fromRepo("packages/client-runtime/src/connection/compatibility.ts"),
]);
const { WS_METHODS } = Contracts;
const cleanup = [];
const note = (message) => console.log(message);
function bounded(promise, ms = 15000, label = "operation") {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
async function run(effect, extraLayer = null, scope = null) {
  const layer = extraLayer
    ? Layer.mergeAll(EffectNodeCrypto.layer, FetchHttpClient.layer, extraLayer)
    : Layer.mergeAll(EffectNodeCrypto.layer, FetchHttpClient.layer);
  let program = Effect.provide(effect, layer);
  if (scope) program = Effect.provideService(program, Scope.Scope, scope);
  const result = await Effect.runPromise(Effect.result(program));
  if (result._tag === "Failure") throw result.failure;
  return result.success;
}
const assertFailure = async (promise, predicate, label) => {
  try {
    await promise();
  } catch (e) {
    assert(predicate(e), label + ": got " + (e._tag ?? e.code ?? e.name ?? "unknown failure"));
    return e;
  }
  throw new Error(label + ": unexpectedly succeeded");
};
const pem = join(root, "tls.pem"),
  tlsKey = join(root, "tls.key");
const opensslConfig = join(root, "openssl.cnf");
writeFileSync(
  opensslConfig,
  `[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=Kode Connect P1 isolated
[ext]
basicConstraints=critical,CA:TRUE
keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign
subjectAltName=DNS:localhost,IP:127.0.0.1
`,
);
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-config",
    opensslConfig,
    "-keyout",
    tlsKey,
    "-out",
    pem,
  ],
  { stdio: "ignore" },
);
const ca = readFileSync(pem, "utf8");
setDefaultCACertificates([...getCACertificates("default"), ca]);
const tls = { key: readFileSync(tlsKey), cert: ca };
const cleanEnv = (home) => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  TMPDIR: root,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local/share"),
  NODE_EXTRA_CA_CERTS: pem,
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_OTEL_SDK_DISABLED: "true",
  CI: "true",
  T3CODE_DEV_MANAGED_POLICY_PATH: join(root, "unconfigured-policy.json"),
});
const listen = (server) =>
  new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rej);
      res(server.address().port);
    });
  });
async function freePort() {
  const server = netServer();
  const port = await listen(server);
  await new Promise((r) => server.close(r));
  return port;
}
function retainServer(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  cleanup.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
}
function proxy(backendPort, virtualHost) {
  const state = { blockService: false, blockClient: false, clientIdentityRequests: 0 };
  const server = httpsServer(tls, (request, response) => {
    const command = request.url.startsWith("/api/kode-connect/v1/command");
    if (request.url === "/api/kode-connect/v1/identity") state.clientIdentityRequests++;
    if ((command && state.blockService) || (!command && state.blockClient)) {
      request.socket.destroy();
      return;
    }
    const upstream = httpRequest(
      {
        hostname: "127.0.0.1",
        port: backendPort,
        path: request.url,
        method: request.method,
        headers: {
          ...request.headers,
          ...(virtualHost ? { host: virtualHost } : {}),
          "x-forwarded-proto": "https",
        },
      },
      (result) => {
        response.writeHead(result.statusCode, result.headers);
        result.pipe(response);
      },
    );
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  });
  server.on("upgrade", (request, socket, head) => {
    if (state.blockClient) return socket.destroy();
    const upstream = netConnect({ host: "127.0.0.1", port: backendPort });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    upstream.once("connect", () => {
      const headers = Object.entries({
        ...request.headers,
        ...(virtualHost ? { host: virtualHost } : {}),
        "x-forwarded-proto": "https",
      }).flatMap(([key, value]) =>
        Array.isArray(value) ? value.map((v) => key + ": " + v) : [key + ": " + value],
      );
      upstream.write(
        request.method + " " + request.url + " HTTP/1.1\r\n" + headers.join("\r\n") + "\r\n\r\n",
      );
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });
  retainServer(server);
  return { server, state };
}
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await bounded(exited, 10000, "child shutdown").catch(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
}
function childLog(child, name) {
  const path = join(root, name + ".log");
  writeFileSync(path, "", { mode: 0o600 });
  child.stdout?.on("data", (chunk) => appendFileSync(path, chunk));
  child.stderr?.on("data", (chunk) => appendFileSync(path, chunk));
  cleanup.push(() => stopChild(child));
}
async function launchHost(name, base, port, policyPath) {
  const home = join(base, "home"),
    workspace = join(base, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const child = spawn(
    process.execPath,
    [
      hostBin,
      "serve",
      "--base-dir",
      base,
      "--mode",
      "web",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--no-browser",
      workspace,
    ],
    {
      cwd: repo,
      env: {
        ...cleanEnv(home),
        ...(policyPath ? { T3CODE_DEV_MANAGED_POLICY_PATH: policyPath } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  childLog(child, name);
  const startup = await bounded(
    new Promise((res, reject) => {
      let buf = "";
      const consume = (chunk) => {
        buf += chunk.toString();
        const match = /(?:^|\n)Token: (\S+)/.exec(buf);
        if (match) {
          child.stdout.off("data", consume);
          res(match[1]);
        }
      };
      child.stdout.on("data", consume);
      child.once("exit", (code) => reject(new Error(name + " exited before ready: " + code)));
    }),
    120000,
    name + " ready",
  );
  const local = "http://127.0.0.1:" + port;
  const admin = await run(
    RemoteAuth.bootstrapRemoteBearerSession({ httpBaseUrl: local, credential: startup }),
  );
  assert.equal(admin.token_type, "Bearer");
  return { child, local, admin: admin.access_token, base, port };
}
async function createHost(name, testEnvironmentId, virtualHost) {
  const base = join(root, name);
  if (testEnvironmentId !== undefined) {
    mkdirSync(join(base, "userdata"), { recursive: true });
    writeFileSync(join(base, "userdata", "environment-id"), testEnvironmentId);
  }
  const port = await freePort();
  const p = proxy(port, virtualHost),
    proxyPort = await listen(p.server);
  const backend = await launchHost(name, base, port);
  const origin = "https://127.0.0.1:" + proxyPort;
  return {
    ...backend,
    origin,
    endpoint: { httpBaseUrl: origin, wsBaseUrl: origin.replace("https:", "wss:") },
    fault: p.state,
  };
}
async function json(url, { method = "GET", token, body, dpop } = {}) {
  const response = await fetch(url, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(token ? { authorization: (dpop ? "DPoP " : "Bearer ") + token } : {}),
      ...(dpop ? { dpop } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(value.code ?? response.status), {
      code: value.code,
      status: response.status,
    });
  return value;
}
const adminApi = (host, path, method = "GET", body) =>
  json(host.local + path, { method, token: host.admin, body });
async function openRpc(host, socketUrl, label) {
  const scope = await Effect.runPromise(Scope.make());
  const closed = Promise.withResolvers();
  cleanup.push(() => Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => {}));
  const socketLayer = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const socket = new WebSocket(url, { ca, followRedirects: false });
    socket.addEventListener("close", (event) =>
      closed.resolve({ code: event.code, at: Date.now() }),
    );
    return socket;
  });
  const rpc = await run(
    Effect.gen(function* () {
      const factory = yield* RpcSession.make({});
      return yield* factory.connect({
        environmentId: host.environmentId,
        label,
        httpBaseUrl: host.origin,
        socketUrl: Compatibility.appendOrchestrationProtocol(socketUrl),
        httpAuthorization: null,
        target: {
          _tag: "PrimaryConnectionTarget",
          environmentId: host.environmentId,
          label,
          httpBaseUrl: host.origin,
          wsBaseUrl: host.endpoint.wsBaseUrl,
        },
      });
    }),
    socketLayer,
    scope,
  );
  await bounded(run(rpc.ready), 30000, label + " ready");
  return {
    rpc,
    closed: closed.promise,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
async function openAdmin(host) {
  const status = await adminApi(host, "/api/kode-connect/v1/link");
  host.environmentId = status.environmentId;
  host.hostIdentity = status.hostIdentity;
  const socketUrl = await run(
    RemoteAuth.resolveRemoteWebSocketConnectionUrl({
      httpBaseUrl: host.local,
      wsBaseUrl: host.local.replace("http:", "ws:"),
      bearerToken: host.admin,
    }),
  );
  const session = await openRpc(host, socketUrl, "admin");
  await run(
    session.rpc.client[WS_METHODS.serverUpdateSettings]({
      patch: { requireConnectDeviceApproval: true },
    }),
  );
  host.adminRpc = session;
  return session;
}
function launchService(file, configPath, name) {
  const home = join(root, name + "-home");
  mkdirSync(home);
  const child = fork(join(fixture, file), [configPath], {
    env: cleanEnv(home),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  childLog(child, name);
  const ready = bounded(
    new Promise((res, reject) => {
      child.on("message", (msg) => {
        if (msg.ready) res(msg.ready);
      });
      child.once("exit", (code) => reject(new Error(name + " exited before ready: " + code)));
    }),
    30000,
    name + " ready",
  );
  return { child, ready };
}

const callbacks = new Map();
const callbackServer = httpServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  const resolver = callbacks.get(url.searchParams.get("state"));
  response.writeHead(resolver ? 200 : 400, { "content-type": "text/plain" });
  response.end(resolver ? "P1 callback received" : "Unexpected callback");
  if (resolver) resolver(url.search);
});
retainServer(callbackServer);
const callbackPort = await listen(callbackServer);
const redirectUri = "http://127.0.0.1:" + callbackPort + "/callback";

const accountFile = join(root, "accounts.json");
const accountConfig = {
  leaseSeconds: 3595,
  accounts: {
    "employee-a": { enabled: true, testPassword: randomBytes(32).toString("hex") },
    "employee-b": { enabled: true, testPassword: randomBytes(32).toString("hex") },
  },
};
const saveAccounts = () =>
  writeFileSync(accountFile, JSON.stringify(accountConfig), { mode: 0o600 });
saveAccounts();

const oauthClient = { client_id: "kode-cli" };
let asNonceChallenges = 0;
async function nonceRetry(request, processResponse) {
  try {
    return await processResponse(await request());
  } catch (e) {
    if (!oauth.isDPoPNonceError(e)) throw e;
    asNonceChallenges++;
    return processResponse(await request());
  }
}
async function navigateAuthorization(url, issuer, state, employee) {
  const jar = new Map();
  const callback = Promise.withResolvers();
  callbacks.set(state, callback.resolve);
  try {
    for (let hops = 0; hops < 20; hops++) {
      if (url.origin === new URL(redirectUri).origin) {
        assert.equal(url.pathname, "/callback");
        assert.equal((await fetch(url, { redirect: "error" })).status, 200);
        return new URL(redirectUri + (await bounded(callback.promise, 5000, "OAuth callback")));
      }
      assert.equal(url.origin, issuer);
      const cookie = [...jar.values()]
        .filter(({ path }) => url.pathname.startsWith(path))
        .map(({ value }) => value)
        .join("; ");
      const headers = cookie ? { cookie } : {};
      if (url.pathname.startsWith("/interaction/"))
        headers.authorization =
          "Basic " +
          Buffer.from(employee + ":" + accountConfig.accounts[employee].testPassword).toString(
            "base64",
          );
      const res = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      for (const header of res.headers.getSetCookie()) {
        const [value, ...attributes] = header.split(";").map((part) => part.trim());
        const path =
          attributes.find((part) => part.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
        const key = value.split("=")[0] + ":" + path;
        if (attributes.some((part) => part.toLowerCase() === "max-age=0")) jar.delete(key);
        else jar.set(key, { value, path });
      }
      assert(
        [302, 303].includes(res.status),
        "AS navigation returned " + res.status + " at " + url.pathname,
      );
      url = new URL(res.headers.get("location"), url);
    }
    throw new Error("OAuth redirect limit");
  } finally {
    callbacks.delete(state);
  }
}
async function login(service, employee) {
  const { discovery, version } = service;
  const issuer = version.authentication.issuer,
    resource = discovery.serviceId;
  const metadata = await json(version.authentication.resourceMetadataUrl);
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.authorization_servers, [issuer]);
  const as = await oauth.processDiscoveryResponse(
    new URL(issuer),
    await oauth.discoveryRequest(new URL(issuer), { algorithm: "oauth2" }),
  );
  assert(as.authorization_response_iss_parameter_supported);
  for (const endpoint of [as.authorization_endpoint, as.token_endpoint, as.revocation_endpoint]) {
    assert.equal(new URL(endpoint).origin, new URL(issuer).origin);
  }
  assert(as.code_challenge_methods_supported.includes("S256"));
  assert(as.dpop_signing_alg_values_supported.includes("ES256"));
  const pair = await oauth.generateKeyPair(
    "ES256",
    process.argv[4] === "--p3" ? { extractable: true } : undefined,
  );
  const handle = oauth.DPoP(oauthClient, pair);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const key = {
    publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    sign: (data) =>
      Effect.tryPromise({
        try: async () =>
          new Uint8Array(
            await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, data),
          ),
        catch: (cause) => new Dpop.DpopProofError({ message: "P1 proof signing failed", cause }),
      }),
  };
  const state = oauth.generateRandomState(),
    verifier = oauth.generateRandomCodeVerifier(),
    oidcNonce = oauth.generateRandomNonce();
  const url = new URL(as.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: oauthClient.client_id,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: "openid offline_access environments:read environments:connect host-links:write",
    resource,
    state,
    nonce: oidcNonce,
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    dpop_jkt: await handle.calculateThumbprint(),
    prompt: "login consent",
  });
  const callback = await navigateAuthorization(url, issuer, state, employee);
  assert.equal(callback.searchParams.get("iss"), issuer);
  const params = oauth.validateAuthResponse(as, oauthClient, callback, state);
  const token = await nonceRetry(
    () =>
      oauth.authorizationCodeGrantRequest(
        as,
        oauthClient,
        oauth.None(),
        params,
        redirectUri,
        verifier,
        {
          DPoP: handle,
          additionalParameters: { resource },
        },
      ),
    (response) =>
      oauth.processAuthorizationCodeResponse(as, oauthClient, response, {
        expectedNonce: oidcNonce,
      }),
  );
  assert.equal(token.token_type, "dpop");
  assert(token.refresh_token, "AS did not issue a refresh token");
  const client = await run(
    Client.makeKodeConnectClient({ service, accessToken: token.access_token, key }),
  );
  assert.equal(client.session.subject, employee);
  assert.equal(client.session.clientKeyThumbprint, await handle.calculateThumbprint());
  return {
    service,
    as,
    handle,
    key,
    token,
    client,
    jkt: client.session.clientKeyThumbprint,
    ...(process.argv[4] === "--p3" ? { pair } : {}),
  };
}
async function refresh(login) {
  const token = await nonceRetry(
    () =>
      oauth.refreshTokenGrantRequest(
        login.as,
        oauthClient,
        oauth.None(),
        login.token.refresh_token,
        {
          DPoP: login.handle,
          additionalParameters: { resource: login.service.discovery.serviceId },
        },
      ),
    (response) => oauth.processRefreshTokenResponse(login.as, oauthClient, response),
  );
  assert.equal(token.token_type, "dpop");
  assert(token.refresh_token && token.refresh_token !== login.token.refresh_token);
  const client = await run(
    Client.makeKodeConnectClient({
      service: login.service,
      accessToken: token.access_token,
      key: login.key,
    }),
  );
  assert.equal(client.session.clientKeyThumbprint, login.jkt);
  login.token = token;
  login.client = client;
}
async function api(login, path, method = "GET", body) {
  const url = new URL(login.service.version.apiBaseUrl + path);
  const request = () =>
    oauth.protectedResourceRequest(
      login.token.access_token,
      method,
      url,
      body === undefined ? undefined : new Headers({ "content-type": "application/json" }),
      body === undefined ? undefined : JSON.stringify(body),
      { DPoP: login.handle },
    );
  let response;
  try {
    response = await request();
  } catch (error) {
    if (!oauth.isDPoPNonceError(error)) throw error;
    response = await request();
  }
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(value.code), { code: value.code, status: response.status });
  return value;
}
async function bind(login, host) {
  const registration = {
    environmentId: host.environmentId,
    label: "P1 host",
    hostIdentity: host.hostIdentity,
    endpoint: host.endpoint,
    transactionId: randomUUID(),
  };
  const challenge = await api(login, "/host-link-challenges", "POST", registration);
  const repeat = await api(login, "/host-link-challenges", "POST", registration);
  assert.equal(repeat.binding.bindingId, challenge.binding.bindingId);
  const proof = await adminApi(host, "/api/kode-connect/v1/link", "POST", challenge);
  const link = await api(login, "/host-links", "POST", {
    bindingId: challenge.binding.bindingId,
    proof: proof.proof,
  });
  assert.equal(link.state, "active");
  assert.equal((await adminApi(host, "/api/kode-connect/v1/link")).link.state, "active");
  return { ...registration, bindingId: link.binding.bindingId, status: "online" };
}
async function pendingLink(host, entry, jkt) {
  const event = await run(
    Stream.runHead(host.adminRpc.rpc.client[WS_METHODS.subscribeAuthAccess]({})),
  );
  assert.equal(event._tag, "Some");
  const snapshot = event.value;
  assert.equal(snapshot.type, "snapshot");
  const verificationCode = Contracts.connectDeviceVerificationCode(jkt);
  const link = snapshot.payload.pairingLinks.find(
    (item) =>
      item.subject === "kode-connect:" + entry.bindingId &&
      item.connectDeviceRequest?.verificationCode === verificationCode,
  );
  assert(link, "host access snapshot missing waiting approval");
  return link;
}
async function approveAndExchange(login, host, entry, grant) {
  await assertFailure(
    () => run(grant.exchange()),
    (e) =>
      e.code === "connect_approval_pending" || e._tag === "EnvironmentConnectApprovalPendingError",
    "device approval",
  );
  const link = await pendingLink(host, entry, login.jkt);
  assert.equal(
    (await adminApi(host, "/api/auth/connect-devices/approve", "POST", { pairingLinkId: link.id }))
      .approved,
    true,
  );
  const exchanged = await run(grant.exchange());
  assert.equal(exchanged.token.token_type, "DPoP");
  assert.deepEqual(
    exchanged.token.scope.split(" ").sort(),
    [...Contracts.AuthStandardClientScopes].sort(),
  );
  return exchanged;
}
async function managedRpc(host, grant, exchanged, label) {
  const url = await run(grant.socketUrl(exchanged.token.access_token));
  const session = await openRpc(host, url, label);
  const config = await run(session.rpc.client[WS_METHODS.serverGetConfig]({}));
  assert.equal(config.environment.environmentId, host.environmentId);
  await run(session.rpc.client[WS_METHODS.serverProbe]({}));
  return session;
}

const clientProof = (login, method, url, accessToken) =>
  run(
    Dpop.createProof({
      method,
      url,
      key: login.key,
      ...(accessToken ? { accessToken } : {}),
    }),
  );
async function hostHttp(login, host, path, accessToken, method = "GET") {
  const url = host.origin + path;
  return json(url, {
    method,
    token: accessToken,
    dpop: await clientProof(login, method, url, accessToken),
  });
}
async function rawExchange(login, host, credential, credentialType) {
  const dpopProof = await clientProof(login, "POST", host.origin + "/oauth/token");
  return run(
    RemoteAuth.exchangeRemoteDpopAccessToken({
      httpBaseUrl: host.origin,
      credential,
      dpopProof,
      ...(credentialType ? { credentialType } : {}),
    }),
  );
}
async function openVoiceSocket(login, host, accessToken) {
  const ticket = await hostHttp(
    login,
    host,
    "/api/auth/websocket-ticket/media",
    accessToken,
    "POST",
  );
  const url = new URL(Contracts.SPEECH_STREAM_PATH, host.endpoint.wsBaseUrl);
  url.searchParams.set("wsTicket", ticket.ticket);
  const socket = new WebSocket(url, { ca, followRedirects: false });
  const closed = once(socket, "close").then(([code]) => ({ code, at: Date.now() }));
  cleanup.push(() => socket.terminate());
  await bounded(once(socket, "open"), 5000, "media socket opened");
  return { closed };
}
async function directPair(login, host) {
  const pairing = await adminApi(host, "/api/auth/pairing-token", "POST", {
    label: "P1 independent pairing",
    scopes: ["orchestration:read"],
  });
  const token = await rawExchange(login, host, pairing.credential);
  const url = await run(
    RemoteAuth.resolveRemoteDpopWebSocketConnectionUrl({
      ...host.endpoint,
      accessToken: token.access_token,
      createProof: (params) =>
        Dpop.createProof({ ...params, key: login.key }).pipe(
          Effect.provide(EffectNodeCrypto.layer),
        ),
    }),
  );
  const socket = await openRpc(host, url, "independent direct pairing");
  await run(socket.rpc.client[WS_METHODS.serverProbe]({}));
  return { token, socket };
}
const revokeDevice = (operator, entry, jkt, revocationId = randomUUID()) =>
  api(operator, "/host-links/" + entry.bindingId + "/revocations", "POST", {
    revocationId,
    target: { kind: "device", clientKeyThumbprint: jkt },
  });
const invalidCredential = (e) => e._tag === "EnvironmentAuthInvalidError";
async function rejectedSocket(url) {
  const closed = Promise.withResolvers();
  const ws = new WebSocket(url, { ca, followRedirects: false });
  ws.once("unexpected-response", (_request, response) => {
    response.resume();
    ws.terminate();
    closed.resolve(response.statusCode);
  });
  ws.once("open", () => {
    ws.terminate();
    closed.reject(new Error("invalidated ticket opened a socket"));
  });
  ws.once("error", () => {});
  assert.equal(await bounded(closed.promise, 5000, "old ticket rejection"), 401);
}
async function invalidAccess(login, host, token, ticketUrl) {
  assert.equal((await hostHttp(login, host, "/api/auth/session", token)).authenticated, false);
  await assertFailure(
    () => hostHttp(login, host, "/api/auth/websocket-ticket/rpc", token, "POST"),
    (e) => e.status === 401,
    "revoked/expired access token cannot mint ticket",
  );
  if (ticketUrl) await rejectedSocket(ticketUrl);
}
async function denyPending(login, host, entry) {
  const grant = await run(login.client.grant(entry));
  await assertFailure(
    () => run(grant.exchange()),
    (e) => e.code === "connect_approval_pending",
    "pending before deny",
  );
  const link = await pendingLink(host, entry, login.jkt);
  assert.equal(
    (await adminApi(host, "/api/auth/pairing-links/revoke", "POST", { id: link.id })).revoked,
    true,
  );
  await assertFailure(
    () => rawExchange(login, host, grant.result.credential),
    invalidCredential,
    "rejected device bootstrap",
  );
  const retry = await run(login.client.grant(entry));
  assert(
    retry.result.credential === grant.result.credential,
    "denial must not create a fresh request",
  );
}
function waitMessage(child, matches, label) {
  return bounded(
    new Promise((resolve) => {
      const receive = (message) => {
        if (matches(message)) {
          child.off("message", receive);
          resolve(message);
        }
      };
      child.on("message", receive);
    }),
    30000,
    label,
  );
}
async function logout(login) {
  for (const [token, hint] of [
    [login.token.refresh_token, "refresh_token"],
    [login.token.access_token, "access_token"],
  ]) {
    await oauth.processRevocationResponse(
      await oauth.revocationRequest(login.as, oauthClient, oauth.None(), token, {
        additionalParameters: { token_type_hint: hint },
      }),
    );
  }
  await assertFailure(
    () =>
      run(
        Client.makeKodeConnectClient({
          service: login.service,
          accessToken: login.token.access_token,
          key: login.key,
        }),
      ),
    (e) => e.code === "invalid_token",
    "logout revoked Connect access token",
  );
  await assertFailure(
    () => refresh(login),
    (e) => e.error === "invalid_grant",
    "logout revoked refresh token",
  );
}

try {
  if (["--p4", "--p4-browser"].includes(process.argv[4])) {
    note("P4 isolated TLS root: " + root);
    const { runP4 } = await import("./p4.mjs");
    await runP4({
      root,
      repo,
      pem,
      tlsKey,
      redirectUri,
      accountFile,
      createHost,
      openAdmin,
      freePort,
      launchService,
      run,
      fromRepo,
      load,
      cleanup,
      bounded,
      stopChild,
      adminApi,
      assertFailure,
      note,
      Effect,
      Layer,
      Client,
      Dpop,
      cleanEnv,
      hostBin,
      retainServer,
      tls,
      listen,
      Stream,
      EffectNodeCrypto,
      FetchHttpClient,
      RemoteAuth,
      Contracts,
      launchHost,
      approveAndExchange,
      openRpc,
      invalidAccess,
      rawExchange,
    });
  } else if (["--p2", "--p2-v1-only", "--p3"].includes(process.argv[4])) {
    note("P2 isolated TLS root: " + root);
    const { runMultiConnectPoc } = await import("./p2.mjs");
    await runMultiConnectPoc({
      root,
      repo,
      pem,
      tlsKey,
      redirectUri,
      accountFile,
      createHost,
      openAdmin,
      freePort,
      launchService,
      login,
      bind,
      run,
      fromRepo,
      load,
      cleanup,
      bounded,
      stopChild,
      refresh,
      logout,
      pendingLink,
      adminApi,
      directPair,
      assertFailure,
      note,
      Effect,
      Layer,
      Stream,
      Socket,
      FetchHttpClient,
      EffectNodeCrypto,
      Client,
      Dpop,
      Contracts,
      ca,
      tls,
      listen,
      retainServer,
      api,
    });
  } else {
    note("P1 isolated TLS root: " + root);
    const [hostA, hostB] = await Promise.all([createHost("host-a"), createHost("host-b")]);
    await Promise.all([openAdmin(hostA), openAdmin(hostB)]);
    assert.notEqual(hostA.environmentId, hostB.environmentId);
    note("two real Kode hosts ready; local admin RPC succeeded");
    const serviceOrigin = "https://127.0.0.1:" + (await freePort()),
      issuer = "https://127.0.0.1:" + (await freePort());
    const configPath = join(root, "service-config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        origin: serviceOrigin,
        issuer,
        redirectUri,
        accountsPath: accountFile,
        tlsCert: pem,
        tlsKey,
        schemaPath: join(repo, "docs/connect/experimental-v1.schema.json"),
        statePath: join(root, "connect-state.json"),
        approvedHostOrigins: [hostA.origin, hostB.origin],
        introspectionSecret: randomBytes(32).toString("hex"),
        pageSize: 1,
      }),
      { mode: 0o600 },
    );
    const asProcess = launchService("authorization-server.mjs", configPath, "oauth");
    let serviceProcess = launchService("service.mjs", configPath, "connect");
    await Promise.all([asProcess.ready, serviceProcess.ready]);
    const service = await run(Client.discoverKodeConnect(serviceOrigin, "cli"));
    const [alice, bob] = await Promise.all([
      login(service, "employee-a"),
      login(service, "employee-b"),
    ]);
    assert.notEqual(alice.jkt, bob.jkt);
    await refresh(alice);
    assert(asNonceChallenges >= 2);
    note(
      "OAuth PKCE + issuer callback + RFC8707 resource + DPoP nonce + rotating refresh verified",
    );
    const entryA = await bind(alice, hostA),
      entryB = await bind(bob, hostB);
    assert.deepEqual(
      (await run(alice.client.list())).map((entry) => entry.bindingId),
      [entryA.bindingId],
    );
    assert.deepEqual(
      (await run(bob.client.list())).map((entry) => entry.bindingId),
      [entryB.bindingId],
    );
    assert.equal((await run(alice.client.status(entryA))).status, "online");
    assert.equal((await run(bob.client.status(entryB))).status, "online");
    for (const [client, other] of [
      [alice, entryB],
      [bob, entryA],
    ]) {
      await assertFailure(
        () => run(client.client.status(other)),
        (e) => e.code === "not_found",
        "cross-owner status",
      );
      await assertFailure(
        () => run(client.client.grant(other)),
        (e) => e.code === "not_found",
        "cross-owner connect",
      );
    }
    note("real host bind + signed activate + directory/status: both employees isolated");
    // Pin the host and service identities across real process restarts.
    const pinnedHost = hostA.hostIdentity.keyId,
      pinnedService = service.discovery.signingIdentity.keyId;
    await hostA.adminRpc.close();
    await stopChild(hostA.child);
    Object.assign(hostA, await launchHost("host-a-restart", hostA.base, hostA.port));
    await openAdmin(hostA);
    assert.equal(hostA.hostIdentity.keyId, pinnedHost);
    assert.equal(
      (await adminApi(hostA, "/api/kode-connect/v1/link")).link.binding.bindingId,
      entryA.bindingId,
    );
    await stopChild(serviceProcess.child);
    serviceProcess = launchService("service.mjs", configPath, "connect-restart");
    await serviceProcess.ready;
    assert.equal(
      (await run(Client.discoverKodeConnect(serviceOrigin, "cli"))).discovery.signingIdentity.keyId,
      pinnedService,
    );
    assert.equal((await run(alice.client.status(entryA))).status, "online");
    await assertFailure(
      () => run(alice.client.grant({ ...entryA, hostIdentity: hostB.hostIdentity })),
      (e) => e.code === "identity_conflict",
      "different host identity",
    );
    note(
      "real host/service restart preserves binding and signing identities; incorrect pinned host key refused",
    );
    const grantA = await run(alice.client.grant(entryA)),
      grantB = await run(bob.client.grant(entryB));
    const exchangedA = await approveAndExchange(alice, hostA, entryA, grantA);
    const exchangedB = await approveAndExchange(bob, hostB, entryB, grantB);
    const socketA = await managedRpc(hostA, grantA, exchangedA, "employee-a");
    const socketB = await managedRpc(hostB, grantB, exchangedB, "employee-b");
    note(
      "real host approval + environment DPoP exchange + scoped WSS server.getConfig/server.probe succeeded for both employees",
    );
    const independent = await directPair(alice, hostA);
    note("independent manual DPoP pairing with same key has its own read-only scope and live RPC");

    hostA.fault.blockService = true;
    assert.equal((await run(alice.client.status(entryA))).status, "offline");
    await assertFailure(
      () => run(alice.client.grant(entryA)),
      (e) => e.stage === "service" && e.code === "host_unreachable",
      "control plane to host unavailable",
    );
    await run(socketA.rpc.client[WS_METHODS.serverProbe]({}));
    hostA.fault.blockService = false;
    assert.equal((await run(alice.client.status(entryA))).status, "online");
    const clientLegGrant = await run(alice.client.grant(entryA));
    hostA.fault.blockClient = true;
    assert.equal((await run(alice.client.status(entryA))).status, "online");
    await assertFailure(
      () => run(clientLegGrant.exchange()),
      (e) => e.stage === "host" && e.code === "host_unreachable",
      "client to host unavailable",
    );
    hostA.fault.blockClient = false;
    note(
      "separate network legs: control-plane unavailable leaves existing RPC; client-only outage is not a Connect login failure",
    );

    const denied = await login(service, "employee-a");
    await denyPending(denied, hostA, entryA);
    await logout(denied);
    note("actual host rejection and OAuth logout/refresh revocation verified");

    const waiting = await login(service, "employee-a");
    const waitingGrant = await run(waiting.client.grant(entryA));
    await assertFailure(
      () => run(waitingGrant.exchange()),
      (e) => e.code === "connect_approval_pending",
      "pending before device revocation",
    );
    assert.equal((await revokeDevice(alice, entryA, waiting.jkt)).status, "confirmed");
    await assertFailure(
      () => rawExchange(waiting, hostA, waitingGrant.result.credential),
      invalidCredential,
      "revoked pending grant",
    );
    await assertFailure(
      () => run(waiting.client.grant(entryA)),
      (e) => e.code === "device_revoked",
      "revoked device cannot remint",
    );

    const ticketA = await run(grantA.socketUrl(exchangedA.token.access_token));
    const voiceA = await openVoiceSocket(alice, hostA, exchangedA.token.access_token);
    const revokeStarted = Date.now();
    const revokeA = await revokeDevice(alice, entryA, alice.jkt);
    assert.equal(revokeA.status, "confirmed");
    const [closedA, mediaClosed] = await Promise.all([
      bounded(socketA.closed, 60000, "active device socket revoked"),
      bounded(voiceA.closed, 5000, "active voice socket revoked"),
    ]);
    assert(mediaClosed.at - revokeStarted < 5000);
    note(
      "voice media socket closed on source revoke in " + (mediaClosed.at - revokeStarted) + " ms",
    );
    assert(closedA.at - revokeStarted < 60000);
    await invalidAccess(alice, hostA, exchangedA.token.access_token, ticketA);
    await assertFailure(
      () => rawExchange(alice, hostA, clientLegGrant.result.credential),
      invalidCredential,
      "revoked unspent bootstrap",
    );
    await assertFailure(
      () => run(alice.client.grant(entryA)),
      (e) => e.code === "device_revoked",
      "device blocked after revoke",
    );
    await run(independent.socket.rpc.client[WS_METHODS.serverProbe]({}));
    assert.equal(
      (await hostHttp(alice, hostA, "/api/auth/session", independent.token.access_token))
        .authenticated,
      true,
    );
    await run(socketB.rpc.client[WS_METHODS.serverProbe]({}));
    note(
      "device revocation confirmed + actual WS closed in " +
        (closedA.at - revokeStarted) +
        " ms; pending/bootstrap/HTTP/tickets denied; independent and employee-b RPC continue",
    );

    const offlineDevice = await login(service, "employee-a");
    accountConfig.leaseSeconds = 20;
    saveAccounts();
    const shortUnspent = await run(offlineDevice.client.grant(entryA));
    await assertFailure(
      () => run(shortUnspent.exchange()),
      (e) => e.code === "connect_approval_pending",
      "short pending grant",
    );
    const shortApproval = await pendingLink(hostA, entryA, offlineDevice.jkt);
    assert.equal(
      (
        await adminApi(hostA, "/api/auth/connect-devices/approve", "POST", {
          pairingLinkId: shortApproval.id,
        })
      ).approved,
      true,
    );
    const shortGrant = await run(offlineDevice.client.grant(entryA));
    const shortExchange = await run(shortGrant.exchange());
    const shortSocket = await managedRpc(hostA, shortGrant, shortExchange, "partition lease");
    const shortTicket = await run(shortGrant.socketUrl(shortExchange.token.access_token));
    await assertFailure(
      () =>
        rawExchange(
          offlineDevice,
          hostA,
          shortExchange.token.access_token,
          Contracts.AuthAccessTokenType,
        ),
      invalidCredential,
      "managed environment token cannot self-renew",
    );
    hostA.fault.blockService = true;
    const partitionAt = Date.now();
    const pendingRevoke = await revokeDevice(alice, entryA, offlineDevice.jkt);
    assert.equal(pendingRevoke.status, "pending");
    await run(shortSocket.rpc.client[WS_METHODS.serverProbe]({}));
    const expired = await bounded(shortSocket.closed, 30000, "partition lease socket expiry");
    const deadline = Date.parse(shortGrant.result.grantNotAfter);
    assert(expired.at >= deadline - 1000 && expired.at <= deadline + 5000);
    await invalidAccess(offlineDevice, hostA, shortExchange.token.access_token, shortTicket);
    await assertFailure(
      () => rawExchange(offlineDevice, hostA, shortUnspent.result.credential),
      invalidCredential,
      "unspent bootstrap expired during partition",
    );
    await assertFailure(
      () => run(offlineDevice.client.grant(entryA)),
      (e) => e.code === "device_revoked",
      "partition blocks new grants",
    );
    hostA.fault.blockService = false;
    assert.equal(
      (await revokeDevice(alice, entryA, offlineDevice.jkt, pendingRevoke.revocationId)).status,
      "confirmed",
    );
    await assertFailure(
      () => rawExchange(offlineDevice, hostA, shortUnspent.result.credential),
      invalidCredential,
      "partition unspent grant after confirmed revoke",
    );
    accountConfig.leaseSeconds = 3595;
    saveAccounts();
    note(
      "partition: revocation pending while host inaccessible; live socket expired at absolute deadline (remaining " +
        (deadline - partitionAt) +
        " ms, close delta " +
        (expired.at - deadline) +
        " ms); retry confirmed",
    );

    const unspentB = await run(bob.client.grant(entryB));
    const bobWaiting = await login(service, "employee-b");
    const pendingB = await run(bobWaiting.client.grant(entryB));
    await assertFailure(
      () => run(pendingB.exchange()),
      (e) => e.code === "connect_approval_pending",
      "disabled owner pending",
    );
    const oldTicketB = await run(grantB.socketUrl(exchangedB.token.access_token));
    const accountRevoked = waitMessage(
      serviceProcess.child,
      (message) =>
        message.event === "revocation" &&
        message.bindingId === entryB.bindingId &&
        message.targetKind === "account" &&
        message.status === "confirmed",
      "account disable confirmation",
    );
    const disableAt = Date.now();
    accountConfig.accounts["employee-b"].enabled = false;
    saveAccounts();
    await accountRevoked;
    const closedB = await bounded(socketB.closed, 60000, "account socket close");
    assert(closedB.at - disableAt < 60000);
    await assertFailure(
      () => run(bob.client.list()),
      (e) => e.code === "invalid_token",
      "disabled owner directory",
    );
    await assertFailure(
      () => refresh(bob),
      (e) => e.error === "invalid_grant",
      "disabled owner refresh",
    );
    await invalidAccess(bob, hostB, exchangedB.token.access_token, oldTicketB);
    await assertFailure(
      () => rawExchange(bob, hostB, unspentB.result.credential),
      invalidCredential,
      "disabled owner bootstrap",
    );
    await assertFailure(
      () => rawExchange(bobWaiting, hostB, pendingB.result.credential),
      invalidCredential,
      "disabled owner pending bootstrap",
    );
    await run(independent.socket.rpc.client[WS_METHODS.serverProbe]({}));
    note(
      "account disable confirmed; AS refresh, new directory, old bootstrap/token/ticket denied; socket closed in " +
        (closedB.at - disableAt) +
        " ms",
    );

    const secondEntry = await bind(alice, hostB);
    assert.notEqual(secondEntry.bindingId, entryB.bindingId);
    const firstPage = await api(alice, "/environments");
    assert(firstPage.nextCursor);
    assert.deepEqual(
      new Set((await run(alice.client.list())).map((item) => item.bindingId)),
      new Set([entryA.bindingId, secondEntry.bindingId]),
    );
    const anotherKey = await login(service, "employee-a");
    const nextPagePath = "/environments?cursor=" + encodeURIComponent(firstPage.nextCursor);
    await assertFailure(
      () => api(anotherKey, nextPagePath),
      (e) => e.status === 409 && e.code === "snapshot_expired",
      "directory cursor is bound to its originating key",
    );
    assert.equal((await api(alice, nextPagePath)).snapshotId, firstPage.snapshotId);
    await assertFailure(
      () => api(alice, nextPagePath),
      (e) => e.status === 409 && e.code === "snapshot_expired",
      "old directory cursor",
    );
    assert.equal(
      (await api(alice, "/host-links/" + secondEntry.bindingId, "DELETE")).state,
      "revoked",
    );
    note(
      "real multi-page directory after explicit host rebind; key-bound cursor and stale cursor rejected",
    );

    const unlinkDevice = await login(service, "employee-a");
    const unlinkGrant = await run(unlinkDevice.client.grant(entryA));
    const unlinkExchange = await approveAndExchange(unlinkDevice, hostA, entryA, unlinkGrant);
    const unlinkSocket = await managedRpc(
      hostA,
      unlinkGrant,
      unlinkExchange,
      "unlink active device",
    );
    const unlinkTicket = await run(unlinkGrant.socketUrl(unlinkExchange.token.access_token));
    const unlinkUnspent = await run(unlinkDevice.client.grant(entryA));
    const unlinkAt = Date.now();
    const unlink = await api(alice, "/host-links/" + entryA.bindingId, "DELETE");
    const unlinkedSocket = await bounded(unlinkSocket.closed, 60000, "unlink closes active WS");
    assert(unlinkedSocket.at - unlinkAt < 60000);
    await invalidAccess(unlinkDevice, hostA, unlinkExchange.token.access_token, unlinkTicket);
    await assertFailure(
      () => rawExchange(unlinkDevice, hostA, unlinkUnspent.result.credential),
      invalidCredential,
      "unlinked bootstrap",
    );
    assert.equal(unlink.state, "revoked");
    assert(unlink.revocations.some((r) => r.target.kind === "binding" && r.status === "confirmed"));
    assert.deepEqual(await run(alice.client.list()), []);
    const newEntry = await bind(offlineDevice, hostA);
    assert.notEqual(newEntry.bindingId, entryA.bindingId);
    assert.equal(newEntry.environmentId, entryA.environmentId);
    const newGrant = await run(offlineDevice.client.grant(newEntry));
    const newExchange = await approveAndExchange(offlineDevice, hostA, newEntry, newGrant);
    const newSocket = await managedRpc(hostA, newGrant, newExchange, "rebound");
    const delayed = await api(alice, "/host-links/" + entryA.bindingId + "/revocations", "POST", {
      revocationId: randomUUID(),
      target: { kind: "binding" },
    });
    assert.equal(delayed.status, "confirmed");
    await run(newSocket.rpc.client[WS_METHODS.serverProbe]({}));
    await run(independent.socket.rpc.client[WS_METHODS.serverProbe]({}));
    assert.equal(
      (await adminApi(hostA, "/api/kode-connect/v1/link")).link.binding.bindingId,
      newEntry.bindingId,
    );
    note(
      "unlink closed live WS in " +
        (unlinkedSocket.at - unlinkAt) +
        " ms; explicit new binding + late old-binding revocation leaves new managed and independent RPC live",
    );

    // Existing host admin access operations must preserve independent credentials with the same key.
    const sameKeyDirect = await directPair(offlineDevice, hostA);
    const directState = await hostHttp(
      offlineDevice,
      hostA,
      "/api/auth/session",
      sameKeyDirect.token.access_token,
    );
    assert.equal(
      (
        await adminApi(hostA, "/api/auth/clients/revoke", "POST", {
          sessionId: directState.sessionId,
        })
      ).revoked,
      true,
    );
    await bounded(sameKeyDirect.socket.closed, 5000, "local independent revocation");
    await run(newSocket.rpc.client[WS_METHODS.serverProbe]({}));
    const secondDirect = await directPair(offlineDevice, hostA);
    assert.equal(
      (
        await adminApi(hostA, "/api/auth/connect-devices/revoke", "POST", {
          proofKeyThumbprint: offlineDevice.jkt,
        })
      ).revoked,
      true,
    );
    await bounded(newSocket.closed, 5000, "local managed revocation");
    await run(secondDirect.socket.rpc.client[WS_METHODS.serverProbe]({}));
    const localPending = await run(offlineDevice.client.grant(newEntry));
    await assertFailure(
      () => run(localPending.exchange()),
      (e) => e.code === "connect_approval_pending",
      "local revocation requires new approval",
    );
    hostA.fault.blockService = true;
    const localUnlink = await adminApi(
      hostA,
      "/api/kode-connect/v1/link?bindingId=" + newEntry.bindingId,
      "DELETE",
    );
    assert.equal(localUnlink.link.state, "revoked");
    await assertFailure(
      () => rawExchange(offlineDevice, hostA, localPending.result.credential),
      invalidCredential,
      "offline host unlink revoked pending bootstrap",
    );
    await run(secondDirect.socket.rpc.client[WS_METHODS.serverProbe]({}));
    hostA.fault.blockService = false;
    await assertFailure(
      () => run(offlineDevice.client.status(newEntry)),
      (e) => e.code === "not_found",
      "service observes local unlink",
    );
    note(
      "host-local device/session revocation preserves other source; local unlink works with service unavailable",
    );

    // Load an administrator policy from a test-only file on a real host restart.
    const policyEntry = await bind(offlineDevice, hostA);
    const policyGrant = await run(offlineDevice.client.grant(policyEntry));
    const policyExchange = await approveAndExchange(offlineDevice, hostA, policyEntry, policyGrant);
    const policyUnspent = await run(offlineDevice.client.grant(policyEntry));
    const policyPath = join(root, "connect-disabled-policy.json");
    writeFileSync(
      policyPath,
      JSON.stringify({ schemaVersion: 1, organization: "P1 isolated", limits: { connect: false } }),
      { mode: 0o600 },
    );
    await hostA.adminRpc.close();
    await stopChild(hostA.child);
    Object.assign(hostA, await launchHost("host-a-policy", hostA.base, hostA.port, policyPath));
    const refused = await adminApi(hostA, "/api/kode-connect/v1/link");
    assert.equal(refused.link.state, "revoked");
    assert.equal(refused.hostIdentity.keyId, pinnedHost);
    await invalidAccess(offlineDevice, hostA, policyExchange.token.access_token);
    await assertFailure(
      () => rawExchange(offlineDevice, hostA, policyUnspent.result.credential),
      invalidCredential,
      "disabled managed policy revokes old bootstrap",
    );
    await assertFailure(
      () => run(offlineDevice.client.status(policyEntry)),
      (e) => e.code === "not_found",
      "policy restored binding refused",
    );
    const afterPolicyChallenge = await api(offlineDevice, "/host-link-challenges", "POST", {
      environmentId: hostA.environmentId,
      label: "policy refused",
      hostIdentity: hostA.hostIdentity,
      endpoint: hostA.endpoint,
      transactionId: randomUUID(),
    });
    await assertFailure(
      () => adminApi(hostA, "/api/kode-connect/v1/link", "POST", afterPolicyChallenge),
      (e) => e.code === "connect_disabled",
      "policy refuses new binding",
    );
    assert.equal(
      (
        await adminApi(
          hostA,
          "/api/kode-connect/v1/link?bindingId=" + policyEntry.bindingId,
          "DELETE",
        )
      ).link.state,
      "revoked",
    );
    assert.equal(
      (await hostHttp(alice, hostA, "/api/auth/session", independent.token.access_token))
        .authenticated,
      true,
    );
    const restoredDirectUrl = await run(
      RemoteAuth.resolveRemoteDpopWebSocketConnectionUrl({
        ...hostA.endpoint,
        accessToken: independent.token.access_token,
        createProof: (params) =>
          Dpop.createProof({ ...params, key: alice.key }).pipe(
            Effect.provide(EffectNodeCrypto.layer),
          ),
      }),
    );
    const restoredDirect = await openRpc(
      hostA,
      restoredDirectUrl,
      "direct pairing after managed policy",
    );
    await run(restoredDirect.rpc.client[WS_METHODS.serverProbe]({}));
    note(
      "real managed-policy restart: limits.connect=false revokes V1 restore/bootstrap and rejects new binding; state/unlink and independent pairing still work",
    );

    const metrics = waitMessage(
      serviceProcess.child,
      (msg) => typeof msg.nonceChallenges === "number",
      "service metrics",
    );
    serviceProcess.child.send("metrics");
    const result = await metrics;
    assert(result.nonceChallenges > 0);
    note(
      "nonce challenges: AS=" +
        asNonceChallenges +
        ", resource (after restart)=" +
        result.nonceChallenges,
    );
    note("P1 real HTTPS/WSS lifecycle checks passed");
  }
} catch (e) {
  console.error(
    process.argv[4]?.startsWith("--p4")
      ? "P4 failure:"
      : process.argv[4]?.startsWith("--p2")
        ? "P2 failure:"
        : "P1 failure:",
    e?._tag ?? e?.name,
    e?.code ?? "",
    e?.message ?? "unknown",
  );
  console.error("isolated logs:", root);
  process.exitCode = 1;
} finally {
  for (const dispose of cleanup.reverse()) await Promise.resolve(dispose()).catch(() => {});
}
