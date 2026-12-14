// oxlint-disable effecttsgo/node-builtin-import -- exercises the release script with a local gh fixture.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Schema from "effect/Schema";

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Kode release publication", () => {
  it("refuses an older Stable before reserving its tag or promoting its draft, even if another release appeared during upload", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kode-release-order-"));
    try {
      NodeFS.writeFileSync(
        NodePath.join(root, "gh"),
        `#!/bin/sh
printf '%s\\n' "$*" >> "$FIXTURE/calls"
case "$1 $2" in
  "release view") cat "$FIXTURE/draft" 2>/dev/null ;;
  "api --paginate")
    if [ "$LATE_RELEASE" != 1 ] || [ -f "$FIXTURE/uploaded" ]; then printf 'v1.2.10\\n'; fi ;;
  "api repos/fixture/kode/git/ref/"*) exit 1 ;;
  "api --method") exit 0 ;;
  "release create") printf 'true' > "$FIXTURE/draft" ;;
  "release upload") touch "$FIXTURE/uploaded" ;;
  "release edit") printf 'false' > "$FIXTURE/draft" ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      for (const late of [false, true]) {
        NodeFS.writeFileSync(NodePath.join(root, "calls"), "");
        const result = NodeChildProcess.spawnSync(
          "bash",
          [NodePath.join(import.meta.dirname, "publish-kode-release.sh"), "fixture"],
          {
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH}`,
              FIXTURE: root,
              GITHUB_REPOSITORY: "fixture/kode",
              VERSION: "1.2.9",
              REF: "main-commit",
              RELEASE_CHANNEL: "stable",
              LATE_RELEASE: late ? "1" : "0",
            },
            encoding: "utf8",
          },
        );
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("must be newer");
        const calls = NodeFS.readFileSync(NodePath.join(root, "calls"), "utf8");
        expect(calls).not.toContain("release edit");
        expect(calls.includes("release upload")).toBe(late);
      }
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses the version's real release channel and refuses to publish arbitrary local versions", () => {
    const workflow = Schema.decodeSync(
      fromYaml(
        Schema.Struct({
          jobs: Schema.Struct({
            bundle: Schema.Struct({
              steps: Schema.Array(
                Schema.Struct({
                  id: Schema.optional(Schema.String),
                  run: Schema.optional(Schema.String),
                }),
              ),
            }),
            desktop: Schema.Struct({ with: Schema.Struct({ release_channel: Schema.String }) }),
          }),
        }),
      ),
    )(
      NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "../.github/workflows/kode-release.yml"),
        "utf8",
      ),
    );
    expect(workflow.jobs.desktop.with.release_channel).toBe(
      "${{ needs.bundle.outputs.release_channel }}",
    );
    const preflight = workflow.jobs.bundle.steps.find((step) => step.id === "release_config")?.run;
    expect(preflight).toBeDefined();
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kode-release-channel-"));
    try {
      const output = NodePath.join(root, "output");
      for (const [version, publish, expected] of [
        ["1.2.3", true, "stable"],
        ["1.2.3-nightly.20261201.1", true, "nightly"],
        ["1.2.3-preview.20261201.1", true, "preview"],
        ["1.2.3-kode.20261201", false, "preview"],
        ["1.2.3-kode.20261201", true, null],
      ] as const) {
        NodeFS.writeFileSync(output, "");
        const result = NodeChildProcess.spawnSync("bash", ["-c", preflight!], {
          env: {
            PATH: process.env.PATH,
            VERSION: version,
            PUBLISH: String(publish),
            GITHUB_OUTPUT: output,
            CSC_LINK: "fixture",
            CSC_KEY_PASSWORD: "fixture",
            APPLE_API_KEY: "fixture",
            APPLE_API_KEY_ID: "fixture",
            APPLE_API_ISSUER: "fixture",
          },
          encoding: "utf8",
        });
        if (expected === null) {
          expect(result.status).not.toBe(0);
        } else {
          expect(result.status, result.stderr).toBe(0);
          expect(NodeFS.readFileSync(output, "utf8").trim()).toBe(`channel=${expected}`);
        }
      }
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["stable", false],
    ["stable", true],
    ["nightly", false],
  ] as const)(
    "resumes a failed %s draft (annotated tag: %s) without changing its reserved commit or overwriting a published release",
    (channel, annotated) => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kode-release-test-"));
      try {
        NodeFS.writeFileSync(
          NodePath.join(root, "gh"),
          `#!/bin/sh
printf '%s\\n' "$*" >> "$FIXTURE/calls"
case "$1 $2" in
  "release view") cat "$FIXTURE/draft" ;;
  "api --paginate") exit 0 ;;
  "api repos/fixture/kode/commits/"*) cat "$FIXTURE/tag-commit" ;;
  "api repos/"*)
    if [ -f "$FIXTURE/tag" ]; then cat "$FIXTURE/tag"; else
      printf '{"message":"Not Found","status":"404"}\\n'
      exit 1
    fi ;;
  "api --method")
    printf '%s\\n' "$REF" > "$FIXTURE/tag"
    printf '%s\\n' "$REF" > "$FIXTURE/tag-commit" ;;
  "release create") printf 'true\\n' > "$FIXTURE/draft" ;;
  "release upload") [ "$FAIL_UPLOAD" != 1 ] ;;
  "release edit") printf 'false\\n' > "$FIXTURE/draft" ;;
  *) exit 1 ;;
esac
`,
          { mode: 0o755 },
        );
        if (annotated) {
          NodeFS.writeFileSync(NodePath.join(root, "tag"), "annotation-object");
          NodeFS.writeFileSync(NodePath.join(root, "tag-commit"), "commit-one");
        }
        const run = (ref: string, failUpload = false) =>
          NodeChildProcess.spawnSync(
            "bash",
            [NodePath.join(import.meta.dirname, "publish-kode-release.sh"), "fixture"],
            {
              env: {
                ...process.env,
                PATH: `${root}:${process.env.PATH}`,
                FIXTURE: root,
                GITHUB_REPOSITORY: "fixture/kode",
                VERSION: "1.2.3",
                REF: ref,
                RELEASE_CHANNEL: channel,
                FAIL_UPLOAD: failUpload ? "1" : "",
              },
              encoding: "utf8",
            },
          );
        const failed = run("commit-one", true);
        expect(failed.status).not.toBe(0);
        expect(NodeFS.existsSync(NodePath.join(root, "draft")), failed.stderr).toBe(true);
        expect(NodeFS.readFileSync(NodePath.join(root, "draft"), "utf8").trim()).toBe("true");
        expect(run("commit-two").stderr).toContain("different commit");
        const retry = run("commit-one");
        expect(retry.status, retry.stderr).toBe(0);
        expect(run("commit-one").stderr).toContain("already published");
        const calls = NodeFS.readFileSync(NodePath.join(root, "calls"), "utf8").split("\n");
        expect(calls.filter((line) => line.startsWith("api --method POST"))).toHaveLength(
          annotated ? 0 : 1,
        );
        expect(calls.filter((line) => line.startsWith("release create "))).toHaveLength(1);
        expect(calls.filter((line) => line.startsWith("release upload "))).toHaveLength(2);
        expect(calls.filter((line) => line.startsWith("release edit "))).toHaveLength(1);
        for (const call of calls.filter((line) => /^release (create|edit) /.test(line))) {
          expect(call).toContain(
            channel === "stable" ? "--latest --prerelease=false" : "--latest=false --prerelease",
          );
        }
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
