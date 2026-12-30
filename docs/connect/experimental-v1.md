# Kode Connect V1 — experimental profile (P1a)

This is the executable experiment for D0.2, not yet a stable or deployed standard.
The official T3 Connect protocol is unchanged. In direct mode ordinary
environment traffic goes straight to the host. The optional relayed profile
carries that traffic to the explicitly bound host and requires trusting the
service with its confidentiality; client proof keys remain on the client.

Wire shapes: [JSON Schema bundle](experimental-v1.schema.json) (draft 2020-12;
reference individual types using `#/$defs/KodeConnect…`).
[Public Ed25519 request/response vectors](experimental-v1.vectors.json) contain
test-only keys and signatures, with an explicit verification clock. The source
of the schema bundle is [the shared contracts](../../packages/contracts/src/kodeConnect.ts).
The rules below, including comparisons between fields and authorization state,
are also required; JSON Schema alone cannot validate them.

## Transport and discovery

For onboarding, a service can publish its HTTPS origin or a public QR/copy
reference such as `https://connect.example.com/#kode-connect-service`.
A host reference adds only its environment identifier, for example
`https://connect.example.com/#kode-connect-environment=example-host`. Clients
use a host reference solely to filter the signed-in service directory. Neither
form is an authorization credential, a host endpoint, or a substitute for
service identity verification and device approval.

All service and environment endpoints use TLS with normal certificate/hostname
validation. The single exception is a registered native-loopback OAuth callback
on the client. Never follow redirects for API, token or host requests; browser
authorization navigation uses the registered AS and callback. No credentials
in discovery requests or logs. JSON is UTF-8; API, token and proof responses
have `Cache-Control: no-store`. All IDs are opaque: transaction, binding, jti,
nonce, and revocation IDs are unpredictable, URL-safe ASCII (1–128 characters;
generate ≥128 bits of randomness), environment IDs are the existing stable
environment identifier (encode as one URL path segment). Timestamps are UTC
RFC 3339 with whole seconds or three fractional digits, not local time; JWT
NumericDate fields are integer seconds. Absent optional and explicit null are
different. Ignore unknown descriptive response fields/capabilities; unknown
required auth, proof operation, or security semantics fail closed.

GET `/.well-known/kode-connect` (public) → `KodeConnectDiscovery`.
The configured/confirmed canonical HTTPS origin must equal `serviceId`;
`signingIdentity` is the service's Ed25519 signing identity. Choose the unique
supported major 1 entry with `oauth2-pkce-dpop-v1` and
`kode-environment-dpop-v1`, a registered client ID for this platform, and an
`apiBaseUrl` on that origin ending in `/v1` (no trailing slash). Retain
any prefix. Reject duplicate major 1, missing profile or no common major before
login; do not downgrade on authentication failure. Resource metadata URL is
the same origin's `/.well-known/oauth-protected-resource`. Origin, issuer or
signing key change requires explicit renewed trust, never automatic forwarding
of an old credential.

A host endpoint is a canonical HTTPS origin or path-scoped base URL and its WSS
counterpart (same authority and path prefix, no trailing slash, `..` segments,
userinfo, query, fragment, or explicit default port). Path-scoped endpoints such
as `https://<service>/e/<bindingId>` allow a single-hostname relay deployment
without wildcard certificates; clients and DPoP proofs preserve the base path
prefix on all host requests. The operator confirms the service
origin/issuer/key and, in direct mode, the advertised host endpoint. The service
must additionally have a deployment allowlist of exact host origins with
controlled DNS/address resolution (or allocate a relay-scoped endpoint under its
own origin when advertising `host-tunnel-v1`); it contacts only an approved
origin or its authenticated outbound host tunnel, never a caller-selected
callback or a redirected URL. A different endpoint requires a new confirmed
binding in this experiment. The host verifies its registered public key and
stable environment ID; the client must verify proof of possession at the actual
destination, not merely the ID reported by the environment descriptor.

## OAuth profile

