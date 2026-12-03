// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build configs resolve the tag before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";

export const releasePackageFiles = [
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
] as const;

/**
 * A release is tagged on the commit it was built from, and the manifest bump lands on main
 * afterwards, so source at `vX.Y.Z` still carries the previous version. Server, web and desktop
 * builds must all resolve through here, or the client reports a different version than its server.
 */
export function resolveTaggedSourceVersion(repoRoot: string, manifestVersion: string): string {
  const git = (...args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: "pipe" });

  try {
    // Release jobs and the desktop packager write the version they build into the manifests.
    git("diff", "--quiet", "HEAD", "--", ...releasePackageFiles);
    const stableTags = git("tag", "--points-at", "HEAD")
      .split("\n")
      .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
    if (stableTags.length === 1) return stableTags[0]!.slice(1);
  } catch {
    // No Git, a source archive, or edited manifests: the manifest is the version.
  }
  return manifestVersion;
}

/**
 * Resolves the upstream T3 Code version this Kode build is based on.
 * Source manifests keep upstream's version so merges stay conflict-free; release scripts record it
 * in `t3codeUpstreamVersion` before overwriting `version` with Kode's release version.
 */
export function resolveUpstreamT3Version(
  manifest: { readonly version: string; readonly t3codeUpstreamVersion?: string | undefined },
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return (
    env.T3CODE_UPSTREAM_VERSION?.trim() ||
    manifest.t3codeUpstreamVersion?.trim() ||
    manifest.version.trim()
  );
}
