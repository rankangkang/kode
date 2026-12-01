# Kode Connect experimental V1 reference and runtime proofs

This is a restricted, reproducible experiment, **not a production Connect
deployment**. The [public experimental wire](../../docs/connect/experimental-v1.md)
and its JSON Schema are the service's only Kode protocol dependency. The
reference service and the OAuth server deliberately do not import workspace
packages or T3 Relay internals. The PoC client uses the actual Kode
client-runtime DPoP signer, V1 client, environment token exchange, ticket
issuance and RPC session implementation.

Run with the repository's pinned Node version and dependencies installed
(`vp i`). Install the independent test process's pinned npm dependencies into
a separate temporary directory, not into the Kode workspace:

```sh
repo="$PWD"
fixture="$(mktemp -d)"
cp infra/kode-connect-poc/reference/* "$fixture/"
(cd "$fixture" && npm ci --ignore-scripts && node poc.mjs "$repo")
```

To use the actual bundled server instead of the source entrypoint, build it
with `(cd apps/server && vp run build:bundle)` and pass the absolute path to
`apps/server/dist/bin.mjs` as the second positional argument of `poc.mjs`.

The runner starts two real hosts with fresh state and HOME directories,
normalizes the network to trusted loopback HTTPS/WSS, starts separate
oidc-provider (9.15.1) and Connect processes, and performs real authorization
code + PKCE/DPoP exchanges through a registered loopback callback. The test
identity store has only two random-password fixture employees. The reference
resource server uses authenticated RFC 7662 introspection and independent JOSE
verification, performs exact-origin allowlisted host calls, and persists
binding/revocation state. The AS uses its test adapter; it is not an employee
identity or production SSO system.

The runner asserts real host registration, approval, scope, protected RPC,
owner separation, host/service restart, separate network-leg failures, device
and account revocation, bounded grant expiry, unbinding/rebinding and local
authority. The 20-second partition lease is a shortened real-clock test of
the same deadline rule as the one-hour profile. It does not wait a real hour.
A test HTTPS proxy interrupts the service-command path or client path
independently; there is no Cloudflare, cloudflared or tunnel allocation.

All services bind loopback and run with a fresh, restricted temporary state
directory. The TLS certificate is trusted only by the test processes;
certificate verification is not disabled. The runner stops only subprocesses
it started. The printed log is a credential-free lifecycle transcript; raw
host/AS logs and disposable test secrets remain under the printed private
temporary directory and must not be published or copied into product state.

Limits: the standalone reference is single-process state, controlled DNS/
allowlist, local test account administration and bounded sequential requests.
It is not hardened for production scale, SSO, high availability or the
enterprise deployment in P6. Real company LAN/VPN and mobile/Web OAuth
callbacks are separate acceptance work. No dynamic plugins, full Connect UI,
notification, webhook or tunnel capability is provided by this PoC.

## P2 shared-runtime verification

After building the isolated server bundle, use the same temporary npm install:

```sh
(cd "$fixture" && node poc.mjs "$repo" "$repo/apps/server/dist/bin.mjs" --p2-v1-only)
(cd "$fixture" && node poc.mjs "$repo" "$repo/apps/server/dist/bin.mjs" --p2)
```

The first run has no official Relay configuration. Both use the product's
`Connection.layer`, registry, resolver, driver, RPC supervisor and HTTP authorization,
not a separate socket loop. Two independent V1/AS deployments use the same fixture
subject with different issuers and proof keys. A further real host is initialized
with the same environment ID as another host but its own signing key to check
identity-conflict handling, and a directly paired host remains independently usable.
The suite also checks interrupted pagination, refresh and service restart, network
recovery request counts, explicit same-host source changes, shared permission state,
late cache writes, stale token reads, source-specific logout and directory removal.

`--p2` additionally exercises the official adapter alongside V1 through a controlled
TLS Relay fixture. It uses the actual upstream `RelayTokens` and `EnvironmentConnector`,
DPoP verification and a real host's official `CloudLink` mint/health/approval endpoints.
The fixture supplies a locally signed identity in place of production Clerk and an
allowlisted virtual TLS host plus a ready allocation record in place of Cloudflare
provisioning; the upstream allocation checks are not changed. It is evidence of the
official protocol and adapter coexisting, **not** production Clerk login, Cloudflare
allocation, tunnel or official account-eligibility verification. The V1 reference
service itself remains independent of the workspace and these fixture imports.

The P2 variants use the original schema-1 helpers with isolated memory and do
not configure V1 durable storage.

## P3: durable catalog and restart

Run the same installed fixture with the actual bundled host:

```sh
(cd "$fixture" && node poc.mjs "$repo" "$repo/apps/server/dist/bin.mjs" --p3)
```

This variant uses the production shared V2 catalog and persistent-session
runtime over an isolated AES-GCM disk/key fixture. It starts two separate
OAuth/Connect services, proves real host approval and independent DPoP pairing,
disposes and rebuilds the runtime, loads the keys and refreshes actual OAuth
tokens before reconnecting. It interrupts the resource-session request after
an actual token rotation, checks that the rotated refresh was committed, then
recovers; it also checks disabled selection, legacy writer isolation, logout,
missing key rejection and another restart. The fixture does not simulate
successful Host/AS responses and never accesses a real user's state.
The disk/key fixture is not a platform keychain. Actual Chromium IndexedDB,
Desktop encryption and mobile secure storage adapter tests are in the owning
packages. Native platform login callbacks/UI, production SSO and end-to-end
mobile verification remain P4/P6.

## P4: login callbacks and host management

With the actual server bundle and the independent temporary fixture install:

```sh
(cd "$fixture" && node poc.mjs "$repo" "$repo/apps/server/dist/bin.mjs" --p4)
```

This tests real OAuth authorization-code transactions, callback isolation,
loopback callbacks, the mobile-compatible public-key verification layer,
packaged CLI host management, local unlink during a service outage, and
cross-provider rebinding with a managed policy restart. Mobile checks here run
in Node, not on an iOS/Android device. The official portion uses the controlled
Relay fixture described above.

For the browser regression, start the fixture in a retained terminal:

```sh
(cd "$fixture" && KODE_CONNECT_TEST_MANIFEST="$fixture/browser.json" \
  node poc.mjs "$repo" "$repo/apps/server/dist/bin.mjs" --p4-browser)
```

After it reports readiness, build for the isolated hosted Web origin and run
the product Web flows from another terminal (the installed Playwright browser
is used):

```sh
hosted=$(node -p 'require(process.argv[1]).hostedOrigin' "$fixture/browser.json")
(cd "$repo/apps/web" && VITE_HOSTED_APP_URL="$hosted" vp run build)
node "$repo/infra/kode-connect-poc/reference/browser-p4.mjs" \
  "$repo" "$fixture/browser.json" "$fixture"
```

The browser trusts only the generated test certificate's SPKI. It exercises
real self-hosted and hosted HTTPS pages, concurrent same-origin tabs, real
authorization redirects, approvals, WSS RPC, catalog operations and host
rebinding. A third independently signed host with the same environment ID
and an interrupted HTTPS test endpoint exercise the actual conflict and
unavailable-service UI. `electron-p4.mjs` also verifies real Electron IPC,
renderer document lifecycle and safeStorage, with a controlled test keyring
and external-browser launch boundary. Neither test establishes native mobile
or production desktop system-browser compatibility. Keep the manifest private;
it contains disposable test credentials. Stop the retained fixture terminal
when finished, and rebuild Web without the fixture-specific
`VITE_HOSTED_APP_URL` to restore normal assets.
