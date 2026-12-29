const assert = require("node:assert/strict");
const { existsSync, globSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const { setMobileVersion } = require("./set-mobile-version.cjs");
const { RELEASE_PACKAGE_FILES, setReleaseVersion } = require("./set-release-version.cjs");
const { writebackKodeReleaseVersion } = require("./kode-release.cjs");

const repoRoot = join(__dirname, "../..");
const read = (path) => readFileSync(join(__dirname, "..", path), "utf8");

function jobs(path) {
  const body = read(path).split(/^jobs:\n/m)[1];
  const found = {};
  for (const block of body.split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) found[name] = block;
  }
  return found;
}

const steps = (block) => block.split(/^ {4,6}- /m).slice(1);
const runsProjectCode = (block) =>
  /setup-vp@|setup-ci-deps|eas-local-build|expo-github-action|\b(?:vp|pnpm|npm|npx|eas) /.test(
    block,
  );

function localUses(source) {
  const lines = source.split("\n");
  const uses = [];
  for (let index = 0; index < lines.length; index++) {
    const match = /^(\s*)(?:- )?uses: \.\/(\.github\/(?:workflows|actions)\/[\w./-]+)\s*$/.exec(
      lines[index],
    );
    if (!match) continue;
    const indent = match[1].length + (match[0].trimStart().startsWith("- ") ? 2 : 0);
    const inputs = [];
    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      const line = lines[cursor];
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const lineIndent = line.length - line.trimStart().length;
      if (lineIndent < indent) break;
      if (lineIndent !== indent || !/^with:\s*$/.test(line.trim())) continue;
      let inputIndent;
      for (let inner = cursor + 1; inner < lines.length; inner++) {
        const candidate = lines[inner];
        if (!candidate.trim() || candidate.trim().startsWith("#")) continue;
        const candidateIndent = candidate.length - candidate.trimStart().length;
        if (candidateIndent <= indent) break;
        inputIndent ??= candidateIndent;
        if (candidateIndent !== inputIndent) continue;
        const input = /^([\w-]+):/.exec(candidate.trim())?.[1];
        if (input) inputs.push(input);
      }
      break;
    }
    uses.push({ path: match[2], inputs });
  }
  return uses;
}

function readInputMap(lines, inputsIndex) {
  const inputsIndent = lines[inputsIndex].length - lines[inputsIndex].trimStart().length;
  const entries = new Map();
  let current;
  for (let index = inputsIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= inputsIndent) break;
    if (indent === inputsIndent + 2) {
      const name = /^([\w-]+):\s*$/.exec(line.trim())?.[1];
      if (name) {
        current = { required: false };
        entries.set(name, current);
      }
    } else if (current && indent === inputsIndent + 4) {
      if (/^required:\s*true\s*$/.test(line.trim())) current.required = true;
    }
  }
  return entries;
}

function workflowCallInputs(source) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^  workflow_call:\s*$/.test(line));
  if (start === -1) return new Map();
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= 2) break;
    if (indent === 4 && /^inputs:\s*$/.test(line.trim())) return readInputMap(lines, index);
  }
  return new Map();
}

function actionInputs(source) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^inputs:\s*$/.test(line));
  return start === -1 ? new Map() : readInputMap(lines, start);
}