Authorization Code + PKCE S256 (RFC 7636), public registered client
(`token_endpoint_auth_method=none`, no client secret), issuer in the authorization
response (RFC 9207), resource indicator (RFC 8707) and ES256 DPoP (RFC 9449).
The service's protected-resource metadata (RFC 9728) has `resource=serviceId`,
one `authorization_servers` issuer, and the scopes below. The AS metadata from
RFC 8414 must match the confirmed issuer and advertise S256, ES256 DPoP and
authorization response `iss`. HTTPS token/revocation endpoints must belong to
the configured issuer origin in this narrow profile. Each login uses a distinct random state, code_verifier, and P-256 key. Register
the public clients and exact supported callback types: Web
`https://<web-origin>/connect-callback` (trusted localhost development origins may
use HTTP if registered), desktop/CLI `http://127.0.0.1:<port>/kode-connect/callback`
(RFC 8252 variable loopback port), native mobile
`com.cmkk.kode-connect://oauth/callback` (development/preview variants use the
`-dev` or `-preview` scheme suffix). Desktop renderer origins are
`t3code://app` and `t3code-dev://app`. Allow the registered Web/desktop origins,
preflight GET/POST/DELETE as appropriate, Authorization/DPoP/content-type
headers, and expose DPoP-Nonce and WWW-Authenticate. Do not trust arbitrary Web
origins or turn off certificate validation. If the login form uses CSP
`form-action`, allow the redirect URI that the AS validated for this
interaction, including the actual port of a native loopback callback.
Device authorization (RFC 8628) is optional and used only when AS metadata
advertises `device_authorization_endpoint` and either omits
`grant_types_supported` or includes
`urn:ietf:params:oauth:grant-type:device_code`. The client generates its P-256
key first and posts `client_id`, `scope`, `resource`, and the expected key
binding via `dpop_jkt` and/or a DPoP proof to that endpoint. The pending grant
is bound to that key's RFC 7638 thumbprint before the user approves it. The
response carries `device_code`, `user_code`, `verification_uri`, optional
`verification_uri_complete`, `expires_in`, and `interval`. Token exchange uses
the device-code grant and a DPoP proof for the same key, returning
`authorization_pending`, `slow_down`, `expired_token`, or `access_denied` until
single-use credentials are issued. The browser confirmation page authenticates
the user, reuses an existing login session when available, and protects the
approval form against CSRF. Without the advertised device endpoint, CLI and
desktop use the loopback authorization-code flow.

| Scope                  | Rights on the Connect control plane                             |
| ---------------------- | --------------------------------------------------------------- |
| `environments:read`    | session, directory, exact binding status                        |
| `environments:connect` | request a host grant for one's own active binding               |
| `host-links:write`     | challenge, finish, inspect, revoke or unlink one's own bindings |

Request scopes as space-separated strings plus the service origin resource at
authorization and token exchange. Request offline refresh through the AS's
documented `offline_access` support (if it requires OIDC, include `openid` and
validate the ID token only as login metadata). State and returned issuer must
match the same unexpired transaction, expected redirect URI and local login
generation. PKCE verifier is sent only to the validated token endpoint. Token
requests carry DPoP with ES256 public JWK, fresh random jti, iat seconds,
uppercase htm, exact normalized htu without query/fragment; the token request
does not have ath. Use dpop_jkt on authorization to bind the code to the expected
key. Reject a token response without token_type DPoP. Send
`Authorization: DPoP <access_token>` plus DPoP proof including ath (base64url
SHA-256 of access token) to service business APIs. The resource server verifies
signature, proof algorithm/key, method/URL, iat, replay, ath, access token issuer,
resource audience, expiry, required scope and cnf.jkt; current account validity
and any revoked device/binding are checked at the authority. The RFC 7638
thumbprint of the proof's public P-256 JWK is the device identity. The server
derives this key and the owner from validated authentication, never request JSON.

Handle RFC 9449 `use_dpop_nonce` and `DPoP-Nonce` on AS and resource endpoints:
cache per endpoint authority/login, retry once with fresh jti and nonce. A
second challenge is a failure, not an infinite loop. Reject stale proofs
(outside a 60-second window for the Connect resource profile); nonce/replay
tracking must cover the accepted window. Standard AS token and revocation error
format is OAuth, not problem+json. Use refresh_token grant and the same DPoP
key/resource and client_id; replace rotating refresh tokens atomically only
for the still-current login. Do not self-renew a host token. Logout invalidates
local generation and closes its sockets; use AS revocation for the refresh
token and access token if reachable, using the same client/key where required.
If offline, remaining remote credentials retain their original expiry. The
token encoding is not a client contract. The resource server may use verified
RFC 9068 JWTs or trusted RFC 7662 introspection with the same validation.

## Control plane business API

