# Remote access

Keep Kode running on the computer where your agents work. To connect from another device, use your [organization’s Kode Connect service](#kode-connect-v1-experimental) or [pair directly on a private network](#pair-over-a-lan-or-private-network). For an SSH host, add it from Kode Desktop and select it in **Settings → Sharing & access**.

## T3 Connect (optional)

The following T3 Connect instructions require a build with the official integration enabled. Standard Kode releases leave it disabled.

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **T3 Connect**. Closing the desktop app's last window stops its local server unless you turn on **Settings → Labs → Keep running in tray** on Windows or Linux; then Kode keeps running in the system tray until you choose **Quit** from the tray icon. Use the [background service](./background-service.md) for unattended access.
- **CLI / headless host**: Run `kode up` (or `kode connect` / `kode up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `kode status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Environments**. A removed environment stays removed on that device until you add it again or sign out.

On Linux, **Keep running in tray** needs a desktop with a system tray. Without one, closing the window quits Kode.

While Kode is hidden in the tray, it can still notify you when a thread finishes or needs you. If notifications are off, choose **Turn on notifications** next to the setting.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
t3 connect --for you@example.com
```

Save the code the command prints. You can close the terminal. In the T3 Code desktop app, click the T3 Connect notification to review the request. The machine supplies its own name. Only select **Add machine** if the code matches the one you saved. The background service connects it automatically.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → T3 Connect join requests**.

To review pending requests on any signed-in device, open your account menu → **T3 Connect**. Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

Run `t3 connect request status` to check progress or `t3 connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Environments**, run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `kode auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `kode auth connect-device revoke <code>`.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Kode Connect V1 (experimental)

Kode can also use a compatible private or company Connect service alongside T3 Connect. The V1 service provides account authentication, a directory of your own hosts, and host access authorization. The service must be approved for your network and hosts.

- Open **Settings → Connect services**. Add a service by pasting its HTTPS address or scanning its service QR code on mobile. Confirm its issuer and signing key with your service administrator, then sign in. Repeat for another service. The directory shows account ownership and identity conflicts; it does not silently replace an independently paired connection.
- For an active binding, an authorized host administrator can show a host QR code in **Settings → Sharing & access** on desktop. Scan or paste that reference in **Settings → Connect services** to find the host in the signed-in account's directory. The reference contains no access credential and does not change the account's permissions or device approval requirements.
- On your host, use an administrative connection to open **Settings → Sharing & access → Kode Connect V1 host binding** (on mobile, open the environment's details). Select a signed-in service and confirm the account and host identity. A service advertising `host-tunnel-v1` assigns the host endpoint; the running host must be able to connect to that service over HTTPS/WSS, but does not need its own public domain. For a service without this capability, enter an approved host HTTPS origin that both the service and your client can reach, with a certificate trusted by the platform. A new relayed binding resets the host approval policy to strict; set it again if you want to trust this account.
- A host has one active managed binding. Unlink it from its previous service before binding it to a different one. Device approval and access revocation still belong to the host. Signing out, disabling or removing a V1 instance removes only that instance's access on this client; enabling it again requires signing in again.
- Unlinking a host revokes access locally even if its service is offline. Retry remote unlink while signed in to that service's owner account to reconcile its directory. A locally revoked binding never authorizes a connection simply because the remote directory still lists it.
- If a relayed host reports a tunnel certificate trust error, refresh it in place while connected through a local, direct, or SSH route: choose **Refresh tunnel certificate** in the host's Kode Connect settings. On a CLI host, or when no independent route or matching signed-in service is available, run `kode connect refresh-tunnel-ca-v1` on the host. Refreshing keeps the existing binding and does not change the device approval policy.

The service administrator must register each platform's public OAuth client and callback. Web requires HTTPS (or a registered trusted loopback development origin), correct CORS and DPoP response headers. Desktop and CLI use a local loopback callback, or device authorization when the service advertises it, and mobile uses a registered native app callback in the system browser. See the [experimental V1 contract](https://github.com/rankangkang/kode/blob/main/docs/connect/experimental-v1.md) for interoperability details. Push notifications, T3 Chat and official tunnels remain T3 Connect capabilities; V1 does not provide them.

For a running CLI host:

```sh
kode connect discover-v1 --service https://connect.example.com
kode connect link-v1 --service https://connect.example.com --service-key <confirmed-key-id> --label "My host"
kode connect status-v1
```

To stop sharing, run `kode connect unlink-v1`. If the service was offline, use `kode connect unlink-v1 --remote` once it is reachable to reconcile the directory.

This example uses `host-tunnel-v1`. For a service without host tunnels, add `--endpoint https://host.example.com` to `link-v1`.

When the service advertises device authorization, `link-v1` generates the DPoP key first, prints a short verification code and an HTTPS URL, and waits for approval. Open the URL on any device, confirm the code, and approve or deny there; a browser already signed in to the service reuses that session. No `--owner` or SSH port forwarding is needed. Optional `--headless` disables terminal prompts, and `--owner <account-subject>` pins the expected account. If the service does not advertise device authorization, the command falls back to the loopback authorization-code flow: open the printed authorization URL in a browser that can reach the loopback callback, or use `--headless --owner <account-subject> --callback-port <registered-port>` with a forwarded local port. For multiple running Kode hosts, pass `--base-dir` to select the target host. If the host already has an active binding, run `kode connect unlink-v1` first, then run `link-v1` again to rebind. If the host administrator disallows Connect, linking is disabled but status and local unlink remain available. The production company service, VPN/SSO configuration and native platform acceptance are separate from this experimental feature.

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `kode up --lan` (background service) or `kode serve --lan` (foreground), then run `kode pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). Kode learns LAN and Tailscale routes from hosts that have network access or Tailscale HTTPS enabled. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. Reorder or add routes in **Settings → Environments** (**Add route**).

Routes T3 Code finds for a machine you added through T3 Connect still sign in through T3 Connect, so they stop working within an hour if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the machine runs a T3 Code version that supports it; update the machine if you don't see it. The host then lists this device under **Sharing & access** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `kode serve --tailscale-serve` or `kode pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

T3 Code learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). Kode installs its own runtime on the Linux or Apple Silicon macOS host, starts or reuses the Kode server, and manages port forwarding automatically.

To share this host through Kode Connect V1, sign in to your Connect service, then select the SSH environment in **Settings → Sharing & access**. If prompted, choose **Authorize over SSH and continue**, then confirm the host binding. Authorization reuses your existing SSH connection. Choose **Unlink host** to stop sharing through Connect.

Kode uses `~/.kode` on the SSH host, separately from T3 Code's `~/.t3`. A bundled runtime is transferred over SSH when available; otherwise Kode downloads the matching archive from its own release repository or configured release mirror. If you previously connected this host's T3 Code environment, remove that saved SSH connection and add the host again to connect to Kode's independent environment.

Kode refuses shared data and runtime paths, and verifies the server identifies itself as Kode before pairing over SSH. An older independently running Kode server that does not advertise this identity must be updated or stopped before reconnecting. You can still connect an original T3 Code server through **Remote link** without moving its data.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `kode auth session revoke <id>`.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: T3 Code lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two T3 Code machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.
- **Plain HTTP on a LAN**: A link can use a machine's plain `http://` IP address in a private range (`10.x`, `172.16–31.x`, `192.168.x`) when it is the only kind of address offered. If you also offer an HTTPS, Tailscale, or T3 Connect address, as picking a machine from the list does when it has one, the link uses only that and never falls back to plain HTTP. Forget an existing encrypted link before switching to plain HTTP. Plain HTTP to any other address or hostname is refused, except loopback and Tailscale addresses. If the server sends its requests through a proxy, add the exact LAN address to `NO_PROXY` (ranges like `192.168.0.0/16` don't work). Otherwise the link's credentials pass through the proxy unencrypted.