test("local CI references exist and match reusable workflow and action inputs", () => {
  const files = globSync([".github/workflows/*.yml", ".github/actions/**/action.yml"], {
    cwd: repoRoot,
  });
  const workflowInputs = new Map();
  for (const file of files.filter((path) => path.startsWith(".github/workflows/"))) {
    workflowInputs.set(file, workflowCallInputs(readFileSync(join(repoRoot, file), "utf8")));
  }

  for (const file of files) {
    const source = readFileSync(join(repoRoot, file), "utf8");
    for (const reference of localUses(source)) {
      const target = reference.path.startsWith(".github/workflows/")
        ? reference.path
        : `${reference.path}/action.yml`;
      assert.ok(existsSync(join(repoRoot, target)), `${file} uses missing ${reference.path}`);
      const declared = reference.path.startsWith(".github/workflows/")
        ? (workflowInputs.get(reference.path) ?? new Map())
        : actionInputs(readFileSync(join(repoRoot, target), "utf8"));
      for (const input of reference.inputs) {
        assert.ok(
          declared.has(input),
          `${file} passes unknown input ${input} to ${reference.path}`,
        );
      }
      for (const [input, config] of declared) {
        assert.ok(
          !config.required || reference.inputs.includes(input),
          `${file} omits required input ${input} for ${reference.path}`,
        );
      }
    }

    const scriptReference =
      /(?<![/A-Za-z0-9_.-])(?:\$GITHUB_WORKSPACE\/|\.\/)?((?:\.github\/(?:scripts|actions)|scripts)\/[A-Za-z0-9_./-]+)/g;
    for (const match of source.matchAll(scriptReference)) {
      const raw = match[1];
      const following = source[match.index + match[0].length] ?? "";
      if (following === "*" || /[*{}$]/.test(raw)) continue;
      const path = raw.endsWith(".") ? raw.slice(0, -1) : raw;
      if (path.startsWith("scripts/node_modules/")) continue;
      const exists =
        existsSync(join(repoRoot, path)) ||
        globSync(`apps/*/${path}`, { cwd: repoRoot }).length > 0;
      assert.ok(exists, `${file} references missing ${path}`);
    }
  }
});

test("Kode requires macOS signing without requiring unavailable Windows signing", () => {
  const desktop = read("workflows/release-desktop.yml");
  const requireMac = /- name: Require macOS signing[\s\S]*?exit 1\n {10}fi/.exec(desktop)?.[0];
  assert.ok(requireMac, "stable and nightly releases require macOS signing");
  assert.match(requireMac, /inputs\.platform == 'mac'/);
  assert.doesNotMatch(requireMac, /AZURE_|inputs\.platform == 'win'/);
  assert.match(desktop, /-Filter 'Kode\*\.exe'/);
  assert.doesNotMatch(desktop, /T3 Code\*\.exe/);
});

test("the web preview gives the Vercel token to the deploy step only, after an install without lifecycle scripts", () => {
  const deploy = jobs("workflows/web-preview.yml").deploy;
  assert.doesNotMatch(deploy.split(/^ {4}steps:\n/m)[0], /secrets\./);
  const withSecrets = steps(deploy).filter((step) => step.includes("secrets."));
  assert.equal(withSecrets.length, 1);
  assert.match(withSecrets[0], /name: Deploy preview/);
  assert.match(deploy, /run-install: \|\n {12}args:\n {14}- --ignore-scripts\n/);
});

const mobileWorkflows = [
  "workflows/mobile-eas-preview.yml",
  "workflows/mobile-eas-preview-build.yml",
  "workflows/mobile-eas-production.yml",
  "workflows/mobile-eas-production-build.yml",
  "workflows/mobile-nitro-cd.yml",
];

for (const path of mobileWorkflows) {
  test(`${path}: no job that installs or builds can push to the repository`, () => {
    for (const [name, block] of Object.entries(jobs(path))) {
      if (/^ {4}uses: /m.test(block)) continue;
      const writes = /contents: write|write-all|record-build-tag|create-github-app-token/.test(
        block,
      );
      assert.match(block, /^ {4}permissions:\n/m, `${name} declares its permissions`);
      assert.ok(!(writes && runsProjectCode(block)), `${name} holds a write token and runs code`);
    }
  });
}

