# Connection runtime

Web, desktop, and mobile share one connection owner per environment in `packages/client-runtime`.
Platform code supplies storage, credentials, network signals, and lifecycle events; React views
consume the runtime. Keeping retry and session ownership here prevents competing reconnect loops.

## One transport retry owner

- The [supervisor](../../packages/client-runtime/src/connection/supervisor.ts) is the sole owner of
  transport retries. Endpoint resolution and opening an RPC session are single attempts. Transient
  failures use jittered, capped exponential backoff that a short-lived connection does not reset;
  offline and auth failures wait for an explicit wakeup.
- A better route connects beside the live session, which ends only once the new one is ready. That
  is what makes it safe to reconnect over the last working route first, whatever the saved order:
  otherwise a LAN address the device has left delays every reconnect.
- Foregrounding, network changes, explicit retries, offline reports, and a request the socket
  leaves unanswered probe the established session rather than blindly reconnecting (OS offline
  reports are often wrong, especially for loopback). Only a failed probe replaces the socket, with
  one exception: a socket that died during suspension can give no close event. On mobile resume
  or desktop system wake, a slow probe races a replacement connection. A successful probe keeps
  the existing subscriptions because the socket has delivered all earlier updates. Desktop uses
  Electron's resume event because the window can stay visible across sleep. Ordinary visibility
  changes still give a busy host time to answer.
- On phones, reconnects stop soon after the app goes to the background and resume when it is
  opened. The system can cut a closed app's sockets whenever it suspends it, and reconnecting then
  only costs battery and data. A move to a better route still goes through. Work that goes on in
  the background and needs an environment, such as an unsent message or reading aloud, names it
  with [`setBackgroundUse`](../../packages/client-runtime/src/connection/backgroundUse.ts).
- React Native stops JS timers on Android while the app is in the background, and iOS runs them
  only until it suspends the app, which without background audio is after a short grace. Pings,
  debounces, and periodic checks go quiet there, so anything that must reach a host as the app
  backgrounds is sent from the AppState event, not behind a timer. The Nitro app's timers keep
  running on Android.
- The [registry](../../packages/client-runtime/src/connection/registry.ts) scopes connections by
  environment. An involuntary disconnect keeps the registration and authorized cached projections;
  explicit removal closes the scope and clears its credentials and caches. Cloud-account changes
  apply only to their own authorization source, not other Connect instances or independent pairing.
- [ConnectRuntime](../../packages/client-runtime/src/connect/runtime.ts) combines the official
  and private directories for display and dispatches explicit selections. Each adapter reconciles
  changes independently, so a failed private session restore cannot delay an official disable.
  Keep [provider storage](../../packages/client-runtime/src/connect/providerCatalog.ts) scoped
  to each adapter. Both use one atomic catalog because two windows can otherwise claim the same
  environment for different accounts. A failed list or page is not a lost registration.
  A V1 selection needs both the signed binding receipt and a fresh host identity proof before
  the registry accepts it. A legacy route without a
  comparable host key cannot be merged with a new V1 selection just because the environment IDs
  coincide. Other sources stay discoverable without creating a second supervisor.
- Route priority applies within the selected authorization, including LAN and tailnet routes
  learned on that authorization. Explicit pairing, selection or route reordering may change
  the source; a failed connection or removal of a source must not implicitly select another one.
- The [connection layer](../../packages/client-runtime/src/connection/layer.ts) saves every
  compatible environment the T3 Connect account lists, so clients connect to all of them without
  a manual step. It never adds a T3 Connect route to an environment saved over another route. The
  catalog records each removal so a removed environment is not saved again; registering it by hand
  or the sign-out cleanup forgets the record.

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
  on absence must verify with the family or server first. A `thread.removed` item proves it only
  when marked `deleted`: archiving a thread sends one too. Clients commit a cursor after each
  delta, so the shell stream sends a live child row only after every row its walk to a listed
  ancestor meets. Each row keeps its own event's sequence. When the stream cannot show that the
  client holds a chain (a dormant chain wakes, or a resumed stream has not sent it), it sends an
  authoritative snapshot in place of the child. A resumed stream trusts only the root.

## Machines that are often offline

- A server measures its own uptime and sets
  [`alwaysOn`](../../packages/contracts/src/environment.ts) on its descriptor. `false` marks a
  machine that is often offline, such as a laptop. Clients read it from the cached server
  configuration, because the answer matters most while the machine does not answer.
- Code that waits for every environment, or reports one that fails to connect, must skip an
  `alwaysOn: false` machine that is connecting or retrying, as long as another machine is
  connected or can connect. Treat an absent value as always on. Blocked connections (sign-in,
  version), a device that is offline itself, and environments the user opened stay as they are.
- Automatic update downloads do the opposite with an absent value: they run only on `true`,
  because a wrong guess spends a traveler's data.

## Subscriptions, caching, and mutations

- [Thread detail](../../packages/client-runtime/src/state/threads.ts) separates subscription
  lifetime from cache lifetime: mounted consumers share one live stream (stopping when the last
  unmounts), while a short-lived cache retains state and its replay cursor for fast back navigation.
- Commit cached state and replay cursor together only after an update completes. Cancellation must
  not advance the cursor past applied data, and an old scope must not overwrite a newer scope's
  cache.
- A replay cursor is a sequence number plus the `eventLogId` it came with. A database restored from
  a backup hands out the same numbers again, so a number alone can name a history the server no
  longer has. Keep, save and send the two together; the server answers a pair it does not hold
  with a snapshot.
- Loading a thread nobody is reading must not subscribe to it. The server counts each thread
  subscriber as a viewer and keeps that thread's provider session loaded for it, so a background
  load fetches the bounded snapshot over HTTP
  ([`saveLatestPage`](../../packages/client-runtime/src/state/environmentThreads.ts)).
- A background load writes the saved copy and nothing else. It never installs its page in memory
  and skips a thread that has a reader or a resume snapshot: that state, not the saved copy, seeds
  the next open, and a reader saves it without a sequence check when it leaves, so a page the
  store refused could be written over a newer copy. The store replaces only an absent or older
  copy, or one with another `eventLogId`, checked at the write, because another tab can save in between.
- A source selection changes the authority key of live/SWR state and permission reads;
  close/drain the old cache scope before changing the selection. V1 and changed selections use
  scope-owned memory caches. The saved host pins and isolation markers survive restart, so a
  formerly selected identity cannot revive an old environment-id projection.
- Attachment bytes travel on their own HTTP request, so a running upload must outlive a lost socket:
  on a link that drops often, an upload that starts over each time never finishes. Only its start
  needs the connection.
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
