import { WorkspaceFileSystem } from "./workspace/WorkspaceFileSystem.ts";
import { it, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "./config.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import { KnownWorkspaces } from "./workspace/KnownWorkspaces.ts";
import { makeReaderLanguageSession } from "./readerLanguage.ts";

const testLayer = Layer.mergeAll(
  VcsProcess.layer,
  Layer.mock(WorkspaceFileSystem)({
    readFile: ({ cwd, relativePath }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const contents = yield* fs.readFileString(cwd + "/" + relativePath);
        return { relativePath, contents, byteLength: contents.length, truncated: false };
      }).pipe(Effect.provide(NodeServices.layer), Effect.orDie),
  }),
  ServerConfig.layerTest(".", { prefix: "reader-snapshot-config-" }),
  Layer.mock(KnownWorkspaces)({ assertContains: () => Effect.void }),
).pipe(Layer.provideMerge(NodeServices.layer));

it.live("reads a deleted caller and resolves its definition against the pinned commit", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const proc = yield* VcsProcess.VcsProcess;
    const git = (...args: string[]) => proc.run({ operation: "test", command: "git", cwd, args });
    yield* git("init", "-q");
    const contents = 'import { value } from "./lib";\nexport const answer = value();';
    yield* fs.writeFileString(cwd + "/caller.ts", contents);
    yield* fs.writeFileString(cwd + "/lib.ts", "export function value(){return 42}");
    yield* fs.writeFileString(cwd + "/tsconfig.json", "{}");
    yield* git("add", ".");
    yield* git(
      "-c",
      "user.name=reader",
      "-c",
      "user.email=reader@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "before",
    );
    yield* fs.remove(cwd + "/caller.ts");
    yield* fs.writeFileString(cwd + "/lib.ts", "export const changed = true;");
    const session = yield* makeReaderLanguageSession();
    const doc = yield* session.read({ cwd, path: "caller.ts", revision: "HEAD" });
    assert.strictEqual(doc.contents, contents);
    const locations = yield* session.query({
      cwd,
      path: "caller.ts",
      revision: doc.revision,
      contents,
      line: 2,
      column: 24,
      kind: "definition",
    });
    assert.strictEqual(locations.length, 1);
    assert.deepInclude(locations[0], { path: "lib.ts", line: 1, column: 17, label: "lib.ts" });
    assert.isFalse(yield* fs.exists(cwd + "/caller.ts"));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("queries clean documents by version and uses the requesting client's unsaved text", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const contents = "export function first(){}\nexport function second(){}\nfirst();";
    yield* fs.writeFileString(cwd + "/entry.ts", contents);
    yield* fs.writeFileString(cwd + "/tsconfig.json", "{}");
    const session = yield* makeReaderLanguageSession();
    const request = { cwd, path: "entry.ts", kind: "definition" as const, line: 3, column: 2 };
    const clean = yield* session.query({ ...request, contentHash: Hash.string(contents) });
    assert.strictEqual(clean[0]?.line, 1);
    const dirty = yield* session.query({
      ...request,
      contents: contents.replace("first();", "second();"),
    });
    assert.strictEqual(dirty[0]?.line, 2);
    const restored = yield* session.query({ ...request, contentHash: Hash.string(contents) });
    assert.strictEqual(restored[0]?.line, 1);
    const stale = yield* Effect.flip(
      session.query({ ...request, contentHash: Hash.string("old") }),
    );
    assert.include(stale.message, "changed");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