test("jobs that push run this workflow's own actions", () => {
  for (const file of mobileWorkflows) {
    for (const [name, block] of Object.entries(jobs(file))) {
      if (!/contents: write|create-github-app-token/.test(block)) continue;
      const jobSteps = steps(block);
      const checkout = jobSteps.findIndex((step) => /^ +ref: .*\b(?:inputs|needs)\./m.test(step));
      if (checkout === -1) continue;
      const local = jobSteps.slice(checkout).filter((step) => /^ +uses: \.\//m.test(step));
      assert.equal(local.length, 0, `${file} ${name} runs a local action from another checkout`);
    }
  }
});

test("release deploys give the Vercel token to the deploy step only", () => {
  const all = jobs("workflows/release.yml");
  for (const name of ["build_web", "build_marketing"]) {
    assert.doesNotMatch(all[name].split(/^ {4}steps:\n/m)[0], /secrets\.VERCEL/);
    const withToken = steps(all[name]).filter((step) => step.includes("secrets.VERCEL_TOKEN"));
    assert.equal(withToken.length, 1);
    assert.match(withToken[0], /name: Build staged deployment/);
  }
});

test("the version override token covers this repository only", () => {
  const { version, production } = jobs("workflows/mobile-eas-production.yml");
  const mint = steps(version).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.doesNotMatch(production, /RELEASE_APP|create-github-app-token/);
});

test("the release version bump is pushed by a job that installs nothing, with a token for this repository only", () => {
  const { finalize } = jobs("workflows/release.yml");
  const mint = steps(finalize).find((step) => step.includes("create-github-app-token"));
  assert.doesNotMatch(mint, /^\s+(?:owner|repositories):/m);
  assert.match(mint, /^\s+permission-contents: write$/m);
  assert.ok(!runsProjectCode(finalize), "finalize holds a write token and runs code");
  assert.match(finalize, /run: node \.github\/scripts\/set-release-version\.cjs /);
});

test("Kode version writeback runs only after a published Stable, without dependencies or signing secrets", () => {
  const { writeback } = jobs("workflows/kode-release.yml");
  assert.match(writeback, /^ {4}needs: \[bundle, collect\]$/m);
  assert.match(
    writeback,
    /if: needs\.bundle\.outputs\.publish == 'true' && needs\.bundle\.outputs\.release_channel == 'stable'/,
  );
  assert.match(writeback, /contents: write/);
  assert.doesNotMatch(writeback, /secrets\.|create-github-app-token|persist-credentials: true/);
  assert.ok(!runsProjectCode(writeback), "writeback installs no dependency code");
});

test("Kode Stable publication requires CI on the same commit and gives CI no release secrets", () => {
  const { verify_ci, collect } = jobs("workflows/kode-release.yml");
  assert.match(verify_ci, /uses: \.\/\.github\/workflows\/ci.yml/);
  assert.doesNotMatch(verify_ci, /secrets:|contents: write/);
  assert.match(collect, /needs: \[changes, bundle, desktop, android, ios, verify_ci\]/);
  assert.match(collect, /needs\.android\.result == 'success'/);
  assert.match(collect, /needs\.ios\.result == 'success'/);
  assert.match(collect, /needs\.verify_ci\.result == 'success'/);
  assert.match(collect, /!cancelled\(\)/);
  const ci = read("workflows/ci.yml");
  assert.match(ci, /^ {2}workflow_call:/m);
  assert.doesNotMatch(ci, /runs-on: blacksmith-/);
});

test("Kode Android APK builds with read-only repository permissions", () => {
  const { android } = jobs("workflows/kode-release.yml");
  assert.match(android, /permissions:\n {6}actions: read\n {6}contents: read/);
  assert.doesNotMatch(android, /contents: write/);
});

test("Kode iOS unsigned IPA builds with read-only repository permissions", () => {
  const { ios, collect } = jobs("workflows/kode-release.yml");
  assert.match(ios, /^ {4}runs-on: xcode-27$/m);
  assert.match(ios, /permissions:\n {6}actions: read\n {6}contents: read/);
  assert.doesNotMatch(ios, /contents: write|secrets\./);
  assert.match(ios, /T3CODE_IOS_PERSONAL_TEAM=1/);
  assert.match(ios, /CODE_SIGNING_ALLOWED=NO/);
  assert.match(ios, /name: kode-ios-unsigned-ipa/);
  assert.match(collect, /name: kode-ios-unsigned-ipa/);
  assert.match(collect, /Kode-\$VERSION-ios-unsigned\.ipa/);
});

test("Kode Nightly retry covers unassigned hosted macOS desktop and iOS jobs", () => {
  const { retry } = jobs("workflows/kode-nightly-retry.yml");
  assert.match(retry, /job\.labels\.includes\('macos-26'\)/);
  assert.match(retry, /job\.labels\.includes\('xcode-27'\) && job\.name === 'ios'/);
});

test("Kode version writeback preserves concurrent main changes, upstream identity, and newer versions", async () => {
  const manifests = Object.fromEntries(
    RELEASE_PACKAGE_FILES.map((path, index) => [
      path,
      `${JSON.stringify(
        {
          name: path,
          version: "0.1.15",
          ...(index === 0 ? { t3codeUpstreamVersion: "0.1.12" } : {}),
          scripts: { test: "keep" },
        },
        null,
        2,
      )}\n`,
    ]),
  );
  const snapshots = new Map([["main-original", manifests]]);
  let head = "main-original";
  let pendingTree;
  let pendingCommit;
  let creates = 0;
  let race = true;
  let blocked = false;
  const options = {
    version: "0.1.16",
    context: {
      repo: { owner: "fixture", repo: "kode" },
      payload: { repository: { default_branch: "main" } },
    },
    core: { info() {} },
    github: {
      rest: {
        repos: {
          async getCommit({ ref }) {
            assert.equal(ref, "main");
            return { data: { sha: head, commit: { tree: { sha: head } } } };
          },
          async getContent({ path, ref }) {
            return {
              data: {
                type: "file",
                encoding: "base64",
                content: Buffer.from(snapshots.get(ref)[path]).toString("base64"),
              },
            };
          },
        },
        git: {
          async createTree({ base_tree, tree }) {
            assert.deepEqual(
              tree.map(({ path }) => path),
              RELEASE_PACKAGE_FILES,
            );
            pendingTree = {
              ...snapshots.get(base_tree),
              ...Object.fromEntries(tree.map(({ path, content }) => [path, content])),
            };
            return { data: { sha: "new-tree" } };
          },
          async createCommit({ parents }) {
            creates++;
            pendingCommit = { parent: parents[0], tree: pendingTree };
            return { data: { sha: `writeback-${creates}` } };
          },
          async updateRef({ ref, force, sha }) {
            assert.deepEqual({ ref, force }, { ref: "heads/main", force: false });
            if (race) {
              race = false;
              const changed = JSON.parse(manifests[RELEASE_PACKAGE_FILES[0]]);
              changed.scripts.test = "concurrent-edit";
              head = "main-advanced";
              snapshots.set(head, {
                ...manifests,
                [RELEASE_PACKAGE_FILES[0]]: `${JSON.stringify(changed, null, 2)}\n`,
                "docs/new.md": "concurrent documentation",
              });
            }
            if (pendingCommit.parent !== head || blocked)
              throw Object.assign(new Error("rejected"), { status: 422 });
            snapshots.set(sha, pendingCommit.tree);
            head = sha;
          },
        },
      },
    },
  };
  await writebackKodeReleaseVersion(options);
  assert.equal(creates, 2);
  assert.equal(pendingCommit.parent, "main-advanced");
  const result = snapshots.get(head);
  assert.equal(result["docs/new.md"], "concurrent documentation");
  assert.equal(JSON.parse(result[RELEASE_PACKAGE_FILES[0]]).scripts.test, "concurrent-edit");
  for (const [index, path] of RELEASE_PACKAGE_FILES.entries()) {
    const manifest = JSON.parse(result[path]);
    assert.equal(manifest.version, "0.1.16");
    assert.equal(manifest.t3codeUpstreamVersion, index === 0 ? "0.1.12" : "0.1.15");
  }
  await writebackKodeReleaseVersion(options);
  await writebackKodeReleaseVersion({ ...options, version: "0.1.9" });
  assert.equal(creates, 2, "a rerun or an older release creates no extra commit");
  blocked = true;
  await assert.rejects(writebackKodeReleaseVersion({ ...options, version: "0.1.17" }), /rejected/);
  assert.equal(head, "writeback-2", "a protected main is never overwritten");
  await assert.rejects(
    writebackKodeReleaseVersion({ ...options, version: "0.1.17-nightly.20261211.1" }),
    /Only Stable/,
  );
});

const forkPreview = jobs("workflows/mobile-eas-preview-fork.yml");
const forkPreviewScript = (id) =>
  new (Object.getPrototypeOf(async () => {}).constructor)(
    "github",
    "context",
    "core",
    steps(forkPreview.request)
      .find((step) => step.startsWith(`id: ${id}\n`))
      .split(/^ {10}script: \|\n/m)[1]
      .split(/^ {0,11}\S/m)[0]
      .replace(/^ {12}/gm, ""),
  );
const consume = forkPreviewScript("consume");
const pin = forkPreviewScript("pin");
const forkPreviewEnvironment = /^ {10}ENVIRONMENT: (\S+)$/m.exec(forkPreview.request)[1];

test("a fork preview is requested by a job that reads no secrets and checks out nothing", () => {
  const { request } = forkPreview;
  assert.doesNotMatch(request, /secrets\.|actions\/checkout|^ {4}environment:/m);
  assert.ok(!runsProjectCode(request), "request runs project code");
  assert.match(request, /^ {6}sha: \$\{\{ steps\.pin\.outputs\.sha \}\}$/m);
  const pinStep = steps(request).find((step) => step.startsWith("id: pin\n"));
  assert.match(pinStep, /^ {8}if: steps\.consume\.outputs\.consumed == 'true'$/m);
});

test("every fork preview job that reads a secret or runs the PR's code waits in the environment and builds the requested commit", () => {
  const { request: _request, comment, ...gated } = forkPreview;
  assert.deepEqual(Object.keys(gated), ["preview", "android-build", "ios-build"]);
  for (const [name, block] of Object.entries(gated)) {
    assert.match(block, /^ {4}needs: (?:request|\[request, preview\])$/m, name);
    assert.ok(
      block.includes(`\n    environment:\n      name: ${forkPreviewEnvironment}\n`),
      `${name} waits in ${forkPreviewEnvironment}`,
    );
    assert.doesNotMatch(block, /github\.event\.pull_request\.head/, name);
    const refs = Array.from(block.matchAll(/^ {10}ref: (.+)$/gm), (match) => match[1]);
    assert.deepEqual(refs, ["${{ needs.request.outputs.sha }}"], name);
    const jobSteps = steps(block);
    assert.match(jobSteps[0], /^name: Confirm the PR is still open\n/, name);
    assert.ok(jobSteps.findIndex((step) => /secrets\.|actions\/checkout/.test(step)) > 0, name);
  }
  assert.match(gated.preview, /^ {4}if: needs\.request\.outputs\.sha != ''$/m);
  assert.doesNotMatch(comment, /secrets\.|^ +ref: |github\.event\.pull_request\.head/m);
});

async function runPin(environment, sha = "a".repeat(40)) {
  const outputs = {};
  const written = { comments: [], summary: "", failed: "" };
  await pin(
    {
      async request(route, params) {
        assert.equal(route, "GET /repos/{owner}/{repo}/environments/{environment_name}");
        assert.equal(params.environment_name, forkPreviewEnvironment);
        if (!environment) throw Object.assign(new Error("missing"), { status: 404 });
        return { data: environment };
      },
      rest: { issues: { createComment: async ({ body }) => written.comments.push(body) } },
    },
    {
      repo: { owner: "example", repo: "app" },
      serverUrl: "https://github.example",
      runId: 99,
      payload: { sender: { login: "labeler" }, pull_request: { number: 7, head: { sha } } },
    },
    {
      setFailed: (message) => (written.failed = message),
      setOutput: (name, value) => (outputs[name] = value),
      summary: {
        addRaw(text) {
          written.summary += text;
          return this;
        },
        async write() {},
      },
    },
  );
  return { outputs, ...written };
}

test("a fork preview request names the commit where the reviewer reads it", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  const sha = "a".repeat(40);
  const reviewers = { type: "required_reviewers", reviewers: [{ type: "Team" }] };
  const named = await runPin({ protection_rules: [{ type: "branch_policy" }, reviewers] });
  assert.deepEqual(named.outputs, { sha });
  assert.equal(named.failed, "");
  assert.deepEqual(named.comments, [named.summary]);
  assert.ok(named.summary.includes(`https://github.example/example/app/pull/7/commits/${sha}`));
  assert.ok(named.summary.includes("https://github.example/example/app/actions/runs/99"));
  // Quoted, or YAML would end the title at the " #".
  assert.match(
    read("workflows/mobile-eas-preview-fork.yml"),
    /^run-name: "\$\{\{ .*format\('Mobile preview of #\{0\} at \{1\}', github\.event\.pull_request\.number, github\.event\.pull_request\.head\.sha\) \|\| '' \}\}"$/m,
  );
});