Paths below are relative to the selected apiBaseUrl; all except discovery and
OAuth require DPoP authentication. Every resource lookup checks the verified
issuer+subject owner and the exact binding ID, including management and status.
An inaccessible binding or environment returns indistinguishable 404. No global
directory of coworkers. Query parameter values are percent-encoded.

| Method and path                            | Request                         | 200 response                               | Scope                |
| ------------------------------------------ | ------------------------------- | ------------------------------------------ | -------------------- |
| GET /session                               | none                            | KodeConnectSession                         | environments:read    |
| GET /environments                          | optional cursor                 | KodeConnectDirectory                       | environments:read    |
| GET /environments/{environmentId}/status   | required query bindingId        | KodeConnectStatus                          | environments:read    |
| POST /environments/{environmentId}/connect | KodeConnectRequest              | KodeConnectGrant                           | environments:connect |
| POST /host-link-challenges                 | KodeConnectLinkChallengeRequest | KodeConnectLinkChallenge                   | host-links:write     |
| POST /host-links                           | KodeConnectLinkCompletion       | KodeConnectLinkState                       | host-links:write     |
| POST /host-links/{bindingId}/tunnel-ca     | none                            | `{ proof, hostTunnelCaSha256, caVersion }` | host-links:write     |
| GET /host-links/{bindingId}                | none                            | KodeConnectLinkState                       | host-links:write     |
| DELETE /host-links/{bindingId}             | none                            | KodeConnectLinkState                       | host-links:write     |
| POST /host-links/{bindingId}/revocations   | KodeConnectRevocationRequest    | KodeConnectRevocation                      | host-links:write     |

Session returns verified issuer, subject, serviceId, proof-key thumbprint, exact
scope strings and access-token expiry. Directory includes only active bindings,
not host proofs or credentials. First page creates a bounded snapshot
(60-second lifetime, max 100 records per page); cursor is opaque and bound to
that snapshot and authenticated owner/key. Return nextCursor:null at end,
including an empty directory. Stale cursor → 409 snapshot_expired. Do not delete
local registrations on partial scan, failure or stale login generation; only
reconcile after the complete current snapshot. Status returns the same
environment/binding/identity/endpoint, `online` if signature-verified health
responds active, `offline` if the control plane cannot reach that host,
`unknown` when not observed. checkedAt is null until observed. The client still
has to reach the actual HTTPS/WSS endpoint separately. Explicit revoked state
removes the directory entry; recorded revocations remain inspectable via link
state by the owner.

## Host profile

All host paths below are relative to `/api/kode-connect/v1`. No provider plugin
or official Relay route is needed. Administrative operations use the existing
authenticated environment session, not a Connect OAuth token. Admin needs both
`relay:configure` and `relay:write` to prepare a link; `relay:read` to inspect;
`relay:write` to unlink. Signed service requests are not authenticated as
environment clients. The local admin must explicitly confirm the company
service identity and owner (e.g. CLI reads discovery/session and asks before
submitting the challenge). Host operators and the service deployment policy
are trusted as described in D0.2; they are not interchangeable.

| Method and path             | Body                                        | 200 response                          | Authorization                                   |
| --------------------------- | ------------------------------------------- | ------------------------------------- | ----------------------------------------------- |
| GET /link                   | none                                        | KodeConnectHostState                  | host admin read                                 |
| POST /link                  | KodeConnectLinkChallenge                    | KodeConnectProofEnvelope (link proof) | host admin configure+write                      |
| DELETE /link?bindingId={id} | none                                        | KodeConnectHostState                  | host admin write                                |
| POST /command               | KodeConnectProofEnvelope (command)          | KodeConnectProofEnvelope (receipt)    | signed service                                  |
| POST /tunnel-ca             | KodeConnectProofEnvelope (update-tunnel-ca) | KodeConnectHostState                  | host admin configure+write                      |
| POST /identity              | KodeConnectRequest (bindingId, nonce)       | KodeConnectProofEnvelope (identity)   | no session; read-only proof of current endpoint |

Only an active binding can answer client identity or mint. The signing identity
is the existing persistent host Ed25519 key; keyId is unpadded base64url
SHA-256 of the DER SubjectPublicKeyInfo, not a hash of textual PEM. PublicKey
is canonical SPKI PEM (LF, standard base64, optional final LF). Every verifier
imports an Ed25519 key, checks the fingerprint and uses compact JWS/JWT with
protected typ and alg=EdDSA (RFC 7515/8037, no embedded or remote key selection).
For the host audience use `urn:kode-connect:environment:` followed by the RFC
3986 percent-encoded environment ID (the existing IDs are URL-safe). Service
issuer/audience is the exact serviceId. Never trust unsigned decoded claims.

