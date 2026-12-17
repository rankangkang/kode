# Sync Kode with T3 Code

The local `main` tracks Kode's `origin/main`. `upstream/main` tracks T3 Code. Start Kode feature branches from the local `main` and bring upstream updates through a dedicated sync branch.

Sync regularly, roughly every 1-2 weeks or 100-150 upstream commits, instead of accumulating a large merge.

## Writing fork-friendly changes

Balance upstream merge friction against code clarity—judge by change size and how often the touched area churns upstream rather than forcing a single pattern:

- **Edit in place for small or general changes.** Small bug fixes, backward-compatible contract extensions, and improvements that naturally belong in an upstream module should be edited directly. Do not invent wrapper layers or split tiny fragments just to avoid touching an upstream file.
- **Isolate substantial Kode-only logic and tests.** For larger fork-specific features or test suites, put the implementation and tests in separate sibling files and leave thin wiring in upstream-owned files—as long as the split remains clean and readable.
- **Keep private or org-specific integrations external.** Connect internal APIs, auth, or policies through neutral extension points (such as HTTP quota sources, MCP, or an external bridge service) rather than hardcoding them into the open-source core.
- **Avoid avoidable conflict traps.** Do not replace upstream-owned files with re-exports, avoid drive-by refactors or reordering of untouched upstream code, keep shipped migration IDs stable, and keep deliberately removed features (such as feedback or `GitHubStarPrompt`) removed when upstream edits them.

## Prepare the sync

Confirm `git remote get-url origin` points to `rankangkang/kode`. Add the upstream remote once per clone.

```sh
git remote add -t main --no-tags upstream https://github.com/pingdotgg/t3code.git
```

From a clean worktree, update the local `main` and fetch upstream.

```sh
git switch main &&
git pull --ff-only origin main &&
git fetch upstream &&
git status --short --branch
```

Continue with `main` aligned with `origin/main`. If `git merge-base --is-ancestor upstream/main main` succeeds, the sync is complete.

```sh
git switch -c "codex/sync-upstream-$(git rev-parse --short upstream/main)" &&
git merge --no-ff --no-commit upstream/main
```

## Resolve and verify

Resolve conflicts on the sync branch and stage the resolved files. Check for remaining conflicts with `git diff --name-only --diff-filter=U`. To abandon an in-progress merge, run `git merge --abort` on the sync branch.

- Keep migration IDs already shipped in Kode stable. Keep upstream filenames, imports and entries at their original IDs. The server and npm launcher use `kodeMigrationId` to account for Kode's two historical insertions. Use the persisted IDs in upgrade fixtures and verify the previous release upgrades without replaying migrations. Never reserve a high ID in the same table because the migrator skips everything below its latest recorded ID.
- Run `vp run i18n:merge` to merge unmerged translation catalogs by key, keep upstream additions, edits, and removals alongside Kode's brand strings, format the results, and stage them. If both sides changed the same key, the command leaves that catalog untouched and exits non-zero with the conflicting keys for manual resolution. Follow the [i18n guide](../internals/14_i18n.md#regenerating-catalogs) to regenerate catalogs if source strings change during conflict resolution.
- Review `git diff --cached upstream/main` for Kode's app name, icons, application IDs, local macOS signing, release configuration, SSH runtime home and product marker, and fork attribution.
- Follow the [client verification guidance](../../AGENTS.md#verifying) for user-visible changes.

```sh
vp run i18n:check &&
git commit -m "chore: sync T3 Code upstream into Kode" &&
vp run check:changed
```

If browser tests report a missing Chromium executable, install it with `node apps/web/node_modules/playwright/cli.js install --only-shell chromium`. On macOS, run tests with `TMPDIR` on a case-sensitive APFS volume if the Linux icon tests collapse filenames that differ only by case. APFS also preserves sparse files and subsecond timestamps used by server tests.

## Publish

From the verified sync branch, fast-forward Kode's `main` to retain the merge commit. Git uses that history to find the upstream revision included in the previous sync.

```sh
kode_sync_branch=$(git branch --show-current)
git fetch --no-tags origin main &&
git merge-base --is-ancestor origin/main "$kode_sync_branch" &&
git switch main &&
git merge --ff-only "$kode_sync_branch" &&
git push --no-follow-tags origin main
```

If local `main` or `origin/main` advances during the sync, merge the new commits into the sync branch and rerun the checks. Confirm `git ls-remote origin refs/heads/main` reports the local `main` commit.
