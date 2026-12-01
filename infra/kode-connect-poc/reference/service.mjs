// Independent experimental service. Only the public V1 spec/schema and standard libraries are used.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeTimersPromises from "node:timers/promises";
import Ajv2020 from "ajv/dist/2020.js";
import { SignJWT, jwtVerify, EmbeddedJWK, calculateJwkThumbprint } from "jose";

const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } =
  NodeCrypto;
const { readFileSync, writeFileSync, renameSync, existsSync } = NodeFS;
const { createServer } = NodeHttps;
const { setTimeout: delay } = NodeTimersPromises;

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { origin, issuer } = config;
const scopes = ["environments:read", "environments:connect", "host-links:write"];
const base = "/v1";
const hostPath = "/api/kode-connect/v1";
const schemaId = "urn:kode-connect:experimental-v1";
const ajv = new Ajv2020({ strict: false });
ajv.addSchema(JSON.parse(readFileSync(config.schemaPath, "utf8")), schemaId);
const schemas = new Map();
const seconds = () => Math.floor(Date.now() / 1000);
const iso = (s = Date.now()) => new Date(s).toISOString();
const sha = (value) => createHash("sha256").update(value).digest("base64url");
const audience = (id) => "urn:kode-connect:environment:" + encodeURIComponent(id);
const type = (name) => `kode-connect-${name}+jwt`;
const sorted = (x) =>
  Array.isArray(x)
    ? x.map(sorted)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, sorted(x[k])]),
        )
      : x;
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

class Problem extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code) => {
  throw new Problem(status, code);
};
const assert = (condition, status, code) => {
  if (!condition) fail(status, code);
};
function shape(name, value) {
  if (!schemas.has(name))
    schemas.set(name, ajv.compile({ $ref: `${schemaId}#/$defs/KodeConnect${name}` }));
  assert(schemas.get(name)(value), 400, "invalid_request");
  return value;
}
function loadState() {
  if (existsSync(config.statePath)) return JSON.parse(readFileSync(config.statePath, "utf8"));
  const { privateKey } = generateKeyPairSync("ed25519");
  return { signingKey: privateKey.export({ format: "pem", type: "pkcs8" }), links: [] };
}
let state = loadState();
function persist() {
  writeFileSync(config.statePath + ".tmp", JSON.stringify(state), { mode: 0o600 });
  renameSync(config.statePath + ".tmp", config.statePath);
}
persist();
const privateKey = createPrivateKey(state.signingKey);
function signingIdentity(key) {
  const publicKey = createPublicKey(key);
  assert(publicKey.asymmetricKeyType === "ed25519", 400, "identity_conflict");
  return {
    keyId: sha(publicKey.export({ format: "der", type: "spki" })),
    publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
  };
}
const serviceIdentity = signingIdentity(privateKey);
function validateIdentity(identity) {
  try {
    const key = createPublicKey(identity.publicKey);
    assert(
      key.asymmetricKeyType === "ed25519" &&
        sha(key.export({ format: "der", type: "spki" })) === identity.keyId,
      409,
      "identity_conflict",
    );
    return key;
  } catch {
    fail(409, "identity_conflict");
  }
}
function validateEndpoint(endpoint) {
  const parsed = new URL(endpoint.httpBaseUrl);
  assert(
    parsed.protocol === "https:" &&
      endpoint.httpBaseUrl === parsed.origin &&
      endpoint.wsBaseUrl === parsed.origin.replace("https:", "wss:") &&
      config.approvedHostOrigins.includes(parsed.origin),
    403,
    "environment_access_denied",
  );
}
async function sign(typ, binding, fields, ttl = 30, fixedJti = randomUUID()) {
  const iat = seconds();
  return new SignJWT({ binding, ...fields })
    .setProtectedHeader({ alg: "EdDSA", typ })
    .setIssuer(origin)
    .setAudience(audience(binding.environmentId))
    .setJti(fixedJti)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttl)
    .sign(privateKey);
}
async function hostProof(proof, binding, typ, schema, ttl = 30) {
  let payload;
  try {
    ({ payload } = await jwtVerify(proof, validateIdentity(binding.hostIdentity), {
      algorithms: ["EdDSA"],
      typ,
      issuer: audience(binding.environmentId),
      audience: origin,
      requiredClaims: ["iat", "exp", "jti"],
    }));
    shape(schema, payload);
  } catch {
    fail(409, "identity_conflict");
  }
  assert(
    payload.iat <= seconds() + 5 &&
      payload.exp > seconds() &&
      payload.exp > payload.iat &&
      payload.exp - payload.iat <= ttl &&
      same(payload.binding, binding),
    409,
    "identity_conflict",
  );
  return payload;
}
async function callHost(binding, operation, fields = {}) {
  validateEndpoint(binding.endpoint);
  const jti = randomUUID();
  const proof = await sign(type("host-command"), binding, { operation, ...fields }, 30, jti);
  let response;
  try {
    response = await fetch(binding.endpoint.httpBaseUrl + hostPath + "/command", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proof }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    fail(503, "host_unreachable");
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (
      response.status === 403 &&
      ["device_revoked", "environment_access_denied", "connect_disabled"].includes(error.code)
    ) {
      fail(403, error.code);
    }
    if (response.status === 409) fail(409, "identity_conflict");
    fail(503, "host_unreachable");
  }
  const envelope = shape("ProofEnvelope", await response.json());
  const receipt = await hostProof(envelope.proof, binding, type("host-receipt"), "HostReceipt");
  assert(receipt.requestId === jti && receipt.operation === operation, 409, "identity_conflict");
  return { receipt, proof: envelope.proof };
}

