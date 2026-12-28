# Install Kode

Kode runs coding agents on your computer (or server) and lets you control them from the desktop app, web app, or mobile app. Install Kode on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch Kode first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Command line

Install the independent `kode` command to `~/.local/bin` from the Kode release repository (the original T3 Code installation is left alone):

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/rankangkang/kode/main/scripts/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/rankangkang/kode/main/scripts/install.ps1 | iex
```

The installer currently defaults to Kode `0.1.16-nightly.20261213.14`, a pre-release build. Set `T3CODE_CHANNEL=nightly` to follow the latest nightly at install time. An explicit `T3CODE_CHANNEL=stable` requires a stable release. Set `T3CODE_VERSION=<ver>` to override the channel and install an exact version. Environment variable names retain their compatibility spelling. The default Kode home is `~/.kode`.

| Task                          | Command                                                                   |
| ----------------------------- | ------------------------------------------------------------------------- |
| Start server and open web app | `kode` (or `kode ./my-project`)                                           |
| Start server without browser  | `kode serve`                                                              |
| Set up remote access          | `kode up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `kode service install` ([Background service](./background-service.md))    |
| Update                        | `kode update`                                                             |
| Reclaim database space        | `kode doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `kode uninstall`                                                          |

If `kode` reports a server is already running, connect with `kode pair` or pass a separate `--base-dir`. Run `kode --help` for all commands.

### Intel Macs

There is no standalone `kode` binary for Intel Macs—use the desktop app, or build a server from source with `vp` ([development runbook](https://github.com/rankangkang/kode/blob/main/docs/operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/rankangkang/kode
cd kode && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

## Desktop app

Download a matching Kode `.dmg`, `.exe`, or `.AppImage` from [Kode GitHub Releases](https://github.com/rankangkang/kode/releases). To build from source, follow the [Kode release runbook](https://github.com/rankangkang/kode/blob/main/docs/operations/03_release.md#kode-ssh-runtimes). The upstream T3 Code package-manager packages install T3 Code, not Kode.

### The `kode` command

The desktop app bundles the CLI and sets up its independent `kode` command on first launch (manage it under **Settings → About → kode command**). Use **Add to PATH** if needed, then open a new terminal. Run `kode app ../my-project` to open a folder in the desktop app.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). T3 Code manages its own server runtime inside WSL automatically. With **WSL only** on, the `kode` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

Kode publishes a signed sideload Android APK named `Kode-<version>-android.apk` under [Kode GitHub Releases](https://github.com/rankangkang/kode/releases). For iOS, use a re-signable unsigned IPA (see [Re-signable iOS builds](#re-signable-ios-builds)). The mobile app connects to a server on another machine via [remote access](./remote-access.md).

- Upstream T3 Code mobile apps are separate and are not Kode: [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824), [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code), and optional Android beta APKs under [T3 Code Android beta releases](https://github.com/pingdotgg/t3code/releases?q=android-beta-). QR codes in **Settings → About → Mobile app** point to these upstream apps. Upstream store builds work with both Stable and Nightly servers.
- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

### Re-signable iOS builds

Kode releases include an unsigned iOS IPA named `Kode-<version>-ios-unsigned.ipa`. It has no Apple signature or provisioning profile, so it cannot be installed as downloaded. Re-sign it with your own Apple ID and a bundle identifier unique to that account using a sideloading tool, then install it on your iPhone or iPad. Free Apple ID signatures expire after seven days.

Personal Team builds omit Widgets, the iOS share extension, App Groups, push notifications, native Sign in with Apple, and Associated Domains.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**. The mobile app lists each account once for all your environments: tap one, then an environment, to turn it on, sign in, or change its settings and environment variables. **Add provider** adds another account or provider to the environments you choose. If Codex, Claude or Antigravity is missing on an environment, you can install it there as you sign in. The same page updates a provider that is behind, or shows the command to run when T3 Code can't update that installation.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

- **Command**: If a CLI isn't on the server's `PATH` (common with version managers), set **Command** in the provider's settings.
- **Updates**: Select an outdated provider and click **Update** (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during T3 Code's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 t3 serve
```

| Provider     | Environment variable                   |
| ------------ | -------------------------------------- |
| Codex        | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how T3 Code works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating T3 Code](./updating.md): keep apps, servers, and providers up to date.