### Link back to your desktop

When your local machine has no address the remote environment can reach, select it in the desktop app's **Link** dialog or an agent's link card. **Via desktop channel** uses your desktop connection to reach the local machine. Confirm the access level; Linked environments is enabled locally as part of the confirmation.

Keep the desktop app running and connected to the remote environment. Its channel resumes when you reconnect after restarting the app. Turn it off in **Settings → Environments**, or **Forget** the link on the remote environment. You can also revoke the link's session in the local machine's **Sharing & access**.

Delegated threads still run on the local machine, using its providers, skills and tools. A remote checkpoint does not undo their changes. Reading linked threads works through the channel; pairing another client directly and moving a thread with its Git work require a reachable address.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update T3 Code on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update T3 Code on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `kode auth --help`.

The page covers every environment at once. It lists each client once, with when it last connected to each environment, followed by the pairing links still open. Pick one environment at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval** and the managed tunnel, change every environment shown that allows it. A switch is off and says "Mixed" while environments differ; turning it on turns it on everywhere. Most phones can turn a tunnel off but not on again, so the app asks first.

Open a device to revoke it on every environment shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other machines have to these environments. The app names any environment where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because Kode can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `kode pair`, `kode auth pairing create`, or `kode auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `kode connect unlink` / `kode connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
