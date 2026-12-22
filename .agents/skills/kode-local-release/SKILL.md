---
name: kode-local-release
description: Publish or adopt a Kode build on local desktop and iOS targets. Use when asked to cut or finish a Kode Nightly/Stable release locally, combine a local build with GitHub Actions artifacts, or update and smoke-test the installed desktop app, iOS simulators, or a connected iPhone. Not for ordinary feature development, CI-only checks, or upstream source sync.
---

# Kode Local Release

GitHub Actions is the release source of truth. Use this workflow to decide whether a local build is actually needed, finish a missing release without creating a duplicate, and roll the verified build onto local desktop and iOS targets.

Read the [Kode release runbook](../../../docs/operations/03_release.md#kode-ssh-runtimes) before manually building or publishing. Use [test-t3-app](../test-t3-app/SKILL.md) or [test-t3-mobile](../test-t3-mobile/SKILL.md) when verification needs their browser or device workflows.

## Decide Whether to Build

1. Confirm the repository, `HEAD`, worktree state, and that `origin` points to `rankangkang/kode`.
2. Check GitHub Actions for the exact commit before starting a build:
   - the `Kode release` run and whether it published a release;
   - the `Retry Kode Nightly macOS jobs` run if `Kode release` failed on runner allocation;
   - the matching GitHub Release assets and, for Nightly, `update-feed/nightly.json`.
3. Reuse an already-published release for the exact commit. If CI is still running or a retry is pending, do not start a competing build unless the user explicitly asks to bypass the wait.
4. Build locally only when CI cannot produce the release, a required artifact is missing, retries are exhausted, or the user explicitly asks for a local fallback.

When a local build is needed:

- Use the same commit and version as the workflow. Do not create a second version, tag, or release for the same commit.
- Build only the missing artifacts and reuse matching GitHub Actions artifacts. Keep matching CLI archives and `SHA256SUMS` with desktop packages.
- Publish the complete asset set together through the existing release workflow or `scripts/publish-kode-release.sh`. If a draft exists, finish that draft instead of creating another release.
- Verify the final release and update feed. For Nightly, `update-feed/nightly.json` must point to the published version; never delete the `update-feed` release.

## Roll Out Locally

Prefer the published GitHub release artifact over a fresh local build. Before installing, verify the version or tag, checksums, and macOS signature or notarization of the artifact you are about to use.

- **Desktop:** Update the installed Kode app from the verified package while preserving its bundle identifier and signing identity. Do not uninstall the app or change its bundle ID or signing team. Never quit a running Kode app that is hosting the current session; replace the bundle safely, verify the installed version and code signature, and report if a later restart is still required.
- **iOS simulators:** Install the build matching the checkout's native fingerprint with `vp run mobile:install ios <device-id>`. Verify the simulator is on the expected build and fingerprint.
- **Physical iPhone:** Build a signed Release app from the same commit with the existing bundle identifier and signing identity, targeting the connected device. Overwrite-install to preserve app data. Do not uninstall the existing app to change signing identity.
- Discover device IDs, signing teams, and provisioning profiles from the local environment. Never commit personal device IDs, team IDs, or local paths to this repository.
- Do not trigger EAS production, TestFlight, App Store submission, or Android release work unless the user explicitly asks for it.

## Smoke, Clean Up, and Report

- Smoke-test the installed desktop app and each updated iOS target. Use the device tools and existing test skills when available. If a device is locked, unavailable, or cannot be driven, stop that check and report the exact blocker instead of claiming full verification.
- Stop only services, Metro instances, and background tasks started in this turn. Use retained sessions or captured PIDs; never kill a process matched by name.
- Remove temporary downloads, staged builds, and disposable dev state created in this turn. Remove a worktree only after verifying it is clean and its commit is merged.
- Report the commit, release version or tag, whether the build came from GitHub Actions or a local fallback, which targets were updated and smoke-tested, and what was skipped.

## Boundaries

- Do not silently publish or replace a user's installed apps after an ordinary merge or source sync; require a clear release or local-update request.
- If the user wants an unpublished local test build, follow the release runbook's unpublished-local-build path and never publish it or change the update feed.
- Do not hand-assemble a release or invent a new version when CI already covers the commit.
- Do not add a new release script or workflow for this process; reuse the existing release runbook, workflows, and packaging scripts.