const nonces = new Map(),
  replay = new Map(),
  snapshots = new Map();
let nonceChallenges = 0;
function accounts() {
  return JSON.parse(readFileSync(config.accountsPath, "utf8"));
}
const enabled = (sub) => accounts().accounts[sub]?.enabled === true;
async function authenticate(req, url, neededScope) {
  const match = /^DPoP ([^\s]+)$/.exec(req.headers.authorization ?? "");
  assert(match && typeof req.headers.dpop === "string", 401, "invalid_token");
  const token = match[1];
  let claims;
  try {
    const r = await fetch(issuer + "/token/introspection", {
      method: "POST",
      headers: {
        authorization:
          "Basic " +
          Buffer.from(`connect-resource:${config.introspectionSecret}`).toString("base64"),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ token, token_type_hint: "access_token" }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) fail(503, "service_unavailable");
    claims = await r.json();
  } catch {
    fail(503, "service_unavailable");
  }
  assert(
    claims.active === true &&
      claims.iss === issuer &&
      claims.aud === origin &&
      Object.values(config.clientIds ?? { cli: "kode-cli" }).includes(claims.client_id) &&
      typeof claims.sub === "string" &&
      enabled(claims.sub) &&
      typeof claims.exp === "number" &&
      claims.exp > seconds() &&
      typeof claims.cnf?.jkt === "string" &&
      claims.token_type?.toLowerCase() === "dpop",
    401,
    "invalid_token",
  );
  let proof, header;
  try {
    ({ payload: proof, protectedHeader: header } = await jwtVerify(req.headers.dpop, EmbeddedJWK, {
      algorithms: ["ES256"],
      typ: "dpop+jwt",
      requiredClaims: ["iat", "jti", "htu", "htm", "ath"],
    }));
    assert(
      header.jwk?.kty === "EC" &&
        header.jwk.crv === "P-256" &&
        !("d" in header.jwk) &&
        (await calculateJwkThumbprint(header.jwk)) === claims.cnf.jkt &&
        Number.isInteger(proof.iat) &&
        Math.abs(seconds() - proof.iat) <= 60 &&
        typeof proof.jti === "string" &&
        proof.jti.length > 0 &&
        proof.htm === req.method &&
        proof.htu === origin + url.pathname &&
        proof.ath === sha(token),
      401,
      "invalid_dpop_proof",
    );
  } catch {
    fail(401, "invalid_dpop_proof");
  }
  for (const [key, expires] of replay) if (expires <= seconds()) replay.delete(key);
  for (const [key, value] of nonces) if (value.exp <= seconds()) nonces.delete(key);
  const jkt = claims.cnf.jkt;
  let nonce = nonces.get(jkt);
  if (!nonce) {
    nonce = { value: randomUUID(), exp: seconds() + 60 };
    nonces.set(jkt, nonce);
  }
  if (proof.nonce !== nonce.value) {
    nonceChallenges++;
    const error = new Problem(401, "use_dpop_nonce");
    error.nonce = nonce.value;
    throw error;
  }
  const key = jkt + ":" + proof.jti;
  assert(!replay.has(key), 401, "invalid_dpop_proof");
  replay.set(key, seconds() + 125);
  const granted = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
  assert(granted.includes(neededScope), 403, "insufficient_scope");
  return { owner: { issuer, subject: claims.sub }, jkt, scopes: granted, exp: claims.exp };
}

const ownerMatches = (record, session) => same(record.binding.owner, session.owner);
function ownedBinding(bindingId, session, environmentId) {
  const record = state.links.find((entry) => entry.binding.bindingId === bindingId);
  assert(
    record &&
      ownerMatches(record, session) &&
      (environmentId === undefined || record.binding.environmentId === environmentId),
    404,
    "not_found",
  );
  return record;
}
const linkState = (record) => ({
  binding: record.binding,
  state: record.state,
  revocations: record.revocations,
});
const entry = (record) => {
  const { environmentId, bindingId, label, endpoint, hostIdentity } = record.binding;
  return {
    environmentId,
    bindingId,
    label,
    endpoint,
    hostIdentity,
    status: record.status ?? "unknown",
  };
};
async function readBody(req, name) {
  let size = 0,
    chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= 65536, 400, "invalid_request");
    chunks.push(chunk);
  }
  try {
    return shape(name, JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    fail(400, "invalid_request");
  }
}
async function deliverRevocation(record, revocation) {
  try {
    const { receipt } = await callHost(record.binding, "revoke", {
      revocationId: revocation.revocationId,
      target: revocation.target,
    });
    assert(
      receipt.status === "confirmed" &&
        receipt.revocationId === revocation.revocationId &&
        same(receipt.target, revocation.target),
      409,
      "identity_conflict",
    );
    revocation.status = "confirmed";
    persist();
    process.send?.({
      event: "revocation",
      bindingId: record.binding.bindingId,
      targetKind: revocation.target.kind,
      status: "confirmed",
    });
  } catch {
    /* authoritative refusal remains committed; the next delivery retries */
  }
}
async function revoke(record, request) {
  let existing = record.revocations.find((item) => item.revocationId === request.revocationId);
  if (existing) assert(same(existing.target, request.target), 409, "binding_conflict");
  else {
    existing = { ...request, bindingId: record.binding.bindingId, status: "pending" };
    record.revocations.push(existing);
    if (request.target.kind !== "device") record.state = "revoked";
    persist();
  }
  if (existing.status === "pending") await deliverRevocation(record, existing);
  return existing;
}

