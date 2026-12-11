const { assertCommitOnDefaultBranch } = require("./check-nightly-release.cjs");
const { RELEASE_PACKAGE_FILES, setReleaseVersion } = require("./set-release-version.cjs");

const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

async function resolveKodeReleaseSource({ github, context }) {
  if (!context.ref.startsWith("refs/tags/")) return { sha: context.sha, version: "" };
  const version = context.ref.slice("refs/tags/v".length);
  if (!context.ref.startsWith("refs/tags/v") || !STABLE_VERSION.test(version)) {
    throw new Error("Stable release tags must use vX.Y.Z without a prerelease suffix.");
  }
  if (context.payload.deleted || context.payload.forced) {
    throw new Error("Release tags must be newly created, not moved or deleted.");
  }
  // The commits endpoint peels annotated tags as well as lightweight tags.
  const { data: commit } = await github.rest.repos.getCommit({
    ...context.repo,
    ref: context.ref,
  });
  const { data: original } = await github.rest.repos.getCommit({
    ...context.repo,
    ref: context.sha,
  });
  if (commit.sha !== original.sha) throw new Error("The release tag moved after this run started.");
  await assertCommitOnDefaultBranch({ github, context, sha: commit.sha });
  return { sha: commit.sha, version };
}

function compareStableVersions(left, right) {
  if (!STABLE_VERSION.test(left) || !STABLE_VERSION.test(right)) {
    throw new Error(`Expected stable versions, got ${left} and ${right}.`);
  }
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function assertStableVersionAdvances(version, publishedTags) {
  if (!STABLE_VERSION.test(version)) throw new Error(`Invalid Stable version: ${version}.`);
  for (const tag of publishedTags) {
    const published = tag.startsWith("v") ? tag.slice(1) : "";
    if (STABLE_VERSION.test(published) && compareStableVersions(version, published) <= 0) {
      throw new Error(`Stable ${version} must be newer than published ${tag}.`);
    }
  }
}

async function writebackKodeReleaseVersion({ github, context, core, version }) {
  if (!STABLE_VERSION.test(version))
    throw new Error("Only Stable versions can be written to main.");
  const branch = context.payload.repository.default_branch;
  if (branch !== "main") throw new Error("Kode releases require main as the default branch.");
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: head } = await github.rest.repos.getCommit({ ...context.repo, ref: branch });
    const tree = [];
    for (const path of RELEASE_PACKAGE_FILES) {
      const { data: file } = await github.rest.repos.getContent({
        ...context.repo,
        path,
        ref: head.sha,
      });
      if (file.type !== "file" || file.encoding !== "base64") {
        throw new Error(`Expected a manifest file at ${path}.`);
      }
      const source = Buffer.from(file.content, "base64").toString("utf8");
      const manifest = JSON.parse(source);
      const comparison = compareStableVersions(manifest.version, version);
      if (comparison > 0) {
        core.info(`main already has ${manifest.version}; skipping older release ${version}.`);
        return;
      }
      if (comparison === 0) continue;
      let content = setReleaseVersion(source, version);
      if (!manifest.t3codeUpstreamVersion?.trim()) {
        content = content.replace(
          /^( {2}"version": "[^"]*")(,?)$/m,
          `$1,\n  "t3codeUpstreamVersion": ${JSON.stringify(manifest.version)}$2`,
        );
      }
      tree.push({ path, mode: "100644", type: "blob", content });
    }
    if (tree.length === 0) {
      core.info(`main already records ${version}.`);
      return;
    }
    const { data: nextTree } = await github.rest.git.createTree({
      ...context.repo,
      base_tree: head.commit.tree.sha,
      tree,
    });
    const { data: commit } = await github.rest.git.createCommit({
      ...context.repo,
      message: `chore(release): record v${version}`,
      tree: nextTree.sha,
      parents: [head.sha],
    });
    try {
      await github.rest.git.updateRef({
        ...context.repo,
        ref: `heads/${branch}`,
        sha: commit.sha,
        force: false,
      });
      core.info(`Recorded v${version} on main at ${commit.sha}.`);
      return;
    } catch (error) {
      if (error.status !== 409 && error.status !== 422) throw error;
      const { data: current } = await github.rest.repos.getCommit({ ...context.repo, ref: branch });
      if (current.sha === head.sha) throw error;
      core.info("main advanced during version writeback; rebuilding on its latest commit.");
    }
  }
  throw new Error("main kept advancing; rerun the failed version writeback job.");
}

module.exports = {
  assertStableVersionAdvances,
  resolveKodeReleaseSource,
  writebackKodeReleaseVersion,
};