| JWS typ                         | Claims schema                  | iss → aud      | Maximum life |
| ------------------------------- | ------------------------------ | -------------- | ------------ |
| kode-connect-link-challenge+jwt | KodeConnectLinkChallengeClaims | service → host | 600 s        |
| kode-connect-host-link+jwt      | KodeConnectHostLinkClaims      | host → service | 30 s         |
| kode-connect-host-command+jwt   | KodeConnectHostCommand         | service → host | 30 s         |
| kode-connect-host-receipt+jwt   | KodeConnectHostReceipt         | host → service | 30 s         |
| kode-connect-host-identity+jwt  | KodeConnectHostIdentityClaims  | host → service | 30 s         |
| kode-connect-host-tunnel+jwt    | KodeConnectHostTunnelClaims    | host → service | 30 s         |

### Optional outbound host tunnel (`host-tunnel-v1`)

Services operating behind NAT or enterprise firewalls without inbound host
reachability may advertise `capabilities: ["host-tunnel-v1"]` and a same-origin
`hostTunnelUrl` (`wss://...`) in `/.well-known/kode-connect`. In this mode:

- `POST /host-link-challenges` may omit `endpoint`; the service allocates a
  path-scoped endpoint on its own origin and embeds `hostTunnelUrl` in the
  signed `KodeConnectBinding`.
- The link challenge may optionally carry a public `hostTunnelCaPem` certificate
  bundle, duplicated in `KodeConnectLinkChallengeClaims`. Clients must verify
  the top-level and signed values match; the host validates the bundle,
  persists it with the binding, and trusts it only for that binding's outbound
  tunnel. Services with publicly trusted TLS omit this field.
- Once a binding with `hostTunnelUrl` is persisted (pending or active), the host
  opens an outbound WSS connection with subprotocol `kode-connect-tunnel-v1` and
  `Authorization: Bearer <kode-connect-host-tunnel+jwt>`.
- The tunnel multiplexes HTTP and WebSocket streams over one WSS connection
  (JSON text control frames: `ping`, `pong`, `http_req`, `http_res`, `ws_open`,
  `ws_opened`, `stream_end`, `stream_reset`; binary data frames with a 5-byte
  `[streamId: uint32 BE][flags: uint8]` header where flags are `0x01` HTTP data,
  `0x02` HTTP final chunk, `0x11` WS text, `0x12` WS binary).
- The host forwards tunneled streams strictly to its own loopback listener and
  reconstructs the signed external `endpoint` for identity and DPoP `htu`
  verification. End-to-end host Ed25519 proofs and client DPoP key binding
  remain unchanged. Relayed bindings default to host approval independently of the direct profile. Close codes `4401`/`4403` stop
  automatic reconnect; transient disconnects use jittered exponential backoff.
- While an active relayed binding exists, `KodeConnectHostState.tunnelStatus`
  reports the host's current tunnel state (`connected`, `connecting`,
  `disconnected`, or `rejected`), the underlying network/TLS `errorCode` when
  available, and `checkedAt`. HTTP Upgrade rejections with `401`/`403` and
  WebSocket close `4401`/`4403` report `auth_rejected`; the host stops
  reconnecting after a rejection. Older hosts omit `tunnelStatus`.
- The host link proof carries `supportsHostTunnelCa` and, when the challenge
  carried a CA, `hostTunnelCaSha256`. If the service sees declared support but
  a missing or mismatched fingerprint, it warns and includes a `warning` hint in
  the link completion response.
- `POST /host-links/{bindingId}/tunnel-ca` signs an `update-tunnel-ca` command
  with `hostTunnelCaPem`, the previous CA fingerprint (`previousCaSha256`), and
  a monotonically increasing `caVersion`. A local administrator pushes that
  proof to `POST /tunnel-ca`. The host verifies the pinned service key and exact
  binding identity, accepts the update only for an active relayed binding,
  rejects stale versions or wrong previous fingerprints, and treats a retry
  whose target equals the stored CA as an idempotent success. Applying the
  update rebuilds the outbound tunnel with the new CA without changing
  `bindingId`.

### Optional host-to-host peer relay (`peer-relay-v1`)