async function route(req) {
  const url = new URL(req.url, origin);
  assert(url.origin === origin, 400, "invalid_request");
  const { pathname } = url;
  if (req.method === "GET" && pathname === "/.well-known/kode-connect") {
    return {
      protocol: "kode-connect",
      serviceId: origin,
      signingIdentity: serviceIdentity,
      versions: [
        {
          major: 1,
          apiBaseUrl: origin + base,
          authentication: {
            profile: "oauth2-pkce-dpop-v1",
            issuer,
            resourceMetadataUrl: origin + "/.well-known/oauth-protected-resource",
            clientIds: config.clientIds ?? { cli: "kode-cli" },
          },
          environmentAccessProfile: "kode-environment-dpop-v1",
          capabilities: [],
        },
      ],
    };
  }
  if (req.method === "GET" && pathname === "/.well-known/oauth-protected-resource") {
    return {
      resource: origin,
      authorization_servers: [issuer],
      scopes_supported: scopes,
      dpop_signing_alg_values_supported: ["ES256"],
    };
  }
  assert(pathname.startsWith(base + "/"), 404, "not_found");
  const path = pathname.slice(base.length);
  const scope = path.startsWith("/host-link")
    ? "host-links:write"
    : path.endsWith("/connect")
      ? "environments:connect"
      : "environments:read";
  const session = await authenticate(req, url, scope);
  if (req.method === "GET" && path === "/session")
    return {
      ...session.owner,
      serviceId: origin,
      clientKeyThumbprint: session.jkt,
      scopes: session.scopes,
      expiresAt: iso(session.exp * 1000),
    };
  if (req.method === "GET" && path === "/environments") {
    for (const [key, value] of snapshots) if (value.exp <= seconds()) snapshots.delete(key);
    const cursor = url.searchParams.get("cursor");
    let snap, index;
    if (cursor === null) {
      snap = {
        id: randomUUID(),
        owner: session.owner,
        jkt: session.jkt,
        exp: seconds() + 60,
        entries: state.links
          .filter((record) => record.state === "active" && ownerMatches(record, session))
          .map(entry),
      };
      index = 0;
    } else {
      const item = snapshots.get(cursor);
      assert(
        item && same(item.snap.owner, session.owner) && item.snap.jkt === session.jkt,
        409,
        "snapshot_expired",
      );
      ({ snap, index } = item);
      snapshots.delete(cursor);
    }
    const pageSize = Math.min(100, config.pageSize ?? 100);
    const environments = snap.entries.slice(index, index + pageSize);
    const nextCursor = index + pageSize < snap.entries.length ? randomUUID() : null;
    if (nextCursor) snapshots.set(nextCursor, { snap, index: index + pageSize, exp: snap.exp });
    return { snapshotId: snap.id, environments, nextCursor };
  }
  if (req.method === "POST" && path === "/host-link-challenges") {
    const { transactionId, ...registration } = await readBody(req, "LinkChallengeRequest");
    validateEndpoint(registration.endpoint);
    validateIdentity(registration.hostIdentity);
    const prior = state.links.find(
      (record) => record.transactionId === transactionId && ownerMatches(record, session),
    );
    if (prior) {
      assert(
        same(registration, prior.registration) &&
          prior.state !== "revoked" &&
          prior.challengeExp > seconds(),
        409,
        "binding_conflict",
      );
      return { binding: prior.binding, transactionId, challenge: prior.challenge };
    }
    assert(
      !state.links.some(
        (record) =>
          record.state !== "revoked" && record.binding.environmentId === registration.environmentId,
      ),
      409,
      "binding_conflict",
    );
    const binding = {
      ...registration,
      bindingId: randomUUID(),
      serviceId: origin,
      owner: session.owner,
      serviceIdentity,
    };
    const challengeId = randomUUID();
    const challenge = await sign(
      type("link-challenge"),
      binding,
      { transactionId },
      600,
      challengeId,
    );
    state.links.push({
      binding,
      registration,
      transactionId,
      challengeId,
      challenge,
      challengeExp: seconds() + 600,
      state: "pending",
      revocations: [],
    });
    persist();
    return { binding, transactionId, challenge };
  }
  if (req.method === "POST" && path === "/host-links") {
    const input = await readBody(req, "LinkCompletion");
    const record = ownedBinding(input.bindingId, session);
    assert(record.state !== "revoked", 409, "binding_conflict");
    if (record.state === "active") return linkState(record);
    assert(record.challengeExp > seconds(), 409, "binding_conflict");
    const claims = await hostProof(
      input.proof,
      record.binding,
      type("host-link"),
      "HostLinkClaims",
    );
    assert(claims.challengeId === record.challengeId, 409, "identity_conflict");
    const { receipt } = await callHost(record.binding, "activate");
    assert(receipt.state === "active", 409, "binding_conflict");
    record.state = "active";
    record.status = "online";
    persist();
    return linkState(record);
  }
  const linkMatch = /^\/host-links\/([^/]+)(\/revocations)?$/.exec(path);
  if (linkMatch) {
    const record = ownedBinding(decodeURIComponent(linkMatch[1]), session);
    if (req.method === "GET" && !linkMatch[2]) return linkState(record);
    if (req.method === "DELETE" && !linkMatch[2]) {
      const prior = record.revocations.find((item) => item.target.kind === "binding");
      await revoke(record, {
        revocationId: prior?.revocationId ?? randomUUID(),
        target: { kind: "binding" },
      });
      return linkState(record);
    }
    if (req.method === "POST" && linkMatch[2])
      return revoke(record, await readBody(req, "RevocationRequest"));
  }
  const match = /^\/environments\/([^/]+)\/(status|connect)$/.exec(path);
  if (match && req.method === "GET" && match[2] === "status") {
    const record = ownedBinding(
      url.searchParams.get("bindingId"),
      session,
      decodeURIComponent(match[1]),
    );
    assert(record.state === "active", 404, "not_found");
    try {
      const { receipt } = await callHost(record.binding, "health");
      if (receipt.state === "revoked") {
        record.state = "revoked";
        persist();
        fail(404, "not_found");
      }
      record.status = receipt.state === "active" ? "online" : "unknown";
    } catch (e) {
      if (!(e instanceof Problem) || e.status !== 503) throw e;
      record.status = "offline";
    }
    record.checkedAt = iso();
    persist();
    return { ...entry(record), checkedAt: record.checkedAt };
  }
  if (match && req.method === "POST" && match[2] === "connect") {
    const input = await readBody(req, "Request");
    const record = ownedBinding(input.bindingId, session, decodeURIComponent(match[1]));
    assert(record.state === "active", 404, "not_found");
    assert(enabled(session.owner.subject), 401, "invalid_token");
    assert(
      !record.revocations.some(
        ({ target }) => target.kind === "device" && target.clientKeyThumbprint === session.jkt,
      ),
      403,
      "device_revoked",
    );
    const grantNotAfter = iso((seconds() + Math.min(3595, accounts().leaseSeconds ?? 3595)) * 1000);
    const { receipt, proof } = await callHost(record.binding, "mint", {
      clientKeyThumbprint: session.jkt,
      nonce: input.nonce,
      grantNotAfter,
    });
    assert(
      receipt.clientKeyThumbprint === session.jkt &&
        receipt.nonce === input.nonce &&
        receipt.environmentId === record.binding.environmentId &&
        receipt.bindingId === record.binding.bindingId &&
        receipt.hostKeyId === record.binding.hostIdentity.keyId &&
        same(receipt.endpoint, record.binding.endpoint) &&
        Date.parse(receipt.expiresAt) > Date.now() &&
        Date.parse(receipt.grantNotAfter) <= Date.parse(grantNotAfter) &&
        Date.parse(receipt.expiresAt) <= Date.parse(receipt.grantNotAfter),
      409,
      "identity_conflict",
    );
    const { environmentId, bindingId, hostKeyId, endpoint, credential, expiresAt } = receipt;
    return {
      environmentId,
      bindingId,
      hostKeyId,
      endpoint,
      credential,
      expiresAt,
      grantNotAfter: receipt.grantNotAfter,
      hostProof: proof,
    };
  }
  fail(404, "not_found");
}