test("a fork preview request builds nothing unless the environment has required reviewers", async () => {
  process.env.ENVIRONMENT = forkPreviewEnvironment;
  for (const environment of [
    undefined,
    {},
    { protection_rules: [] },
    { protection_rules: [{ type: "branch_policy" }, { type: "wait_timer", wait_timer: 5 }] },
    { protection_rules: [{ type: "required_reviewers", reviewers: [] }] },
  ]) {
    const refused = await runPin(environment);
    assert.deepEqual([refused.outputs, refused.comments, refused.summary], [{}, [], ""]);
    assert.match(refused.failed, /no required reviewers/);
  }
  const noCommit = await runPin(
    { protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "User" }] }] },
    "main",
  );
  assert.deepEqual([noCommit.outputs, noCommit.comments], [{}, []]);
  assert.match(noCommit.failed, /no head commit/);
});

async function runConsume(permission, removeStatus, removed = []) {
  const outputs = {};
  await consume(
    {
      rest: {
        repos: {
          async getCollaboratorPermissionLevel({ username }) {
            assert.equal(username, "labeler");
            if (permission === undefined) throw Object.assign(new Error("denied"), { status: 403 });
            return { data: { permission } };
          },
        },
        issues: {
          async removeLabel(params) {
            if (removeStatus) throw Object.assign(new Error("gone"), { status: removeStatus });
            removed.push(params.name);
          },
        },
      },
    },
    {
      repo: { owner: "example", repo: "app" },
      payload: {
        sender: { login: "labeler" },
        label: { name: "deploy" },
        pull_request: { number: 7 },
      },
    },
    { info() {}, warning() {}, setOutput: (name, value) => (outputs[name] = value) },
  );
  return { outputs, removed };
}