Services that broker peer links between hosts on the same account advertise
`capabilities: ["peer-relay-v1"]`. A bound host signs each peer-relay request
with a `kode-connect-host-peer+jwt` (`KodeConnectHostPeerClaims`), issued by
its `urn:kode-connect:environment:<sourceEnvironmentId>` host identity and
audienced to `serviceId`, naming `sourceBindingId`, `sourceEnvironmentId`,
`sourceHostKeyId`, `targetEnvironmentId`, the `GET`/`POST`/`DELETE` method and
the proof `path`. The service verifies the proof against the source binding's
pinned host key, checks that the source and target bindings have the same owner,
and returns only that owner's targets.

`GET /v1/peer-relay-targets/{targetEnvironmentId}` returns a
`KodeConnectPeerRelayTarget` (`environmentId`, `bindingId`, `label`,
`hostIdentity`, `endpoint`, `online`) for the active target binding, with the
lookup proof's `path` equal to `/v1/peer-relay-targets`, or an
indistinguishable 404. `GET`, `POST` and `DELETE` requests under
`/v1/peer-relay/{targetEnvironmentId}/*` are forwarded only when the proof's
`sourceBindingId`, `sourceEnvironmentId`, `sourceHostKeyId`,
`targetEnvironmentId`, method and inner `path` match the request exactly. The
service forwards only those methods to the active binding's approved endpoint;
it never follows redirects, accepts path traversal, or forwards to a
caller-selected URL.

Before sending a pairing code or credential, the source host calls
`POST /v1/peer-relay/{targetEnvironmentId}/api/kode-connect/v1/identity` with
`{ bindingId, nonce }`, and verifies the returned
`kode-connect-host-identity+jwt` against the looked-up `hostIdentity`, exact
`bindingId`, `environmentId`, `hostKeyId`, `endpoint` and its fresh `nonce`. It
keeps the target host key and service on the stored link route, so a later
lookup that changes either is refused. Revoking or unlinking a binding (or
revoking the source host key) makes the service refuse new peer-relay proofs
and lookups; unlinking a peer link removes its stored route after best-effort
token revocation through the relay.

Check iat ≤ verifier's current seconds + 5, exp > current seconds,
0 < exp−iat ≤ type lifetime. Do not extend expiration for tolerance. Reject
replayed command jti persistently for the acceptance window. Response jti is
fresh; a receipt must match exact outstanding command requestId (= command jti),
operation, binding, and all operation-specific values. Compare decoded known
fields (not JSON key order); reject a key, identity, owner, or endpoint
difference. The client independently checks mint receipt (signed binding,
nonce, key, endpoint, credential, expiry) with its pin and current account.
A separate identity proof from the HTTPS destination must match a fresh
client nonce, exact binding, key and endpoint before any bootstrap or existing
environment credential is sent. Identity proof need not expose owner or mint
credentials. Verify the regular environment descriptor and negotiate the
existing orchestration protocol separately.

### Registration transaction

1. Host admin reads GET /link (stable environment ID, host signing identity).
   Authenticated owner asks service POST /host-link-challenges with those and
   label, approved endpoint, random transactionId. Service checks endpoint
   policy and active environment conflicts (including same ID/different key),
   allocates a fresh bindingId and signed challenge containing the full binding
   and transactionId. Owner and service signing identity come from trusted
   session/configuration. Same owner+transactionId+registration gives same
   bindingId; changed registration with same transactionId conflicts.
2. Admin POSTs the confirmed challenge to the host. Host checks signature,
   exact outer binding/transaction vs. signed data, local ID and key, policy,
   and single-link constraint. It persists a pending link before returning
   signed link proof including the full binding and challengeId (= challenge
   jti). Same pending/active binding and transaction is idempotent. A different
   link requires local unlink first; expired pending can be discarded explicitly.
3. Owner POST /host-links with bindingId and host link proof. Service verifies
   owner, key, challengeId, exact registration, expiry, and checks the target
   using the signed activate command over approved HTTPS. Host activates only
   the same pending binding and returns signed active receipt. Service marks
   active only after verifying this receipt; failed or lost responses leave
   recoverable pending state, not usable service authorization. Retry proof and
   activation within the original challenge lifetime. Once active,
   GET /host-links or repeat same completion returns the active record.
   Local unlink is allowed even if service is unavailable. A revoked binding
   is never activated again, and a new registration requires a new ID.

