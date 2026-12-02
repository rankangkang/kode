import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
const assert = NodeAssert.default;

export async function makeP3Storage({ root, Effect, fromRepo, load, Dpop, Model }) {
  const [Persisted, Keys, Option, Schema] = await Promise.all([
    fromRepo("packages/client-runtime/src/connect/catalogStore.ts"),
    fromRepo("packages/client-runtime/src/connect/proofKeys.ts"),
    load("effect/Option"),
    load("effect/Schema"),
  ]);
  const directory = NodePath.join(root, "p3-client");
  NodeFS.mkdirSync(directory, { mode: 0o700 });
  const secret = NodeCrypto.randomBytes(32);
  const file = (name) => NodePath.join(directory, name);
  const read = (name) => {
    if (!NodeFS.existsSync(file(name))) return null;
    const bytes = NodeFS.readFileSync(file(name));
    const cipher = NodeCrypto.createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8");
  };
  const write = (name, value) => {
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", secret, iv);
    const bytes = Buffer.concat([
      iv,
      cipher.update(value, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const target = file(name),
      temporary = target + "." + NodeCrypto.randomUUID();
    NodeFS.writeFileSync(temporary, bytes, { mode: 0o600 });
    NodeFS.renameSync(temporary, target);
    assert.equal(read(name), value);
  };
  const err = () =>
    new Model.ConnectionTransientError({
      reason: "remote-unavailable",
      detail: "P3 isolated client storage failed",
    });
  const attempt = (f) => Effect.try({ try: f, catch: err });
  const catalog = Persisted.makeConnectCatalogStore(
    {
      read: attempt(() => ({
        raw: read("catalog-v2"),
        migrated: read("migration-marker") === "complete",
      })),
      readLegacy: attempt(() => read("catalog-v1")),
      compareAndSet: (expected, next) =>
        attempt(() => {
          if (
            read("catalog-v2") !== expected ||
            (expected === null && read("migration-marker") !== null)
          )
            return false;
          write("catalog-v2", next);
          return true;
        }),
      markMigrated: attempt(() => write("migration-marker", "complete")),
    },
    null,
  );
  const keyFile = (keyId) => "proof-" + keyId;
  const importKey = async (pair) => {
    const keyId = NodeCrypto.randomUUID();
    write(
      keyFile(keyId),
      JSON.stringify(await globalThis.crypto.subtle.exportKey("jwk", pair.privateKey)),
    );
    return keyId;
  };
  const loadKey = (keyId) =>
    Effect.tryPromise({
      try: async () => {
        const raw = read(keyFile(keyId));
        if (raw === null) return Option.none();
        const jwk = JSON.parse(raw);
        const privateKey = await globalThis.crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["sign"],
        );
        return Option.some({
          publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
          sign: (data) =>
            Effect.tryPromise({
              try: async () =>
                new Uint8Array(
                  await globalThis.crypto.subtle.sign(
                    { name: "ECDSA", hash: "SHA-256" },
                    privateKey,
                    data,
                  ),
                ),
              catch: () => new Dpop.DpopProofError({ message: "P3 proof signing failed" }),
            }),
        });
      },
      catch: err,
    });
  const keys = Keys.ConnectProofKeyStore.of({
    create: Effect.gen(function* () {
      const pair = yield* Effect.promise(() =>
        globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
          "sign",
          "verify",
        ]),
      );
      const keyId = yield* Effect.promise(() => importKey(pair));
      return { keyId, key: Option.getOrThrow(yield* loadKey(keyId)) };
    }),
    load: loadKey,
    remove: (keyId) => attempt(() => NodeFS.rmSync(file(keyFile(keyId)), { force: true })),
  });
  return {
    catalog,
    keys,
    Keys,
    Persisted,
    importKey,
    writeLegacy: (raw) => write("catalog-v1", raw),
    readLegacy: () => read("catalog-v1"),
    hasKey: (id) => NodeFS.existsSync(file(keyFile(id))),
    encodeLegacy: Schema.encodeSync(
      Schema.fromJsonString(
        (await fromRepo("packages/client-runtime/src/platform/storageDocument.ts"))
          .ConnectionCatalogDocument,
      ),
    ),
    readRaw: () => read("catalog-v2"),
  };
}

