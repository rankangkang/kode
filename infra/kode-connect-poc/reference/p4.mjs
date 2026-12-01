import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeHttps from "node:https";
import * as NodeEvents from "node:events";
import { controlledT3 } from "./official.mjs";
import { makeP3Storage } from "./p3.mjs";

const assert = NodeAssert.default;
const { spawn } = NodeChildProcess;
const { randomBytes } = NodeCrypto;
const { existsSync, readFileSync, writeFileSync } = NodeFS;
const { extname, join, resolve } = NodePath;
const { createServer } = NodeHttps;
const { once } = NodeEvents;

export async function runP4(f) {
  const {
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
    Client,
    Dpop,
    cleanEnv,
    hostBin,
    retainServer,
    listen,
    Stream,
    RemoteAuth,
    Contracts,
    launchHost,
    approveAndExchange,
    openRpc,
    invalidAccess,
    rawExchange,
  } = f;
  const accounts = JSON.parse(readFileSync(accountFile, "utf8")).accounts;
  const hostA = await createHost("p4-a"),
    hostB = await createHost("p4-b");
  await Promise.all([openAdmin(hostA), openAdmin(hostB)]);
  const webOrigin = process.env.KODE_CONNECT_TEST_WEB_ORIGIN ?? hostA.origin;
  const hostedOrigin = "https://127.0.0.1:" + (await freePort());
  const webRedirect = webOrigin + "/connect-callback";
  const desktopRedirect = "http://127.0.0.1:49153/kode-connect/callback";
  const mobileRedirect = "com.cmkk.kode-connect-dev://oauth/callback";
  const allowedWebOrigins = [webOrigin, hostedOrigin, "t3code://app", "t3code-dev://app"];
  const publicClients = [
    {
      client_id: "kode-cli",
      application_type: "native",
      redirect_uris: [redirectUri, desktopRedirect],
    },
    { client_id: "kode-desktop", application_type: "native", redirect_uris: [desktopRedirect] },
    { client_id: "kode-mobile", application_type: "native", redirect_uris: [mobileRedirect] },
    {
      client_id: "kode-web",
      application_type: "web",
      redirect_uris: [webRedirect, hostedOrigin + "/connect-callback"],
    },
  ];
  async function serviceFor(name, host) {
    const hostname = name.endsWith("-b") ? "localhost" : "127.0.0.1";
    const origin = "https://" + hostname + ":" + (await freePort());
    const issuer = "https://" + hostname + ":" + (await freePort());
    const path = join(root, name + "-config.json");
    writeFileSync(
      path,
      JSON.stringify({
        origin,
        issuer,
        redirectUri,
        allowedWebOrigins,
        publicClients,
        clientIds: {
          cli: "kode-cli",
          desktop: "kode-desktop",
          mobile: "kode-mobile",
          web: "kode-web",
        },
        accountsPath: accountFile,
        tlsCert: pem,
        tlsKey,
        schemaPath: join(repo, "docs/connect/experimental-v1.schema.json"),
        statePath: join(root, name + "-state.json"),
        approvedHostOrigins: [host.origin],
        introspectionSecret: randomBytes(32).toString("hex"),
        browserLogin: true,
      }),
      { mode: 0o600 },
    );
    const as = launchService("authorization-server.mjs", path, name + "-oauth");
    const server = launchService("service.mjs", path, name + "-connect");
    await Promise.all([as.ready, server.ready]);
    return { origin, issuer, path, as, server, host };
  }
  const [a, b] = await Promise.all([
    serviceFor("p4-service-a", hostA),
    serviceFor("p4-service-b", hostB),
  ]);
  const navigate = async (
    authorizationUrl,
    service,
    employee = "employee-a",
    deliverLoopback = false,
  ) => {
    const cookies = new Map();
    let url = new URL(authorizationUrl);
    for (let hops = 0; hops < 25; hops++) {
      if (url.origin !== service.issuer) {
        if (deliverLoopback) assert.equal((await fetch(url, { redirect: "error" })).status, 200);
        return url.href;
      }
      const cookie = [...cookies.values()]
        .filter(({ path }) => url.pathname.startsWith(path))
        .map(({ value }) => value)
        .join("; ");
      const headers = cookie ? { cookie } : {};
      if (url.pathname.startsWith("/interaction/"))
        headers.authorization =
          "Basic " +
          Buffer.from(employee + ":" + accounts[employee].testPassword).toString("base64");
      const res = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      for (const entry of res.headers.getSetCookie()) {
        const [value, ...attrs] = entry.split(";").map((v) => v.trim());
        const path = attrs.find((part) => part.toLowerCase().startsWith("path="))?.slice(5) ?? "/";
        const key = value.split("=")[0] + ":" + path;
        if (attrs.some((part) => part.toLowerCase() === "max-age=0")) cookies.delete(key);
        else cookies.set(key, { value, path });
      }
      assert(
        [302, 303].includes(res.status),
        "OAuth navigation returned " + res.status + " on " + url.pathname,
      );
      url = new URL(res.headers.get("location"), url);
    }
    throw new Error("OAuth redirect limit");
  };
  const [Persistence, Model, Loopback, NativeSignature] = await Promise.all([
    fromRepo("packages/client-runtime/src/connect/persistentSessions.ts"),
    fromRepo("packages/client-runtime/src/connection/model.ts"),
    fromRepo("packages/shared/src/connectLoopback.ts"),
    fromRepo("packages/shared/src/ed25519Verification.ts"),
  ]);
  const p = await makeP3Storage({ root, Effect, fromRepo, load, Dpop, Model });
  const sessions = await run(Persistence.makePersistentConnectSessions(p.catalog, p.keys));
  const native = await run(
    Persistence.makePersistentConnectSessions(p.catalog, p.keys).pipe(
      Effect.provide(NativeSignature.layer),
    ),
  );
  const services = await Promise.all([
    run(sessions.discover(a.origin, "web")),
    run(sessions.discover(b.origin, "web")),
  ]);
  await run(
    sessions.configure({ instanceId: "web-a", name: "A", service: services[0], platform: "web" }),
  );
  await run(
    sessions.configure({ instanceId: "web-b", name: "B", service: services[1], platform: "web" }),
  );
  const [firstA, firstB] = await Promise.all([
    run(sessions.beginLogin({ instanceId: "web-a", ownerId: "tab-a", redirectUri: webRedirect })),
    run(
      sessions.beginLogin({
        instanceId: "web-b",
        ownerId: "tab-b",
        redirectUri: hostedOrigin + "/connect-callback",
      }),
    ),
  ]);
  const [replyA, replyB] = await Promise.all([
    navigate(firstA.authorizationUrl, a),
    navigate(firstB.authorizationUrl, b),
  ]);
  assert.notEqual(firstA.state, firstB.state);
  const pending = (await run(p.catalog.read)).pendingLogins;
  assert.notEqual(pending[0].keyId, pending[1].keyId);
  const denied = (e) => e._tag === "ConnectionBlockedError";
  await assertFailure(
    () => run(sessions.finishLogin({ ownerId: "tab-b", callbackUrl: replyA })),
    denied,
    "foreign tab",
  );
  const wrong = new URL(replyA);
  wrong.searchParams.set("iss", b.issuer);
  await assertFailure(
    () => run(sessions.finishLogin({ ownerId: "tab-a", callbackUrl: wrong.href })),
    denied,
    "wrong issuer",
  );
  await run(sessions.cancelPending((tx) => tx.state === firstA.state));
  await assertFailure(
    () => run(sessions.finishLogin({ ownerId: "tab-a", callbackUrl: replyA })),
    denied,
    "cancelled code",
  );
  assert.equal(p.hasKey(pending.find((tx) => tx.instanceId === "web-a").keyId), false);
  await run(sessions.finishLogin({ ownerId: "tab-b", callbackUrl: replyB }));
  const secondA = await run(
    sessions.beginLogin({ instanceId: "web-a", ownerId: "tab-a", redirectUri: webRedirect }),
  );
  const secondReply = await navigate(secondA.authorizationUrl, a);
  const reopened = await run(Persistence.makePersistentConnectSessions(p.catalog, p.keys));
  const outcomes = await Promise.allSettled([
    run(sessions.finishLogin({ ownerId: "tab-a", callbackUrl: secondReply })),
    run(reopened.finishLogin({ ownerId: "tab-a", callbackUrl: secondReply })),
  ]);
  assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
  const saved = await run(p.catalog.read);
  assert.equal(saved.pendingLogins.length, 0);
  assert.deepEqual(
    saved.instances.map((i) => i.account.subject),
    ["employee-a", "employee-a"],
  );
  assert.notEqual(saved.instances[0].account.issuer, saved.instances[1].account.issuer);
  assert.notEqual(saved.instances[0].account.keyId, saved.instances[1].account.keyId);
  await assertFailure(
    () => run(reopened.finishLogin({ ownerId: "tab-a", callbackUrl: secondReply })),
    denied,
    "replayed code",
  );
  note(
    "P4 actual Authorization Code + PKCE + DPoP, RFC9207: two parallel Web redirect origins, per-tab transaction isolation, wrong issuer/foreign owner/cancelled/replay refused; CAS race consumed once across reopened client; distinct real accounts and proof keys persisted.",
  );

  // Verify native callback format and actual Ed25519 proof layer with a real OAuth/host later;
  // this is a headless platform adapter test, not an iOS/Android device claim.
  const mobile = await run(native.discover(b.origin, "mobile"));
  await run(
    native.configure({
      instanceId: "mobile-b",
      name: "B mobile",
      service: mobile,
      platform: "mobile",
    }),
  );
  const nativeStart = await run(
    native.beginLogin({ instanceId: "mobile-b", ownerId: "mobile", redirectUri: mobileRedirect }),
  );
  const nativeReply = await navigate(nativeStart.authorizationUrl, b, "employee-b");
  assert(nativeReply.startsWith(mobileRedirect + "?"));
  await run(native.finishLogin({ ownerId: "mobile", callbackUrl: nativeReply }));
  note(
    "P4 native-format callback, real mobile OAuth public client and Ed25519 verification layer completed in isolated Node boundary (not actual native OS/browser).",
  );

  const desktop = await run(sessions.discover(a.origin, "desktop"));
  await run(
    sessions.configure({
      instanceId: "desktop-a",
      name: "A desktop",
      service: desktop,
      platform: "desktop",
    }),
  );
  const listener = await Loopback.reserveConnectLoopback();
  cleanup.push(listener.cancel);
  const desktopStart = await run(
    sessions.beginLogin({
      instanceId: "desktop-a",
      ownerId: "listener",
      redirectUri: listener.redirectUri,
    }),
  );
  const received = listener.receive(desktopStart.authorizationUrl, a.issuer, async () => true);
  await navigate(desktopStart.authorizationUrl, a, "employee-a", true);
  await run(sessions.finishLogin({ ownerId: "listener", callbackUrl: await received }));
  note(
    "P4 real loopback system browser callback receiver, actual registered desktop OAuth public client, service session established.",
  );

  // Use actual packaged CLI and real local admin credentials; no direct writes to host state.
  const cli = async (host, args, service, expectedSuccess = true) => {
    const child = spawn(process.execPath, [hostBin, "connect", ...args, "--base-dir", host.base], {
      cwd: repo,
      env: cleanEnv(join(root, "p4-cli-home")),
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanup.push(() => stopChild(child));
    let output = "",
      sent = false;
    const exited = once(child, "exit");
    let navigation;
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (service && !sent) {
        const match = /https:\/\/[^\s]+\?[^\s]+/.exec(output);
        if (match && output.includes("Waiting for sign-in")) {
          sent = true;
          navigation = navigate(match[0], service, "employee-a", true);
          navigation.catch(() => child.kill("SIGTERM"));
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    const [code] = await bounded(exited, 45_000, "CLI " + args[0]);
    if (navigation) await navigation;
    const safeOutput = output.replace(/https:\/\/[^\s]+\?[^\s]+/g, "<authorization URL omitted>");
    writeFileSync(
      join(root, args[0] + "-" + host.environmentId + "-" + Date.now() + ".log"),
      safeOutput,
      { mode: 0o600 },
    );
    if (expectedSuccess) assert.equal(code, 0, safeOutput);
    else assert.notEqual(code, 0, safeOutput);
    return safeOutput;
  };
  const linkFixtureHost = async (service, host, confirmed) => {
    await cli(
      host,
      [
        "link-v1",
        "--service",
        service.origin,
        "--service-key",
        confirmed.discovery.signingIdentity.keyId,
        "--endpoint",
        host.origin,
        "--label",
        "P4 " + host.environmentId,
        "--owner",
        "employee-a",
        "--headless",
      ],
      service,
    );
    assert.equal((await adminApi(host, "/api/kode-connect/v1/link")).link.state, "active");
    const status = JSON.parse(await cli(host, ["status-v1"]));
    assert.equal(status.link.binding.serviceId, service.origin);
  };
  await linkFixtureHost(a, hostA, services[0]);
  await linkFixtureHost(b, hostB, services[1]);
  note(
    "P4 actual packaged CLI linked two independent hosts with explicit service key/owner and forwarded loopback auth; live status and local host identity agreed.",
  );
  const snapshot = await run(p.catalog.read);
  const loginA = await run(
    sessions.restore(snapshot.instances.find((value) => value.instanceId === "web-a")),
  );
  const tokenA = await run(loginA.readAccessToken);
  const clientA = await run(
    Client.makeKodeConnectClient({ service: services[0], key: loginA.key, accessToken: tokenA }),
  );
  const entryA = (await run(clientA.list()))[0];
  await run(
    Client.confirmKodeConnectTarget(services[0], entryA).pipe(
      Effect.provide(NativeSignature.layer),
    ),
  );
  note(
    "P4 real Ed25519 signed host identity verified using the mobile-compatible layer over actual HTTPS.",
  );

  const corsAllowed = await fetch(a.origin + "/v1/session", {
    method: "OPTIONS",
    headers: {
      Origin: webOrigin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization,dpop",
    },
  });
  assert.equal(corsAllowed.status, 204);
  assert.equal(corsAllowed.headers.get("access-control-allow-origin"), webOrigin);
  assert.match(corsAllowed.headers.get("access-control-expose-headers"), /dpop-nonce/);
  const corsDenied = await fetch(a.origin + "/v1/session", {
    method: "OPTIONS",
    headers: { Origin: "https://unregistered.example", "Access-Control-Request-Method": "GET" },
  });
  assert.equal(corsDenied.status, 403);
  assert.equal(corsDenied.headers.get("access-control-allow-origin"), null);
  note(
    "P4 reference actual CORS preflight allows only configured client origin, exposes DPoP-Nonce; unregistered origin denied.",
  );

  if (process.argv[4] === "--p4-browser") {
    const conflictingHost = await createHost("p4-conflict", hostB.environmentId);
    await openAdmin(conflictingHost);
    assert.equal(conflictingHost.environmentId, hostB.environmentId);
    assert.notEqual(conflictingHost.hostIdentity.keyId, hostB.hostIdentity.keyId);
    const conflict = await serviceFor("p4-service-conflict", conflictingHost);
    await linkFixtureHost(
      conflict,
      conflictingHost,
      await run(sessions.discover(conflict.origin, "web")),
    );
    const unavailable = createServer(
      { key: readFileSync(tlsKey), cert: readFileSync(pem) },
      (_request, response) => response.destroy(),
    );
    retainServer(unavailable);
    const unavailableOrigin = "https://127.0.0.1:" + (await listen(unavailable));
    const dist = join(repo, "apps/web/dist");
    const staticServer = createServer(
      { key: readFileSync(tlsKey), cert: readFileSync(pem) },
      (req, res) => {
        const pathname = new URL(req.url, hostedOrigin).pathname;
        const file = resolve(dist, "." + pathname);
        if (!file.startsWith(dist + "/") && file !== dist) {
          res.writeHead(403).end();
          return;
        }
        const selected =
          pathname.startsWith("/assets/") && existsSync(file) ? file : join(dist, "index.html");
        const types = {
          ".js": "text/javascript",
          ".css": "text/css",
          ".html": "text/html",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        };
        res.writeHead(200, {
          "content-type": types[extname(selected)] ?? "application/octet-stream",
          "cache-control": "no-store",
        });
        res.end(readFileSync(selected));
      },
    );
    retainServer(staticServer);
    await new Promise((resolve) =>
      staticServer.listen(Number(new URL(hostedOrigin).port), "127.0.0.1", resolve),
    );
    const manifest = {
      root,
      pem,
      webOrigin,
      hostedOrigin,
      unavailableOrigin,
      accountsPath: accountFile,
      services: [a, b, conflict].map(({ origin, issuer, host }) => ({
        origin,
        issuer,
        endpoint: host.origin,
        label: "P4 " + host.environmentId,
        environmentId: host.environmentId,
        adminOrigin: host.local,
        adminToken: host.admin,
        hostBaseDir: host.base,
      })),
    };
    const path = process.env.KODE_CONNECT_TEST_MANIFEST;
    assert(path);
    writeFileSync(path, JSON.stringify(manifest), { mode: 0o600 });
    note("P4 browser fixture ready. Isolated manifest: " + path);
    await new Promise((resolve) => {
      process.once("SIGTERM", resolve);
      process.once("SIGINT", resolve);
    });
    return;
  }

  const oldLogin = { key: loginA.key, jkt: clientA.session.clientKeyThumbprint, client: clientA };
  const oldGrant = await run(clientA.grant(entryA));
  const oldExchange = await approveAndExchange(oldLogin, hostA, entryA, oldGrant);
  const oldSocket = await openRpc(
    hostA,
    await run(oldGrant.socketUrl(oldExchange.token.access_token)),
    "P4 old V1 source",
  );
  await cli(hostA, ["unlink-v1", "--headless", "--remote"], a);
  await bounded(oldSocket.closed, 5000, "V1 socket revoked on unlink");
  await invalidAccess(oldLogin, hostA, oldExchange.token.access_token);
  assert.equal((await adminApi(hostA, "/api/kode-connect/v1/link")).link.state, "revoked");
  await stopChild(b.server.child);
  await cli(hostB, ["unlink-v1"]);
  assert.equal((await adminApi(hostB, "/api/kode-connect/v1/link")).link.state, "revoked");
  const restarted = launchService("service.mjs", b.path, "p4-b-restart");
  await restarted.ready;
  await cli(hostB, ["unlink-v1", "--headless", "--remote"], b);
  assert.equal((await adminApi(hostB, "/api/kode-connect/v1/link")).link.state, "revoked");
  note(
    "P4 packaged CLI remote-confirmed unlink, offline local unlink and explicit remote reconciliation after actual service restart passed.",
  );
  const official = await controlledT3(f, hostA);
  assert.equal((await adminApi(hostA, "/api/kode-connect/v1/link")).officialBound, true);
  const blockedChallenge = await run(
    clientA.challengeLink({
      environmentId: hostA.environmentId,
      label: "P4 blocked bind",
      endpoint: hostA.endpoint,
      hostIdentity: hostA.hostIdentity,
    }),
  );
  await assertFailure(
    () => adminApi(hostA, "/api/kode-connect/v1/link", "POST", blockedChallenge),
    (error) => error.code === "binding_conflict",
    "V1 cannot replace active official binding",
  );
  await run(clientA.unlinkHost(blockedChallenge.binding));
  const [ManagedRelay, Relay] = await Promise.all([
    fromRepo("packages/client-runtime/src/relay/managedRelay.ts"),
    fromRepo("packages/contracts/src/relay.ts"),
  ]);
  const officialKey = await run(p.keys.create);
  const relay = await run(
    ManagedRelay.make({ relayUrl: official.issuer, clientId: "t3-web" }).pipe(
      Effect.provide(
        Dpop.layerSigner({
          keyStore: "indexed-db",
          loadOrCreateKey: Effect.succeed(officialKey.key),
        }),
      ),
      Effect.provide(official.fetchLayer),
    ),
  );
  const officialGrant = await run(
    relay.connectEnvironment({
      clerkToken: official.clerkToken,
      scopes: [Relay.RelayEnvironmentConnectScope],
      environmentId: hostA.environmentId,
    }),
  );
  const officialLogin = {
    key: officialKey.key,
    jkt: await run(Dpop.thumbprint(officialKey.key.publicJwk)),
  };
  await assertFailure(
    () => rawExchange(officialLogin, hostA, officialGrant.credential),
    (error) => error._tag === "EnvironmentConnectApprovalPendingError",
    "official host approval",
  );
  const access = await run(
    Stream.runHead(hostA.adminRpc.rpc.client[Contracts.WS_METHODS.subscribeAuthAccess]({})),
  );
  const request = access.value.payload.pairingLinks.find(
    (link) =>
      link.subject === "cloud-connect" &&
      link.connectDeviceRequest?.verificationCode ===
        Contracts.connectDeviceVerificationCode(officialLogin.jkt),
  );
  assert(request);
  assert(
    (
      await adminApi(hostA, "/api/auth/connect-devices/approve", "POST", {
        pairingLinkId: request.id,
      })
    ).approved,
  );
  const officialToken = await rawExchange(officialLogin, hostA, officialGrant.credential);
  const officialSocket = await openRpc(
    hostA,
    await run(
      RemoteAuth.resolveRemoteDpopWebSocketConnectionUrl({
        ...hostA.endpoint,
        accessToken: officialToken.access_token,
        timeoutMs: 5000,
        createProof: (params) =>
          Dpop.createProof({ ...params, key: officialKey.key }).pipe(
            Effect.provide(f.EffectNodeCrypto.layer),
          ),
      }),
    ),
    "P4 official source",
  );
  await adminApi(hostA, "/api/connect/unlink", "POST");
  assert.equal((await adminApi(hostA, "/api/kode-connect/v1/link")).officialBound, false);
  await cli(
    hostA,
    [
      "link-v1",
      "--service",
      a.origin,
      "--service-key",
      services[0].discovery.signingIdentity.keyId,
      "--endpoint",
      hostA.origin,
      "--label",
      "P4 rebound",
      "--owner",
      "employee-a",
      "--headless",
    ],
    a,
  );
  const rebound = await adminApi(hostA, "/api/kode-connect/v1/link");
  assert.equal(rebound.link.state, "active");
  assert.notEqual(rebound.link.binding.bindingId, entryA.bindingId);
  await bounded(officialSocket.closed, 5000, "official socket revoked by V1 rebind");
  await invalidAccess(officialLogin, hostA, officialToken.access_token);
  await invalidAccess(oldLogin, hostA, oldExchange.token.access_token);
  note(
    "P4 actual same-host V1 → controlled T3 → V1 switch: active official binding refuses V1; explicit unlink/rebind, old V1 and official HTTP/WSS authority rejected. Controlled T3 uses real upstream connector/token, not production Clerk/Cloudflare.",
  );

  const policy = join(root, "p4-policy.json");
  writeFileSync(
    policy,
    JSON.stringify({ schemaVersion: 1, organization: "P4 isolated", limits: { connect: false } }),
    { mode: 0o600 },
  );
  await hostA.adminRpc.close();
  await stopChild(hostA.child);
  Object.assign(hostA, await launchHost("p4-a-policy", hostA.base, hostA.port, policy));
  const policyState = JSON.parse(await cli(hostA, ["status-v1"]));
  assert.equal(policyState.host.connectAllowed, false);
  assert.equal(policyState.link.state, "revoked");
  await cli(hostA, ["unlink-v1"]);
  const refused = await cli(
    hostA,
    [
      "link-v1",
      "--service",
      a.origin,
      "--service-key",
      services[0].discovery.signingIdentity.keyId,
      "--endpoint",
      hostA.origin,
      "--label",
      "P4 refused",
      "--owner",
      "employee-a",
      "--headless",
    ],
    undefined,
    false,
  );
  assert(!refused.includes("Waiting for sign-in"));
  note(
    "P4 actual host restart under managed limits.connect=false: status preserves revoked binding, unlink remains available, new CLI link refused before OAuth.",
  );
}