### Host commands and grants

For every command verify the service key saved in the binding, issuer/audience,
binding and owner, purpose and freshness, before applying side effects. Health
returns the signed current state; activate issues no credential. Mint is only
for an active allowed binding, a currently authorized owner and non-revoked
device key. When host `limits.connect=false`, refuse new prepare, activate and
mint; preserve local state read and unlink. The service derives the device key
from validated DPoP of the request; nonce comes from KodeConnectRequest. Host
mint returns a fresh or still-waiting one-use bootstrap bound to the key, not an
environment access token. The receipt includes binding, requestId, nonce,
clientKeyThumbprint, credential, expiry, grantNotAfter and duplicated target
identifiers which must equal the binding. Control plane checks the receipt
before returning KodeConnectGrant (the mint receipt is hostProof).

grantNotAfter is absolute, not relative to exchange time. A new signed mint
request requires iat < grantNotAfter ≤ iat+3595 seconds, to leave 5 seconds
for allowed clock skew and enforce a 3600-second partition ceiling. Host also
rejects a lease already expired on its own clock. Shorter requests are allowed
for controlled deployments/tests. Host caps bootstrap expiry at grantNotAfter
and usual 120 s (approved) / 600 s (waiting) lifetimes. Pending request reuse
keeps its original lease and expiry; never extend a waiting or consumed
credential. If a new request grants a shorter remaining authorization, do
not return a receipt outside that request's bound. Client retry uses a fresh
DPoP proof and fresh connect nonce; service rechecks authorization and sends a
new command jti. No unsafe replay of a previous mint receipt.

Exchange only at the verified host origin using the existing
POST /oauth/token URL-encoded form and DPoP proof, with:

- grant_type = urn:ietf:params:oauth:grant-type:token-exchange
- subject_token = the opaque bootstrap credential
- subject_token_type = urn:t3:params:oauth:token-type:environment-bootstrap
- requested_token_type = urn:ietf:params:oauth:token-type:access_token
- optional space-separated scope subset and existing client presentation fields.

This is an environment operation, not the Connect authorization server token
endpoint. DPoP uses the same key and POST htu as above, without ath. Existing
environment error/response contracts apply. The result must use token_type
DPoP, issued_token_type access_token URN, expires_in and scope. The standard
client grant is the host's AuthStandardClientScopes (not
AuthAdministrativeClientScopes; no relay:configure). Unknown/ungranted
requested scopes cannot widen that grant. Environment session expires no later
than grantNotAfter; the host does not allow self-renewal of a managed token.

Each active relayed binding starts in strict mode. A host administrator with
relay:configure, relay:write and access:write can explicitly choose a policy
via POST /api/kode-connect/v1/device-policy with { bindingId, policy }.
A managed device approval setting locks the binding to strict mode.

- `strict` requires host approval for each new proof key.
- `trusted-devices` also accepts decisions from an already approved key on
  this binding. Only POST /api/auth/connect-devices/{approve|deny}/{pairingLinkId}
  is forwarded for decisions. DPoP covers the action and request ID. The host
  checks the current binding, approver, access:write and pending request.
- `account` accepts new keys for the bound owner. This trusts the service
  to authenticate that owner. Revoked keys require approval. Leaving this mode
  revokes this binding's devices, outstanding grants and sessions.

Sign-out clears OAuth credentials and keeps the device key for the same
service instance. Removing or disabling the instance discards its local key.
When approval is required for a new key, exchange returns HTTP 403 with code
connect_approval_pending. The host waits for its existing authenticated
access:write approval: POST /api/auth/connect-devices/approve with pairingLinkId
from the host's existing access snapshot (verification code is derived from
the DPoP thumbprint). Deny with POST /api/auth/pairing-links/revoke
{ id: pairingLinkId }. Denial, expired/consumed/revoked credential or wrong key
returns the existing invalid-credential result, not pending. Cancel stops local
retry; don't automatically replace a denied/expired request. Poll pending no
faster than every 2 s, bounded by original expiry; stop on other errors.
No service-side approval bypass.

RPC remains the environment's existing protocol. GET /api/auth/session
with DPoP+ath exposes exact permissions; issue POST /api/auth/websocket-ticket/rpc
with that DPoP authorization (ticket expiry capped at managed session expiry).
Upgrade to /ws?orchestrationProtocol=2&wsTicket=…&dpop=… in the current
baseline; proof htu is HTTPS /ws, htm GET, ath hashes the ticket. This is the
existing transport contract, not Connect's protocol version. Environment HTTP
and socket authentication, scope checks and payloads stay as defined by the
environment contracts; the relayed profile only transports the existing environment API.