export async function provePersistentRestart(f) {
  const {
    p3,
    execute,
    restart,
    entries,
    waitState,
    probe,
    hostA,
    hostB,
    directHost,
    aliceA,
    aliceB,
    keyIds,
    directKeyId,
    SubscriptionRef,
    Stream,
    Storage,
    Model,
    Catalog,
    note,
    getCurrent,
    blockSessionA,
    replaceAccountA,
  } = f;
  const initial = await execute(p3.catalog.read);
  assert.equal(initial.schemaVersion, 2);
  assert.equal(initial.instances.filter((i) => i.account).length, 2);
  assert.equal(initial.selections.length, 2);
  assert.equal(initial.hostPins.length, 2);
  assert.equal(initial.connections.targets.length, 1);
  assert.equal(initial.connections.targets[0].environmentId, directHost.environmentId);
  assert(!p3.readRaw().includes('"selectionId"') && !p3.readRaw().includes('"generation"'));
  assert(p3.hasKey(keyIds.a) && p3.hasKey(keyIds.b) && p3.hasKey(directKeyId));
  await execute(getCurrent().connect.kodeConnect.discardProofKey(keyIds.a));
  assert(p3.hasKey(keyIds.a), "a late canceled login cannot discard a committed key");
  const original = await entries();
  const beforeA = initial.instances.find((i) => i.instanceId === "a").account.refreshToken;
  const beforeB = initial.instances.find((i) => i.instanceId === "b").account.refreshToken;
  // A downgraded writer can replace its v1 document, but it cannot alter v2 or revive a token.
  const old = Storage.EMPTY_CONNECTION_CATALOG_DOCUMENT;
  const stale = p3.encodeLegacy(
    Storage.registerConnectionInCatalog(
      old,
      new Catalog.RelayConnectionRegistration({
        target: new Model.RelayConnectionTarget({
          environmentId: hostA.environmentId,
          label: "stale legacy relay",
        }),
      }),
    ),
  );
  p3.writeLegacy(stale);

  async function waitSaved(id) {
    const { registry } = getCurrent();
    await execute(
      SubscriptionRef.changes(registry.entries).pipe(
        Stream.filter((current) => current.has(id)),
        Stream.take(1),
        Stream.runDrain,
      ),
    );
  }
  blockSessionA(true);
  await restart();
  await Promise.all([hostB, directHost].map((h) => waitSaved(h.environmentId)));
  await Promise.all(
    [hostB, directHost].map((h) => waitState(h.environmentId, (s) => s.phase === "connected")),
  );
  await execute(
    SubscriptionRef.changes(getCurrent().connect.kodeConnect.state).pipe(
      Stream.filter((states) => states.get("a")?.error?.reason === "relay-unavailable"),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  const interrupted = (await execute(p3.catalog.read)).instances.find(
    (i) => i.instanceId === "a",
  ).account;
  assert.notEqual(interrupted.refreshToken, beforeA);
  assert(!(await entries()).has(hostA.environmentId));
  assert.equal(
    (await execute(p3.catalog.read)).selections.filter((s) => s.source.instanceId === "a").length,
    1,
  );
  hostA.fault.blockService = true;
  const identityRequests = hostA.fault.clientIdentityRequests;
  blockSessionA(false);
  await execute(getCurrent().connect.kodeConnect.refresh("a"));
  const offline = await execute(SubscriptionRef.get(getCurrent().instances.state));
  assert.equal(offline.get("a").environments.get(hostA.environmentId).availability, "offline");
  await probe(hostB.environmentId);
  assert(!(await entries()).has(hostA.environmentId));
  assert((await execute(p3.catalog.read)).selections.some((s) => s.source.instanceId === "a"));
  assert.equal(hostA.fault.clientIdentityRequests, identityRequests);
  hostA.fault.blockService = false;
  await execute(getCurrent().connect.kodeConnect.refresh("a"));
  await waitSaved(hostA.environmentId);
  assert(hostA.fault.clientIdentityRequests > identityRequests);
  note(
    "P3: AS successfully rotated A's refresh while service session was interrupted; new refresh persisted before use, selection retained but no socket until fresh verification recovered; B/direct stayed connected",
  );
  await Promise.all([hostA, hostB, directHost].map((h) => waitSaved(h.environmentId)));
  await Promise.all(
    [hostA, hostB, directHost].map((h) =>
      waitState(h.environmentId, (s) => s.phase === "connected"),
    ),
  );
  await Promise.all([hostA, hostB, directHost].map((h) => probe(h.environmentId)));
  const restored = await execute(p3.catalog.read);
  const accountA = restored.instances.find((i) => i.instanceId === "a").account;
  const accountB = restored.instances.find((i) => i.instanceId === "b").account;
  assert.notEqual(accountA.refreshToken, beforeA);
  assert.notEqual(accountB.refreshToken, beforeB);
  assert.equal(accountA.proofKeyThumbprint, aliceA.jkt);
  assert.equal(accountB.proofKeyThumbprint, aliceB.jkt);
  assert.equal(accountA.keyId, keyIds.a);
  assert.equal(accountB.keyId, keyIds.b);
  assert.notEqual(
    (await entries()).get(hostA.environmentId).target.generation,
    original.get(hostA.environmentId).target.generation,
  );
  assert.equal(p3.readLegacy(), stale);
  assert.equal(restored.connections.targets[0].environmentId, directHost.environmentId);
  note(
    "P3: isolated encrypted disk catalog, real old writer namespace, two DPoP-bound OAuth refresh rotations after fresh runtime; A/B plus original direct pairing reopened real protected RPC with stable proof/host pins",
  );

  const current = getCurrent();
  await execute(current.registry.setEnabled(hostB.environmentId, false));
  assert.equal(
    (await execute(p3.catalog.read)).selections.find((s) => s.environmentId === hostB.environmentId)
      .enabled,
    false,
  );
  await restart();
  await Promise.all([hostA, hostB, directHost].map((h) => waitSaved(h.environmentId)));
  await Promise.all(
    [hostA, directHost].map((h) => waitState(h.environmentId, (s) => s.phase === "connected")),
  );
  const disabled = (await entries()).get(hostB.environmentId);
  assert.equal(disabled.enabled, false);
  await execute(getCurrent().registry.setEnabled(hostB.environmentId, true));
  await waitState(hostB.environmentId, (s) => s.phase === "connected");
  await probe(hostB.environmentId);
  const bRetained = await probe(hostB.environmentId),
    directRetained = await probe(directHost.environmentId);
  const replacementKey = await replaceAccountA();
  assert(p3.hasKey(replacementKey) && !p3.hasKey(keyIds.a));
  assert.equal(await probe(hostB.environmentId), bRetained);
  assert.equal(await probe(directHost.environmentId), directRetained);
  await execute(getCurrent().connect.kodeConnect.signOut("a"));
  assert(!p3.hasKey(replacementKey));
  note(
    "P3: real same-subject re-login with a new proof key retired the old account/selection, required new host approval, and removed only the replacement's key on logout",
  );
  const ended = await execute(p3.catalog.read);
  assert(!ended.instances.find((i) => i.instanceId === "a").account);
  assert(ended.instances.find((i) => i.instanceId === "b").account);
  assert(!ended.selections.some((s) => s.source.instanceId === "a"));
  assert(!p3.hasKey(keyIds.a) && p3.hasKey(keyIds.b) && p3.hasKey(directKeyId));
  const bBefore = await probe(hostB.environmentId);
  const directBefore = await probe(directHost.environmentId);
  assert.equal(await probe(hostB.environmentId), bBefore);
  assert.equal(await probe(directHost.environmentId), directBefore);
  await restart();
  await Promise.all([hostB, directHost].map((h) => waitSaved(h.environmentId)));
  await Promise.all(
    [hostB, directHost].map((h) => waitState(h.environmentId, (s) => s.phase === "connected")),
  );
  assert(!(await entries()).has(hostA.environmentId));
  assert(!(await execute(p3.catalog.read)).instances.find((i) => i.instanceId === "a").account);
  await Promise.all([hostB, directHost].map((h) => probe(h.environmentId)));
  note(
    "P3: per-environment disabled selection survived restart; explicit sign-out removed only A's refresh, proof key and selection; B/direct reconnected on another restart; stale legacy writer never restored A",
  );

  // Device key loss must not silently create a replacement identity.
  await execute(p3.keys.remove(keyIds.b));
  await restart();
  await waitSaved(directHost.environmentId);
  await waitState(directHost.environmentId, (s) => s.phase === "connected");
  await execute(
    SubscriptionRef.changes(getCurrent().connect.kodeConnect.state).pipe(
      Stream.filter((states) => states.get("b")?.error?.reason === "authentication"),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  assert(!(await entries()).has(hostB.environmentId));
  assert(!p3.hasKey(keyIds.b));
  await probe(directHost.environmentId);
  await execute(getCurrent().connect.kodeConnect.setEnabled("b", false));
  const final = await execute(p3.catalog.read);
  assert.equal(final.instances.find((i) => i.instanceId === "b").enabled, false);
  assert(!final.instances.find((i) => i.instanceId === "b").account);
  assert(!final.selections.some((s) => s.source.instanceId === "b"));
  await restart();
  await waitSaved(directHost.environmentId);
  await waitState(directHost.environmentId, (s) => s.phase === "connected");
  await execute(
    SubscriptionRef.changes(getCurrent().connect.kodeConnect.state).pipe(
      Stream.filter((states) => states.get("b")?.enabled === false),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
  assert(!(await entries()).has(hostB.environmentId));
  await probe(directHost.environmentId);
  note(
    "P3: missing proof key was blocked (not regenerated); disabled configuration and source-specific cleanup persisted across a further fresh launch; direct pairing kept working",
  );
}