for (const [permission, consumed] of [
  ["admin", "true"],
  ["maintain", "true"],
  ["write", "true"],
  ["triage", "false"],
  ["read", "false"],
  ["none", "false"],
]) {
  test(`a fork preview label from ${permission} access is removed and ${consumed === "true" ? "builds" : "builds nothing"}`, async () => {
    assert.deepEqual(await runConsume(permission), {
      outputs: { consumed },
      removed: ["deploy"],
    });
  });
}

test("a version override rewrites only the app version", () => {
  const config = read("../apps/mobile/app.config.ts");
  const next = setMobileVersion(config, "9.8.7");
  assert.match(next, /^ {2}version: repoEnv\.T3CODE_MOBILE_VERSION \?\? "9\.8\.7",$/m);
  assert.equal(setMobileVersion(next, "9.8.7"), next);
  assert.deepEqual(
    next.split("\n").filter((line, index) => line !== config.split("\n")[index]).length,
    1,
  );
  for (const version of ["", "1", "1.2.3.4", "1.2-beta", '1.2", extra: "x']) {
    assert.throws(() => setMobileVersion(config, version), /two or three dot-separated integers/);
  }
  assert.throws(() => setMobileVersion("export default {};", "1.2.3"), /Could not update/);
});

test("a release version bump rewrites only the version of each release manifest", () => {
  const listed = /releasePackageFiles = \[\n([^\]]+)\]/.exec(
    read("../scripts/lib/tagged-source-version.ts"),
  )[1];
  assert.deepEqual(
    RELEASE_PACKAGE_FILES,
    Array.from(listed.matchAll(/"([^"]+)"/g), (m) => m[1]),
  );
  for (const file of RELEASE_PACKAGE_FILES) {
    const manifest = read(`../${file}`);
    const next = setReleaseVersion(manifest, "98.7.6");
    assert.equal(JSON.parse(next).version, "98.7.6");
    assert.deepEqual(
      { ...JSON.parse(next), version: "" },
      { ...JSON.parse(manifest), version: "" },
    );
    assert.equal(setReleaseVersion(next, "98.7.6"), next);
    assert.deepEqual(
      next.split("\n").filter((line, index) => line !== manifest.split("\n")[index]).length,
      1,
    );
  }
  for (const version of ["", "1", "1.2", "v1.2.3", '1.2.3", "x": "y']) {
    assert.throws(() => setReleaseVersion('{\n  "version": "1.0.0"\n}\n', version), /Invalid/);
  }
  assert.equal(
    setReleaseVersion('{\n  "version": "1.0.0"\n}\n', "1.2.3-rc.1"),
    '{\n  "version": "1.2.3-rc.1"\n}\n',
  );
  assert.throws(() => setReleaseVersion('{\n  "name": "x"\n}\n', "1.2.3"), /exactly one/);
});
