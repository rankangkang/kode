# Connection runtime

Web, desktop, and mobile share one connection owner per environment in `packages/client-runtime`.
Platform code supplies storage, credentials, network signals, and lifecycle events; React views
consume the runtime. Keeping retry and session ownership here prevents competing reconnect loops.

## One transport retry owner

- The [supervisor](../../packages/client-runtime/src/connection/supervisor.ts) is the sole owner of
  transport retries. Endpoint resolution and opening an RPC session are single attempts. Transient
  failures use jittered, capped exponential backoff that resets only after a connection stays up;
  offline and auth failures wait for an explicit wakeup.
- Foregrounding, network changes, explicit retries, offline reports, and a request the socket
  leaves unanswered probe the established session rather than blindly reconnecting (OS offline
  reports are often wrong, especially for loopback). Only a failed probe replaces the socket.
- The [registry](../../packages/client-runtime/src/connection/registry.ts) scopes connections by
  environment. An involuntary disconnect keeps the registration and authorized cached projections;
  explicit removal closes the scope and clears its credentials and caches. Cloud-account changes
  apply only to their own authorization source, not other Connect instances or independent pairing.
- [ConnectRuntime](../../packages/client-runtime/src/connect/runtime.ts) is the two static
  control-plane adapters over this registry. Directory snapshots are instance-local; a failed
  list or page is not a lost registration. A V1 selection needs both the signed binding receipt
  and a fresh host identity proof before the registry accepts it. A legacy route without a
  comparable host key cannot be merged with a new V1 selection just because the environment IDs
  coincide. Other sources stay discoverable without creating a second supervisor.
- Route priority applies within the selected authorization, including LAN and tailnet routes
  learned on that authorization. Explicit pairing, selection or route reordering may change
  the source; a failed connection or removal of a source must not implicitly select another one.

## HTTP authorization vs. socket lifetime

RPC sockets authenticate at upgrade, while HTTP requests pull current credentials from the
[authorization service](../../packages/client-runtime/src/authorization/service.ts). Never tear down
a healthy socket because an HTTP refresh failed—renewal failure belongs to the HTTP operation. Live
sockets using the original T3 or independent pairing authorization can renew in place near expiry.
The experimental V1 host enforces an absolute grant deadline and does not adopt a successor
session: the existing supervisor reconnects with fresh authorization when that socket ends.
V1 HTTP requests use the selected instance's proof key and verified HTTPS origin, never the
installation-wide T3 signer or a guessed LAN address.

## Transport health and data freshness are separate

- An open socket does not mean the environment is usable. The RPC session waits for initial server
  configuration, and shell and thread subscriptions maintain their own sync state. Never label a
  failed subscription "reconnecting" when the transport is healthy.
- Cached projections stay readable offline, but must never imply a live connection or overwrite
  newer live data on reconnect.
- **Shell snapshots are intentionally partial.** Servers omit idle subagent children and older
  settled threads on demand; left-out rows load via thread-family, shelf, and search queries. A
  missing shell row therefore never proves a thread is deleted—code that deletes data or worktrees
  on absence must verify with the family or server first.

## Subscriptions, caching, and mutations

- [Thread detail](../../packages/client-runtime/src/state/threads.ts) separates subscription
  lifetime from cache lifetime: mounted consumers share one live stream (stopping when the last
  unmounts), while a short-lived cache retains state and its replay cursor for fast back navigation.
- Commit cached state and replay cursor together only after an update completes. Cancellation must
  not advance the cursor past applied data, and an old scope must not overwrite a newer scope's
  cache. A source selection changes the authority key of live/SWR state and permission reads;
  close/drain the old cache scope before changing the selection. V1 and changed selections use
  scope-owned memory caches. The saved host pins and isolation markers survive restart, so a
  formerly selected identity cannot revive an old environment-id projection.

- Durable subscriptions follow replacement sessions automatically. Reconnection never auto-replays
  mutations—retry and idempotency belong to each operation.

## Catalog upgrades and session recovery

The [versioned catalog](../../packages/client-runtime/src/connect/catalogStore.ts) is the only
read/write catalog for upgraded clients. Reuse the old format inside it for independently paired
and SSH records, not the old storage namespace. Import once, validate the committed document,
then persist the migration marker separately. Never import again after that marker, even if an old
client has updated its catalog. Old projection caches and endpoint routing trust are not a new
source of authority. An unproven legacy relay route needs an explicit new selection.

Store V1 service pins, account and selected-source intent, not live generations, pending grants,
or host access/ticket credentials. The [persistent session](../../packages/client-runtime/src/connect/persistentSessions.ts)
verifies its stored key and the pinned OAuth profile on restart. Serialize refresh rotation against
the current login; durably replace the refresh token before depending on the resource server
reply. An interrupted rotation can require reauthentication, not restoration of an old token.
The fresh directory and signed host proof/grant are still required before installing a supervisor.
The old desktop IPC remains version-1 only; a renderer without the new secure storage can use
legacy connections, never the V2 catalog. A locked migrated catalog must not fall back to V1.