### Revocation and failure semantics

Service commits a persistent refusal/tombstone before delivery. Revocation
has a stable revocationId and target: device (exact DPoP thumbprint), account
(all managed access for this owner/binding), binding (all managed access for
that binding). Repeating same ID/target is idempotent; conflicting target for
the same ID is 409. DELETE uses a stable binding-unlink transaction and may
return pending. A control-plane device revocation disallows that key for the life
of this binding; re-admit via a new authenticated device key and original host
approval policy. The existing host-local trust revocation operation invalidates
the current binding's approval, grants and sessions for the selected key,
not independent pairing sessions. A renewed valid service authorization
then requires fresh host approval for relayed bindings or when the host's approval setting is on. Account disable and unlink are terminal for the old binding: new
owner approval/rebinding uses a new bindingId. Service account disable is an
administrative event (not an employee cross-account API) and stops login-token
refresh/service use as well as new grants. It queues each owned binding for
revocation. Host saves exact binding/owner/key/route and advances state
persistently before acknowledgment; revoke approval trust, pending and unspent
credentials, sessions/tickets and active sockets of that binding/source and
key (if device). Do not revoke an unrelated independent pairing just because
its key is the same. Existing host admin link deletion is local authoritative;
service later confirms via signed health/revocation. Old binding commands may
only confirm already-revoked state, never affect new binding.

Retry failed delivery with fresh signed jti but same revocationId, bounded
5–30 s backoff. Only signed matching host acknowledgment after invalidation
counts as confirmed. Lost response still pending until re-confirmed.
Ordinary online target ≤60 seconds after service commits. Expiry and
revocation must stop active sockets as well as HTTP, new tickets and exchanges.
Socket continuation, if used, must verify same exact source/key and new grant
with at least original scopes; no continuation past its authorized grant
unless a separately issued valid grant explicitly replaces it. In P1 prefer
closing at grant expiry and reconnecting using a fresh grant. A healthy
already-authorized socket may remain until its deadline when the service
is temporarily unreachable; no local self-renew, no unbounded partition access.
A service restart must not reissue a revoked binding ID. Local host restart
preserves binding and trust/revocations and resumes any pending invalidation
before serving. Hosts predating this experimental profile do not support
restoring V1 bootstrap grants; revoke/unlink V1 before downgrading a host.
No host downgrade compatibility is promised by P1. Test evidence must distinguish
receipt/invalidation, on-wire socket closure and offline time bound.

Business errors (service and experimental host endpoints) use
application/problem+json (RFC 9457): `type=urn:kode-connect:problem:<code>`,
title, status, code, optional requestId. Auth failures of the AS and the
existing environment API retain their own formats.

| Status | code                                                                               | Action                                                                                       |
| ------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 400    | invalid_request                                                                    | correct request; no automatic retry                                                          |
| 401    | invalid_token / invalid_dpop_proof                                                 | refresh or login only this instance; invalid proof is not bearer                             |
| 401    | use_dpop_nonce                                                                     | retry once with returned DPoP-Nonce, fresh proof                                             |
| 403    | insufficient_scope / environment_access_denied / device_revoked / connect_disabled | stop authorization, no weaker fallback                                                       |
| 404    | not_found                                                                          | same result for missing/inaccessible/old binding                                             |
| 409    | binding_conflict / identity_conflict / snapshot_expired / proof_replayed           | re-confirm identity/transaction or restart full snapshot, never replay proof                 |
| 429    | rate_limited                                                                       | Retry-After seconds, bounded retry                                                           |
| 503    | host_unreachable / service_unavailable                                             | Retry-After seconds (default 5) and distinguish control-plane vs. direct-host client failure |

Use ≤5-second deadlines for individual network calls (activation/interactive
revocation may wait up to the 60-second total window); bounded directory/health
retries, at most one in-flight attempt per binding per operation; no additional
transport retry loop. A failed snapshot never implies revoke. A control-plane
authorization denial is not a network offline status. A direct client
identity/HTTPS/WS failure is not a Connect login error. Rate limits, account
administration and deployment persistence are implementation responsibilities;
P1 exercises a restricted reference deployment, not production SSO/SLA.
