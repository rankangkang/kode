import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { WebSocket } from "ws";
import { controlledT3 } from "./official.mjs";
import { makeP3Storage, provePersistentRestart } from "./p3.mjs";

const assert = NodeAssert.default;
const { randomBytes } = NodeCrypto;
const { writeFileSync } = NodeFS;
const { join } = NodePath;

export async function runMultiConnectPoc(f) {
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
  } = f;
  const withPersistence = process.argv[4] === "--p3";
  const withOfficial = !withPersistence && process.argv[4] !== "--p2-v1-only";
  const [hostA, hostB, directHost] = await Promise.all([
    createHost("p2-a"),
    createHost("p2-b"),
    createHost("p2-direct"),
  ]);
  await Promise.all([openAdmin(hostA), openAdmin(hostB), openAdmin(directHost)]);
  const officialHost = withOfficial
    ? await createHost("p2-t3", undefined, "controlled-host.relay.test")
    : null;
  if (officialHost) await openAdmin(officialHost);
  const official = officialHost
    ? await controlledT3(f, officialHost)
    : { issuer: "http://relay.invalid", hostname: "", mappedFetch: fetch };
  const collisionHost = await createHost("p2-id-collision", hostA.environmentId);
  await openAdmin(collisionHost);
  assert.equal(collisionHost.environmentId, hostA.environmentId);
  assert.notEqual(collisionHost.hostIdentity.keyId, hostA.hostIdentity.keyId);
  async function serviceFor(name, hosts) {
    const origin = "https://127.0.0.1:" + (await freePort());
    const issuer = "https://127.0.0.1:" + (await freePort());
    const path = join(root, name + "-config.json");
    writeFileSync(
      path,
      JSON.stringify({
        origin,
        issuer,
        redirectUri,
        accountsPath: accountFile,
        tlsCert: pem,
        tlsKey,
        schemaPath: join(repo, "docs/connect/experimental-v1.schema.json"),
        statePath: join(root, name + "-state.json"),
        approvedHostOrigins: hosts.map((h) => h.origin),
        introspectionSecret: randomBytes(32).toString("hex"),
        pageSize: 1,
      }),
      { mode: 0o600 },
    );
    const as = launchService("authorization-server.mjs", path, name + "-oauth");
    const service = launchService("service.mjs", path, name + "-connect");
    await Promise.all([as.ready, service.ready]);
    const descriptor = await run(Client.discoverKodeConnect(origin, "cli"));
    return { descriptor, service, path };
  }
  const [serviceA, serviceB] = await Promise.all([
    serviceFor("a", [hostA, directHost]),
    serviceFor("b", [hostB, collisionHost]),
  ]);
  const [aliceA, aliceB, aliceAlias, paired] = await Promise.all([
    login(serviceA.descriptor, "employee-a"),
    login(serviceB.descriptor, "employee-a"),
    login(serviceA.descriptor, "employee-a"),
    login(serviceA.descriptor, "employee-b"),
  ]);
  const [bindingA, bindingB, direct] = await Promise.all([
    bind(aliceA, hostA),
    bind(aliceB, hostB),
    directPair(paired, directHost),
  ]);
  await direct.socket.close();
  await Promise.all([bind(aliceA, directHost), bind(aliceB, collisionHost)]);
  assert.equal(aliceA.client.session.subject, aliceB.client.session.subject);
  assert.notEqual(aliceA.client.session.issuer, aliceB.client.session.issuer);
  assert.notEqual(aliceA.jkt, aliceB.jkt);
  note(
    "P2: two independently deployed reference Connect/AS instances, same subject, different issuer, origin and proof key; real bindings and independent pairing ready",
  );

  const [
    ManagedRuntime,
    Option,
    Ref,
    SubscriptionRef,
    Registry,
    Supervisor,
    Connection,
    Catalog,
    Model,
    Sources,
    ManagedRelay,
    Capabilities,
    Persistence,
    Storage,
    Profiles,
    Credentials,
    Tokens,
    Connect,
    Instances,
    Cache,
    Session,
    Wakeups,
    Connectivity,
  ] = await Promise.all([
    load("effect/ManagedRuntime"),
    load("effect/Option"),
    load("effect/Ref"),
    load("effect/SubscriptionRef"),
    ...[
      "connection/registry.ts",
      "connection/supervisor.ts",
      "connection/layer.ts",
      "connection/catalog.ts",
      "connection/model.ts",
      "platform/source.ts",
      "relay/managedRelay.ts",
      "platform/capabilities.ts",
      "platform/persistence.ts",
      "platform/storageDocument.ts",
      "connection/profileStore.ts",
      "connection/credentialStore.ts",
      "authorization/tokenStore.ts",
      "connect/runtime.ts",
      "connect/instances.ts",
      "connect/ephemeralCache.ts",
      "state/session.ts",
      "connection/wakeups.ts",
      "connection/connectivity.ts",
    ].map((file) => fromRepo("packages/client-runtime/src/" + file)),
  ]);
  let document = Storage.EMPTY_CONNECTION_CATALOG_DOCUMENT;
  const p3 = withPersistence
    ? await makeP3Storage({ root, Effect, fromRepo, load, Dpop, Model })
    : null;
  const directId = "p2-independent";
  const directTarget = new Model.BearerConnectionTarget({
    environmentId: directHost.environmentId,
    label: "Independent",
    connectionId: directId,
  });
  const directRegistration = new Catalog.BearerConnectionRegistration({
    target: directTarget,
    profile: new Catalog.BearerConnectionProfile({
      connectionId: directId,
      environmentId: directHost.environmentId,
      label: "Independent",
      ...directHost.endpoint,
    }),
    credential: new Catalog.DpopConnectionCredential({
      accessToken: direct.token.access_token,
      expiresAtEpochMs: Date.now() + direct.token.expires_in * 1000,
    }),
  });
  const keyIds = p3
    ? { a: await p3.importKey(aliceA.pair), b: await p3.importKey(aliceB.pair) }
    : null;
  const directKeyId = p3 ? await p3.importKey(paired.pair) : null;
  if (p3)
    p3.writeLegacy(
      p3.encodeLegacy(Storage.registerConnectionInCatalog(document, directRegistration)),
    );
  const reads = (read) =>
    p3
      ? p3.catalog.read.pipe(Effect.map((doc) => read(doc.connections)))
      : Effect.sync(() => read(document));
  const update = (write) =>
    p3
      ? p3.catalog
          .update((doc) => p3.Persisted.updateLegacyConnections(doc, write(doc.connections)))
          .pipe(Effect.asVoid)
      : Effect.sync(() => {
          document = write(document);
        });
  const find = (values, predicate) => Option.fromUndefinedOr(values.find(predicate));
  const replace = Storage.replaceCatalogValue;
  const remove = Storage.removeCatalogValue;
  const sockets = new Map();
  const opened = new Map();
  const maxOpen = new Map();
  const socketLayer = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const origin = new URL(url).origin;
    const parsed = new URL(url);
    const isOfficial = parsed.hostname === official.hostname;
    if (isOfficial) parsed.host = new URL(officialHost.origin).host;
    const socket = new WebSocket(parsed, {
      ca,
      followRedirects: false,
      ...(isOfficial ? { headers: { host: official.hostname } } : {}),
    });
    const set = sockets.get(origin) ?? new Set();
    sockets.set(origin, set);
    set.add(socket);
    opened.set(origin, (opened.get(origin) ?? 0) + 1);
    maxOpen.set(origin, Math.max(maxOpen.get(origin) ?? 0, set.size));
    socket.addEventListener("close", () => set.delete(socket));
    return socket;
  });
  let blockNextPage = false;
  let blockSessionA = false;
  let holdRecoveryPages;
  const requestCounts = new Map();
  let activeHealth = 0,
    maxHealth = 0;
  const trackedFetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const isA = url.origin === aliceA.service.discovery.serviceId;
    const isB = url.origin === aliceB.service.discovery.serviceId;
    if (isA && blockSessionA && url.pathname.endsWith("/session"))
      throw new TypeError("P3 controlled service session interruption after AS rotation");
    const page = (isA || isB) && url.pathname.endsWith("/environments");
    const isHealth = (isA || isB) && url.pathname.endsWith("/status");
    if (page && !url.searchParams.has("cursor")) {
      requestCounts.set(url.origin, (requestCounts.get(url.origin) ?? 0) + 1);
      const hold = holdRecoveryPages;
      if (hold) {
        hold.startedOrigins.add(url.origin);
        if (hold.startedOrigins.size === 2) hold.started.resolve();
        await hold.release.promise;
      }
    }
    if (isA && page && url.searchParams.has("cursor") && blockNextPage)
      throw new TypeError("Controlled next-page network interruption");
    if (isHealth) maxHealth = Math.max(maxHealth, ++activeHealth);
    try {
      return await official.mappedFetch(input, init);
    } finally {
      if (isHealth) activeHealth--;
    }
  };
  const trackedLayer = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, trackedFetch)),
  );
  const wakeups = await Effect.runPromise(SubscriptionRef.make("application-focused"));
  const officialIdentity = await Effect.runPromise(
    Ref.make(withOfficial ? Option.some({ accountId: official.owner }) : Option.none()),
  );
  const network = await Effect.runPromise(SubscriptionRef.make("online"));
  const legacyCache = Cache.makeEphemeralEnvironmentCache();
  const platform = Layer.mergeAll(
    socketLayer,
    ...(p3
      ? [
          Layer.succeed(p3.Persisted.ConnectCatalogStore, p3.catalog),
          Layer.succeed(p3.Keys.ConnectProofKeyStore, p3.keys),
        ]
      : []),
    Layer.succeed(Persistence.ConnectionTargetStore, {
      list: reads((d) => d.targets),
      listDisabled: reads((d) => d.disabledEnvironmentIds),
    }),
    Layer.succeed(Persistence.ConnectionRegistrationStore, {
      register: (reg, routes) => update((d) => Storage.registerConnectionInCatalog(d, reg, routes)),
      setRoutes: (id, routes) => update((d) => Storage.setRoutesInCatalog(d, id, routes)),
      remove: (id) => update((d) => Storage.removeConnectionFromCatalog(d, id)),
      setEnabled: (id, enabled) =>
        update((d) => Storage.setConnectionEnabledInCatalog(d, id, enabled)),
    }),
    Layer.succeed(Persistence.EnvironmentCacheStore, legacyCache.store),
    Layer.succeed(Profiles.ConnectionProfileStore, {
      get: (id) => reads((d) => find(d.profiles, (p) => p.connectionId === id)),
      put: (profile) =>
        update((d) => ({ ...d, profiles: replace(d.profiles, (p) => p.connectionId, profile) })),
      remove: (id) =>
        update((d) => ({ ...d, profiles: remove(d.profiles, (p) => p.connectionId, id) })),
    }),
    Layer.succeed(Credentials.ConnectionCredentialStore, {
      get: (id) =>
        reads((d) =>
          Option.map(
            find(d.credentials, (c) => c.connectionId === id),
            (c) => c.credential,
          ),
        ),
      put: (id, credential) =>
        update((d) => ({
          ...d,
          credentials: replace(d.credentials, (c) => c.connectionId, {
            connectionId: id,
            credential,
          }),
        })),
      remove: (id) =>
        update((d) => ({ ...d, credentials: remove(d.credentials, (c) => c.connectionId, id) })),
    }),
    Layer.succeed(Tokens.RemoteDpopAccessTokenStore, {
      get: (id) => reads((d) => find(d.remoteDpopTokens, (t) => t.environmentId === id)),
      put: (token) => update((d) => Storage.putRemoteDpopTokenInCatalog(d, token)),
      remove: (id) =>
        update((d) => ({
          ...d,
          remoteDpopTokens: remove(d.remoteDpopTokens, (t) => t.environmentId, id),
        })),
    }),
    Layer.succeed(Capabilities.ClientPresentation, { metadata: { deviceType: "desktop" } }),
    Layer.succeed(Capabilities.PrimaryEnvironmentAuth, { bearerToken: Effect.succeedNone }),
    Layer.succeed(Capabilities.CloudSession, {
      identity: Ref.get(officialIdentity),
      clerkToken: Ref.get(officialIdentity).pipe(
        Effect.flatMap((id) =>
          Option.isSome(id)
            ? Effect.succeed(official.clerkToken)
            : Effect.fail(
                new Model.ConnectionBlockedError({
                  reason: "authentication",
                  detail: "No official account configured",
                }),
              ),
        ),
      ),
    }),
    Layer.succeed(Capabilities.RelayDeviceIdentity, { deviceId: Effect.succeedNone }),
    Layer.succeed(Capabilities.SshEnvironmentGateway, {
      provision: () => Effect.die("Unexpected SSH provision"),
      prepare: () => Effect.die("Unexpected SSH prepare"),
      disconnect: () => Effect.void,
    }),
    Layer.succeed(Sources.PlatformConnectionSource, { registrations: Stream.never }),
    Connectivity.layer({
      status: SubscriptionRef.get(network),
      changes: SubscriptionRef.changes(network),
    }),
    Wakeups.layer({ changes: SubscriptionRef.changes(wakeups).pipe(Stream.drop(1)) }),
    ManagedRelay.layer({ relayUrl: official.issuer, clientId: "t3-web" }).pipe(
      Layer.provideMerge(
        Dpop.layerSigner({
          keyStore: "indexed-db",
          loadOrCreateKey: p3
            ? p3.keys.load(directKeyId).pipe(Effect.map(Option.getOrThrow))
            : Effect.succeed(paired.key),
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(Layer.mergeAll(EffectNodeCrypto.layer, trackedLayer)));
  let runtime = ManagedRuntime.make(Connection.layer.pipe(Layer.provideMerge(platform)));
  cleanup.push(() => runtime.dispose());
  const execute = async (effect) => {
    const result = await bounded(
      runtime.runPromise(Effect.result(effect)),
      45000,
      "shared runtime operation",
    );
    if (result._tag === "Failure") throw result.failure;
    return result.success;
  };
  let connect = await execute(Connect.ConnectRuntime);
  let registry = await execute(Registry.EnvironmentRegistry);
  let instances = await execute(Instances.KodeConnectInstances);
  const readers = new Map();
  const sessionInput = (id, auth) => ({
    instanceId: id,
    name: id,
    service: auth.service,
    platform: "cli",
    key: auth.key,
    readAccessToken: Effect.promise(() =>
      readers.has(id) ? readers.get(id)() : Promise.resolve(auth.token.access_token),
    ),
    endSession: Effect.tryPromise({
      try: () => logout(auth),
      catch: () =>
        new Model.ConnectionTransientError({
          reason: "remote-unavailable",
          detail: "Controlled OAuth logout failed",
        }),
    }),
  });
  const snapshots = () => execute(SubscriptionRef.get(connect.kodeConnect.state));
  const entries = () => execute(SubscriptionRef.get(registry.entries));
  const waitState = async (id, pred) => {
    try {
      return await execute(
        registry.stateChanges(id).pipe(Stream.filter(pred), Stream.take(1), Stream.runDrain),
      );
    } catch (error) {
      const state = await execute(registry.state(id));
      note(
        "wait-state diagnostic: " +
          id +
          " " +
          state.phase +
          " " +
          state.lastFailure?.reason +
          " " +
          state.lastFailure?.detail,
      );
      throw error;
    }
  };
  const probe = (id) =>
    execute(
      registry.run(
        id,
        Effect.gen(function* () {
          const supervisor = yield* Supervisor.EnvironmentSupervisor;
          const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
          const config = yield* session.client[Contracts.WS_METHODS.serverGetConfig]({});
          assert.equal(config.environment.environmentId, id);
          yield* session.client[Contracts.WS_METHODS.serverProbe]({});
          return session;
        }),
      ),
    );
  const prepared = (id) =>
    execute(
      registry.run(
        id,
        Effect.gen(function* () {
          const supervisor = yield* Supervisor.EnvironmentSupervisor;
          return Option.getOrThrow(yield* SubscriptionRef.get(supervisor.prepared));
        }),
      ),
    );
  const connectV1 = async (id, auth, host, binding, beforeApproval) => {
    assert.equal(
      await execute(
        connect.select({
          providerId: "kode-connect",
          instanceId: id,
          environmentId: host.environmentId,
        }),
      ),
      true,
    );
    await waitState(host.environmentId, (s) => s.lastFailure?.reason === "approval-pending");
    if (beforeApproval) await beforeApproval();
    const pending = await pendingLink(host, binding, auth.jkt);
    assert.equal(
      (
        await adminApi(host, "/api/auth/connect-devices/approve", "POST", {
          pairingLinkId: pending.id,
        })
      ).approved,
      true,
    );
    await execute(registry.retryNow(host.environmentId));
    await waitState(host.environmentId, (s) => s.phase === "connected");
    return await probe(host.environmentId);
  };
  const assertReady = async (id, old) =>
    assert.equal(await probe(id), old, "healthy socket must not be replaced");
  if (p3) {
    const loginInput = (id, auth) => ({
      instanceId: id,
      name: id,
      service: auth.service,
      platform: "cli",
      keyId: keyIds[id],
      accessToken: auth.token.access_token,
      refreshToken: auth.token.refresh_token,
    });
    await Promise.all([
      execute(connect.kodeConnect.completeLogin(loginInput("a", aliceA))),
      execute(connect.kodeConnect.completeLogin(loginInput("b", aliceB))),
    ]);
  } else {
    await Promise.all([
      execute(connect.kodeConnect.signIn(sessionInput("a", aliceA))),
      execute(connect.kodeConnect.signIn(sessionInput("b", aliceB))),
    ]);
  }
  const initial = await snapshots();
  const views = await execute(connect.snapshot());
  assert.equal(views.filter((i) => i.providerId === "kode-connect").length, 2);
  assert.equal(
    views.some((i) => i.providerId === "t3"),
    withOfficial,
  );
  assert.equal(initial.get("a").account.subject, initial.get("b").account.subject);
  assert.notEqual(initial.get("a").account.issuer, initial.get("b").account.issuer);
  assert.deepEqual(
    new Set(initial.get("a").environments.keys()),
    new Set([hostA.environmentId, directHost.environmentId]),
  );
  assert.deepEqual(
    new Set(initial.get("b").environments.keys()),
    new Set([hostB.environmentId, collisionHost.environmentId]),
  );
  assert.equal(initial.get("a").environments.get(hostA.environmentId).availability, "online");
  const [sessionA, sessionB] = await Promise.all([
    connectV1("a", aliceA, hostA, bindingA),
    connectV1("b", aliceB, hostB, bindingB),
  ]);
  if (!p3) await execute(registry.register(directRegistration));
  await waitState(directHost.environmentId, (s) => s.phase === "connected");
  const directSession = await probe(directHost.environmentId);
  if (p3) {
    const restart = async () => {
      await runtime.dispose();
      runtime = ManagedRuntime.make(Connection.layer.pipe(Layer.provideMerge(platform)));
      connect = await execute(Connect.ConnectRuntime);
      registry = await execute(Registry.EnvironmentRegistry);
      instances = await execute(Instances.KodeConnectInstances);
    };
    await provePersistentRestart({
      p3,
      execute,
      restart,
      snapshots,
      entries,
      waitState,
      probe,
      connect,
      registry,
      hostA,
      hostB,
      directHost,
      aliceA,
      aliceB,
      keyIds,
      directKeyId,
      Effect,
      SubscriptionRef,
      Stream,
      Storage,
      Model,
      Catalog,
      Option,
      note,
      assertFailure,
      getCurrent: () => ({ connect, registry, instances }),
      blockSessionA: (blocked) => {
        blockSessionA = blocked;
      },
      replaceAccountA: async () => {
        const replacement = await p3.importKey(aliceAlias.pair);
        await execute(
          connect.kodeConnect.completeLogin({
            instanceId: "a",
            name: "a",
            service: aliceAlias.service,
            platform: "cli",
            keyId: replacement,
            accessToken: aliceAlias.token.access_token,
            refreshToken: aliceAlias.token.refresh_token,
          }),
        );
        assert(!p3.hasKey(keyIds.a));
        assert(!(await entries()).has(hostA.environmentId));
        assert.equal(
          (await execute(p3.catalog.read)).instances.find((i) => i.instanceId === "a").account
            .keyId,
          replacement,
        );
        await connectV1("a", aliceAlias, hostA, bindingA);
        return replacement;
      },
    });
    return;
  }
  assert.equal(document.targets.length, 1);
  assert.equal(document.remoteDpopTokens.length, 0);
  const preparedA = await prepared(hostA.environmentId);
  const cachedA = await execute(
    registry.run(
      hostA.environmentId,
      Effect.gen(function* () {
        const cache = yield* Persistence.EnvironmentCacheStore;
        const config = yield* sessionA.initialConfig;
        yield* cache.saveServerConfig(hostA.environmentId, config);
        assert(Option.isSome(yield* cache.loadServerConfig(hostA.environmentId)));
        return { cache, config };
      }),
    ),
  );
  const [Reactivity, HttpClient, Remote] = await Promise.all([
    load("effect/reactivity"),
    load("effect/http/HttpClient"),
    fromRepo("packages/client-runtime/src/authorization/service.ts"),
  ]);
  const atomRuntime = Reactivity.Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(Registry.EnvironmentRegistry, registry),
      Layer.succeed(Instances.KodeConnectInstances, instances),
      Layer.succeed(HttpClient.HttpClient, await execute(HttpClient.HttpClient)),
      Layer.succeed(
        Remote.RemoteEnvironmentAuthorization,
        await execute(Remote.RemoteEnvironmentAuthorization),
      ),
      Layer.succeed(
        ManagedRelay.ManagedRelayDpopSigner,
        await execute(ManagedRelay.ManagedRelayDpopSigner),
      ),
    ),
  );
  const atomRegistry = Reactivity.AtomRegistry.make();
  cleanup.push(() => atomRegistry.dispose());
  const sessionAtoms = Session.createEnvironmentSessionAtoms(atomRuntime);
  const permissionState = sessionAtoms.sessionStateAtom(hostA.environmentId);
  const unmountPermission = atomRegistry.mount(permissionState);
  cleanup.push(unmountPermission);
  const initialPermission = await bounded(
    run(
      Reactivity.AtomRegistry.getResult(atomRegistry, permissionState, { suspendOnWaiting: true }),
    ),
  );
  assert(initialPermission.authenticated && initialPermission.sessionId);
  const preparedB = await prepared(hostB.environmentId);
  assert.notEqual(preparedA.httpAuthorization.accessToken, preparedB.httpAuthorization.accessToken);
  const checkHttp = async (p) => {
    const session = await execute(
      Session.fetchEnvironmentSessionState({ prepared: p, signer: Option.none() }),
    );
    assert(session.authenticated);
    assert(session.scopes.includes("orchestration:read"));
  };
  await Promise.all([checkHttp(preparedA), checkHttp(preparedB)]);
  await assertFailure(
    () =>
      execute(
        connect.select({
          providerId: "kode-connect",
          instanceId: "b",
          environmentId: hostA.environmentId,
        }),
      ),
    (e) => e._tag === "ConnectionBlockedError" && e.reason === "configuration",
    "different host key with equal environment ID",
  );
  await assertFailure(
    () =>
      execute(
        connect.select({
          providerId: "kode-connect",
          instanceId: "a",
          environmentId: directHost.environmentId,
        }),
      ),
    (e) => e._tag === "ConnectionBlockedError" && e.reason === "configuration",
    "legacy independent route has no comparable host key",
  );
  await assertReady(hostA.environmentId, sessionA);
  await assertReady(directHost.environmentId, directSession);
  blockNextPage = true;
  await execute(connect.kodeConnect.refresh("a"));
  assert.equal((await snapshots()).get("a").environments.size, 2);
  assert((await snapshots()).get("a").error);
  blockNextPage = false;
  await execute(connect.kodeConnect.refresh("a"));
  assert.equal((await snapshots()).get("a").error, undefined);
  assert(maxHealth <= 4);
  note(
    "P2: real equal-id/different-key host and unpinned legacy route were not merged; real two-page directories and a controlled second-page interruption preserved the complete snapshot; max concurrent health=" +
      maxHealth,
  );
  note(
    "P2: shared Registry/Resolver/Driver opened genuine approved RPC and HTTP sessions for A, B and independent DPoP; no V1 writes to legacy document",
  );

  await refresh(aliceA);
  await execute(connect.kodeConnect.refresh("a"));
  await assertReady(hostA.environmentId, sessionA);
  await assertReady(hostB.environmentId, sessionB);
  await stopChild(serviceA.service.child);
  await execute(connect.kodeConnect.refresh("a"));
  const failed = (await snapshots()).get("a");
  assert.equal(failed.environments.size, 2);
  assert(failed.error);
  await assertReady(hostA.environmentId, sessionA);
  await assertReady(hostB.environmentId, sessionB);
  await assertReady(directHost.environmentId, directSession);
  const restarted = launchService("service.mjs", serviceA.path, "a-connect-restart");
  await restarted.ready;
  await execute(connect.kodeConnect.refresh("a"));
  assert.equal((await snapshots()).get("a").error, undefined);
  await assertReady(hostA.environmentId, sessionA);
  note(
    "P2: OAuth refresh and real A service outage/restart retained directory and existing RPC sockets; B/direct stayed usable",
  );
  const beforeRecovery = new Map(requestCounts);
  holdRecoveryPages = {
    startedOrigins: new Set(),
    started: Promise.withResolvers(),
    release: Promise.withResolvers(),
  };
  const hold = holdRecoveryPages;
  await execute(SubscriptionRef.set(network, "offline"));
  await execute(
    SubscriptionRef.changes(registry.networkStatus).pipe(
      Stream.filter((s) => s === "offline"),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  await execute(SubscriptionRef.set(network, "online"));
  await bounded(hold.started.promise);
  for (const reason of [
    "application-active",
    "application-focused",
    "application-active-long",
    "application-focused",
  ])
    await execute(SubscriptionRef.set(wakeups, reason));
  holdRecoveryPages = undefined;
  hold.release.resolve();
  await execute(
    SubscriptionRef.changes(connect.kodeConnect.state).pipe(
      Stream.filter((state) => !state.get("a").refreshing && !state.get("b").refreshing),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  const recoveryCounts = [
    aliceA.service.discovery.serviceId,
    aliceB.service.discovery.serviceId,
  ].map((origin) => requestCounts.get(origin) - beforeRecovery.get(origin));
  assert(recoveryCounts.every((count) => count >= 1 && count <= 2));
  await assertReady(hostA.environmentId, sessionA);
  await assertReady(hostB.environmentId, sessionB);
  await assertReady(directHost.environmentId, directSession);
  note(
    "P2: offline/online + four foreground wakeups shared one recovery refresh per V1 instance, first-page requests incl. nonce retries=" +
      recoveryCounts.join("/") +
      "; all three sessions retained",
  );

  // A second source for the same verified host does not allocate another supervisor until selected.
  await execute(connect.kodeConnect.signIn(sessionInput("a-alias", aliceAlias)));
  assert.equal((await entries()).size, 3);
  await assertReady(hostA.environmentId, sessionA);
  const closedA = Promise.withResolvers();
  const oldSocket = [...sockets.get(hostA.endpoint.wsBaseUrl)][0];
  oldSocket.addEventListener("close", () => closedA.resolve(), { once: true });
  const selectedAlias = await connectV1("a-alias", aliceAlias, hostA, bindingA, async () => {
    assert.equal(atomRegistry.get(sessionAtoms.sessionStateValueAtom(hostA.environmentId)), null);
    await execute(cachedA.cache.saveServerConfig(hostA.environmentId, cachedA.config));
    assert(Option.isNone(await execute(cachedA.cache.loadServerConfig(hostA.environmentId))));
    const newCache = await execute(
      registry.run(
        hostA.environmentId,
        Effect.flatMap(Persistence.EnvironmentCacheStore, (cache) =>
          cache.loadServerConfig(hostA.environmentId),
        ),
      ),
    );
    assert(Option.isNone(newCache));
  });
  await bounded(closedA.promise, 10000, "explicit switch closes previous socket");
  assert.notEqual(selectedAlias, sessionA);
  await assertFailure(
    () => execute(instances.authorizeHttp(preparedA.target)),
    (e) => e._tag === "ConnectionBlockedError",
    "stale selected authority",
  );
  const aliasPrepared = await prepared(hostA.environmentId);
  assert.equal(aliasPrepared.target.source.instanceId, "a-alias");
  assert.notEqual(aliasPrepared.target.selectionId, preparedA.target.selectionId);
  await checkHttp(aliasPrepared);
  const aliasPermission = await bounded(
    run(
      Reactivity.AtomRegistry.getResult(atomRegistry, permissionState, { suspendOnWaiting: true }),
    ),
  );
  assert(
    aliasPermission.authenticated && aliasPermission.sessionId !== initialPermission.sessionId,
  );
  note(
    "P2: shared session/permission atom dropped prior authority while approval was pending and fetched the new session; old cache writes could not reappear",
  );
  await assertReady(hostB.environmentId, sessionB);
  note(
    "P2: same host through two separately authenticated V1 instances; explicit selection re-authorized, closed previous socket, stale prepared HTTP rejected",
  );

  const lateStarted = Promise.withResolvers(),
    late = Promise.withResolvers();
  readers.set("a-alias", () => {
    lateStarted.resolve();
    return late.promise;
  });
  const staleRefresh = runtime.runPromiseExit(connect.kodeConnect.refresh("a-alias"));
  await bounded(lateStarted.promise);
  const aliasSocket = [...sockets.get(hostA.endpoint.wsBaseUrl)][0];
  const aliasClosed = Promise.withResolvers();
  aliasSocket.addEventListener("close", () => aliasClosed.resolve(), { once: true });
  await execute(connect.kodeConnect.signOut("a-alias"));
  late.resolve(aliceAlias.token.access_token);
  await bounded(staleRefresh);
  await bounded(aliasClosed.promise);
  assert.equal((await snapshots()).get("a-alias").account, undefined);
  assert(!(await entries()).has(hostA.environmentId));
  await assertReady(hostB.environmentId, sessionB);
  await assertReady(directHost.environmentId, directSession);
  assert.equal((await snapshots()).get("a").environments.size, 2);
  assert.equal(maxOpen.get(hostA.endpoint.wsBaseUrl), 1);
  assert.equal(opened.get(hostB.endpoint.wsBaseUrl), 1);
  assert.equal(opened.get(directHost.endpoint.wsBaseUrl), 1);
  assert.equal(document.targets.length, 1);
  note(
    "P2: actual logout cancelled a delayed token read and closed only its selected socket; no silent fallback, B and independent RPC remained live; one socket per activated environment",
  );
  note("P2 V1 A+B shared runtime lifecycle checks passed");

  if (withOfficial) {
    await execute(connect.t3.refresh);
    note("controlled T3 discovery metrics: " + JSON.stringify(official.metrics()));
    assert.equal(
      (await execute(SubscriptionRef.get(connect.t3.state))).environments.get(
        officialHost.environmentId,
      ).availability,
      "online",
    );
    assert.equal(
      await execute(
        connect.select({ providerId: "t3", environmentId: officialHost.environmentId }),
      ),
      true,
    );
    await waitState(
      officialHost.environmentId,
      (state) => state.lastFailure?.reason === "approval-pending" || state.phase === "blocked",
    );
    const officialApprovalState = await execute(registry.state(officialHost.environmentId));
    if (officialApprovalState.phase === "blocked")
      throw new Error("T3 authorization blocked: " + officialApprovalState.lastFailure?.detail);
    const access = await run(
      Stream.runHead(
        officialHost.adminRpc.rpc.client[Contracts.WS_METHODS.subscribeAuthAccess]({}),
      ),
    );
    const approval = access.value.payload.pairingLinks.find(
      (link) =>
        link.subject === "cloud-connect" &&
        link.connectDeviceRequest?.verificationCode ===
          Contracts.connectDeviceVerificationCode(paired.jkt),
    );
    assert(approval, "waiting official approval must exist on the real host");
    assert.equal(
      (
        await adminApi(officialHost, "/api/auth/connect-devices/approve", "POST", {
          pairingLinkId: approval.id,
        })
      ).approved,
      true,
    );
    await execute(registry.retryNow(officialHost.environmentId));
    await waitState(officialHost.environmentId, (state) => state.phase === "connected");
    await probe(officialHost.environmentId);
    await assertReady(hostB.environmentId, sessionB);
    await assertReady(directHost.environmentId, directSession);
    let t3Prepared = await prepared(officialHost.environmentId);
    const t3State = await execute(
      Effect.gen(function* () {
        const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
        const remote = yield* Remote.RemoteEnvironmentAuthorization;
        return yield* Session.fetchEnvironmentSessionState({
          prepared: t3Prepared,
          signer: Option.some(signer),
          remoteAuthorization: Option.some(remote),
        });
      }),
    );
    assert(t3State.authenticated);
    assert(
      t3Prepared.target._tag === "RelayConnectionTarget" ||
        t3Prepared.target._tag === "BearerConnectionTarget",
    );
    assert(
      official.metrics().tokenExchanges > 0 &&
        official.metrics().grants > 0 &&
        official.metrics().statuses > 0,
    );
    note(
      "P2: T3 + V1 coexistence: actual ManagedRelayClient token exchange, real upstream RelayTokens/EnvironmentConnector signing/verification and real host CloudLink approval, HTTP/WS and protected RPC (controlled Clerk and Cloudflare infrastructure)",
    );
    await execute(connect.t3.setEnabled(false));
    assert(!(await execute(connect.t3.enabled)));
    assert(!(await entries()).has(officialHost.environmentId));
    await assertReady(hostB.environmentId, sessionB);
    await assertReady(directHost.environmentId, directSession);
    await execute(connect.t3.setEnabled(true));
    assert(await execute(connect.t3.enabled));
    assert.equal(
      await execute(
        connect.select({ providerId: "t3", environmentId: officialHost.environmentId }),
      ),
      true,
    );
    await waitState(officialHost.environmentId, (state) => state.phase === "connected");
    t3Prepared = await prepared(officialHost.environmentId);
    await probe(officialHost.environmentId);
    note(
      "P2: official adapter runtime disable/enable retired its old source and reopened only after explicit selection; V1/direct retained their sockets",
    );
    await execute(Ref.set(officialIdentity, Option.none()));
    await execute(registry.removeRelayEnvironments());
    await execute(
      Effect.flatMap(ManagedRelay.ManagedRelayClient, (client) => client.resetTokenCache),
    );
    await execute(SubscriptionRef.set(wakeups, "credentials-changed"));
    assert(!(await entries()).has(officialHost.environmentId));
    await assertReady(hostB.environmentId, sessionB);
    await assertReady(directHost.environmentId, directSession);
    assert.equal(document.remoteDpopTokens.length, 0);
    assert.equal(document.targets.length, 1);
    await assertFailure(
      () =>
        execute(
          Effect.gen(function* () {
            const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
            const remote = yield* Remote.RemoteEnvironmentAuthorization;
            return yield* Session.fetchEnvironmentSessionState({
              prepared: t3Prepared,
              signer: Option.some(signer),
              remoteAuthorization: Option.some(remote),
            });
          }),
        ),
      (e) => e._tag === "RemoteEnvironmentAuthFetchError",
      "old official prepared credential",
    );
    note("P2 T3 + V1 controlled coexistence and source-specific official logout checks passed");
    await execute(Ref.set(officialIdentity, Option.some({ accountId: official.owner })));
    await execute(connect.t3.refresh);
    assert.equal(
      await execute(
        connect.select({ providerId: "t3", environmentId: officialHost.environmentId }),
      ),
      true,
    );
    await waitState(officialHost.environmentId, (state) => state.phase === "connected");
    const officialAgain = await probe(officialHost.environmentId);
    official.setActive(false);
    await execute(connect.t3.refresh);
    assert(
      (await execute(SubscriptionRef.get(connect.t3.state))).environments.has(
        officialHost.environmentId,
      ),
    );
    await assertReady(officialHost.environmentId, officialAgain);
    official.setActive(true);
    official.setListed(false);
    await execute(connect.t3.refresh);
    await execute(
      SubscriptionRef.changes(registry.entries).pipe(
        Stream.filter((items) => !items.has(officialHost.environmentId)),
        Stream.take(1),
        Stream.runDrain,
      ),
    );
    await assertReady(hostB.environmentId, sessionB);
    await assertReady(directHost.environmentId, directSession);
    note(
      "P2: official outage retained its directory and live RPC; a subsequent complete empty snapshot removed only official access",
    );
  } else note("P2: V1 and independent DPoP worked with the official relay unconfigured");
  // An explicit new login to the same local instance is a different generation, even when the service is the same.
  await execute(
    connect.select({
      providerId: "kode-connect",
      instanceId: "a",
      environmentId: hostA.environmentId,
    }),
  );
  await waitState(hostA.environmentId, (state) => state.phase === "connected");
  await probe(hostA.environmentId);
  const alicePreparedAgain = await prepared(hostA.environmentId);
  const otherAccount = await login(aliceA.service, "employee-b");
  await execute(connect.kodeConnect.signIn(sessionInput("a", otherAccount)));
  assert.equal((await snapshots()).get("a").account.subject, "employee-b");
  assert.equal((await snapshots()).get("a").environments.size, 0);
  assert(!(await entries()).has(hostA.environmentId));
  await assertFailure(
    () => execute(instances.authorizeHttp(alicePreparedAgain.target)),
    (e) => e._tag === "ConnectionBlockedError",
    "old account/source rejected",
  );
  await assertReady(hostB.environmentId, sessionB);
  await assertReady(directHost.environmentId, directSession);
  // Complete directory reconciliation removes a registration only after the authoritative unlink.
  const unlinked = await f.api(aliceB, "/host-links/" + bindingB.bindingId, "DELETE");
  assert.equal(unlinked.state, "revoked");
  await execute(connect.kodeConnect.refresh("b"));
  await execute(
    SubscriptionRef.changes(registry.entries).pipe(
      Stream.filter((items) => !items.has(hostB.environmentId)),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  assert(!(await snapshots()).get("b").environments.has(hostB.environmentId));
  await assertReady(directHost.environmentId, directSession);
  await execute(connect.kodeConnect.setEnabled("a", false));
  assert.equal((await snapshots()).get("a").enabled, false);
  assert.equal((await snapshots()).get("a").account, undefined);
  await execute(connect.kodeConnect.setEnabled("a", true));
  assert.equal((await snapshots()).get("a").enabled, true);
  await execute(connect.kodeConnect.remove("b"));
  assert(!(await snapshots()).has("b"));
  await assertReady(directHost.environmentId, directSession);
  note(
    "P2: real account switch, authoritative list removal, disable/enable/remove cleared only their source; independent RPC remained live",
  );
}
