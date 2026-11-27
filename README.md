<p align="center">
  <img src="./assets/prod/logo.svg" width="80" height="80" alt="Kode logo" />
</p>

<h1 align="center">Kode</h1>

<p align="center">An open-source control plane for coding agents.</p>

> **Unofficial fork.** Kode is independently maintained, based on the MIT-licensed source code of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Kode brings coding agents on your machine into a single interface. Start a thread on your desktop and continue from a browser or phone.

It supports Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and [ACP](./docs/user/providers-acp.md) agents.

## Features

- Use your existing agent subscriptions and switch models between turns.
- Work locally or connect to another machine over your network.
- Review diffs, manage Git worktrees, commit changes, and open pull requests.
- Control the same projects and threads from desktop, web, and mobile clients.

## Development

Clone this repository and install [Vite+](https://viteplus.dev/guide/), which manages the required Node version.

```sh
git clone https://github.com/rankangkang/kode.git
cd kode
vp i
vp run dev
```

For desktop development, use `vp run dev:desktop`. See the [upstream development runbook](./docs/operations/00_development.md) and [architecture overview](./docs/internals/01_architecture.md) for technical details.

This is a source fork. Upstream downloads, hosted services, npm packages, and app-store listings are not Kode distributions. Independent release infrastructure has not been configured; build Kode from source.

## Documentation

- [Documentation index](./docs/README.md)
- [Provider setup](./docs/user/install.md#providers)
- [Source control](./docs/user/source-control.md)
- [Architecture](./docs/internals/01_architecture.md)

The inherited documentation describes the upstream project; its official services, distribution URLs, and setup instructions may not apply to Kode.

## Contributing

Report Kode-specific issues in [this repository](https://github.com/rankangkang/kode/issues). For upstream development, consult the original project's [contribution guidelines](./CONTRIBUTING.md).

## License and attribution

Kode is derived from [pingdotgg/t3code](https://github.com/pingdotgg/t3code). The original copyright notice and [MIT License](./LICENSE) are retained. The license covers the source code, not T3 Tools, Inc.'s trademarks or branding.

See the original project's [trademark and branding policy](./TRADEMARK.md). Kode is an unofficial project, not an official release of T3 Code.