// Only the test deployment uses local account configuration; no employee-facing admin API.
let serial = Promise.resolve();
function exclusive(fn) {
  const result = serial.then(fn);
  serial = result.catch(() => {});
  return result;
}
let stopping = false;
const background = async () => {
  for (;;) {
    await delay(5000);
    if (stopping) break;
    await exclusive(async () => {
      for (const record of state.links) {
        if (record.state === "pending" && record.challengeExp <= seconds())
          await revoke(record, { revocationId: randomUUID(), target: { kind: "binding" } });
        if (record.state !== "revoked" && !enabled(record.binding.owner.subject)) {
          const prior = record.revocations.find((item) => item.target.kind === "account");
          await revoke(record, {
            revocationId: prior?.revocationId ?? randomUUID(),
            target: { kind: "account" },
          });
        }
        for (const item of record.revocations.filter((item) => item.status === "pending"))
          await deliverRevocation(record, item);
      }
    }).catch(() => {});
  }
};
void background();
const server = createServer(
  { key: readFileSync(config.tlsKey), cert: readFileSync(config.tlsCert) },
  (req, res) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin && requestOrigin !== origin) {
      if (!(config.allowedWebOrigins ?? []).includes(requestOrigin)) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("access-control-allow-origin", requestOrigin);
      res.setHeader("vary", "Origin");
      res.setHeader("access-control-expose-headers", "dpop-nonce, www-authenticate, retry-after");
      if (req.method === "OPTIONS") {
        res
          .writeHead(204, {
            "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
            "access-control-allow-headers": "authorization, dpop, content-type, traceparent, b3",
          })
          .end();
        return;
      }
    }
    void exclusive(() => route(req)).then(
      (value) => {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(value));
      },
      (error) => {
        const status = error instanceof Problem ? error.status : 503;
        const code = error instanceof Problem ? error.code : "service_unavailable";
        res.writeHead(status, {
          "content-type": "application/problem+json",
          "cache-control": "no-store",
          ...(status === 503 ? { "retry-after": "5" } : {}),
          ...(error.nonce
            ? { "dpop-nonce": error.nonce, "www-authenticate": 'DPoP error="use_dpop_nonce"' }
            : {}),
        });
        res.end(
          JSON.stringify({ type: "urn:kode-connect:problem:" + code, title: code, status, code }),
        );
      },
    );
  },
);
server.listen(Number(new URL(origin).port), "127.0.0.1", () =>
  process.send?.({ ready: "connect" }),
);
process.on("SIGTERM", () => {
  stopping = true;
  server.close(() => process.exit(0));
});
process.on("message", (message) => {
  if (message === "metrics") process.send?.({ nonceChallenges, links: state.links.map(linkState) });
});
