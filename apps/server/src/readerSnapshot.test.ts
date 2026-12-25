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
import * as ReaderLanguageServers from "./readerLanguageServers.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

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
  Layer.mock(ServerSettingsService)({ getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) }),
  Layer.mock(KnownWorkspaces)({ assertContains: () => Effect.void }),
).pipe(Layer.provideMerge(NodeServices.layer));

const makeSession = (connectionScope?: Scope.Scope) =>
  makeReaderLanguageSession(connectionScope).pipe(Effect.provide(ReaderLanguageServers.layer));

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
    const session = yield* makeSession();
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

it.live("applies changes to an active custom server without reconnecting the editor", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const executable = yield* HostProcess.ExecutablePath;
    const cwd = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(cwd, "first.py"), "def first(): pass");
    yield* fs.writeFileString(path.join(cwd, "entry.demo"), "first()");
    const fixture = yield* path.fromFileUrl(
      new URL("./readerLanguageServer.fixture.mjs", import.meta.url),
    );
    const custom = {
      kind: "custom" as const,
      enabled: true,
      name: "Test custom server",
      languageId: "python",
      extensions: [".demo"],
      command: executable,
      args: [fixture],
    };
    let current: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      editorLanguageServers: { "custom-demo": custom },
    };
    yield* Effect.gen(function* () {
      const connectionScope = yield* Effect.scope;
      const session = yield* Effect.scoped(makeSession(connectionScope));
      const request = { cwd, path: "entry.demo", kind: "definition" as const, line: 1, column: 2 };
      assert.strictEqual((yield* session.query(request))[0]?.path, "first.py");
      current = {
        ...current,
        editorLanguageServers: { "custom-demo": { ...custom, enabled: false } },
      };
      assert.include(
        (yield* Effect.flip(session.query(request))).message,
        "No enabled language server",
      );
      current = { ...current, editorLanguageServers: { "custom-demo": custom } };
      assert.strictEqual((yield* session.query(request))[0]?.path, "first.py");
      current = {
        ...current,
        editorLanguageServers: {
          "custom-demo": { ...custom, command: path.join(cwd, "missing-server") },
        },
      };
      assert.include((yield* Effect.flip(session.query(request))).message, "was not found");
    }).pipe(
      Effect.provide(
        Layer.mock(ServerSettingsService)({ getSettings: Effect.sync(() => current) }),
      ),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
    );
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("queries clean documents by version and uses the requesting client's unsaved text", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const contents = "export function first(){}\nexport function second(){}\nfirst();";
    yield* fs.writeFileString(cwd + "/entry.ts", contents);
    yield* fs.writeFileString(cwd + "/tsconfig.json", "{}");
    const session = yield* makeSession();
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
    const refreshed = yield* session.query(request);
    assert.strictEqual(refreshed[0]?.line, 1);
    const stale = yield* Effect.flip(
      session.query({ ...request, contentHash: Hash.string("old") }),
    );
    assert.include(stale.message, "changed");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live(
  "switches language servers in the same worktree and queries the caller's current text",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const env = yield* HostProcess.Environment;
      const executable = yield* HostProcess.ExecutablePath;
      const cwd = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(cwd, "first.py"), "def first(): pass");
      yield* fs.writeFileString(path.join(cwd, "second.py"), "def second(): pass");
      yield* fs.writeFileString(path.join(cwd, "entry.py"), "first()");
      yield* fs.writeFileString(path.join(cwd, "tsconfig.json"), "{}");
      const tsContents = "function run(){}\nrun();";
      yield* fs.writeFileString(path.join(cwd, "entry.ts"), tsContents);
      const fixture = yield* path.fromFileUrl(
        new URL("./readerLanguageServer.fixture.mjs", import.meta.url),
      );
      yield* Effect.gen(function* () {
        const session = yield* makeSession();
        const tsRequest = {
          cwd,
          path: "entry.ts",
          kind: "definition" as const,
          line: 2,
          column: 2,
          contents: tsContents,
        };
        const request = {
          cwd,
          path: "entry.py",
          kind: "definition" as const,
          line: 1,
          column: 2,
          contentHash: Hash.string("first()"),
        };
        assert.strictEqual((yield* session.query(tsRequest))[0]?.line, 1);
        const first = yield* session.query(request);
        assert.deepEqual(
          first.map((location) => location.path),
          ["first.py"],
        );
        const second = yield* session.query({ ...request, contents: "second()" });
        assert.deepEqual(
          second.map((location) => location.path),
          ["second.py"],
        );
        const unsupported = yield* Effect.flip(
          session.query({ ...request, kind: "implementation" }),
        );
        assert.include(unsupported.message, "does not support");
        const snapshot = yield* Effect.flip(
          session.query({ ...request, revision: "a".repeat(40) }),
        );
        assert.include(snapshot.message, "Git revisions");
        assert.strictEqual((yield* session.query(tsRequest))[0]?.line, 1);
      }).pipe(
        Effect.provideService(HostProcess.Environment, {
          ...env,
          KODE_LANGUAGE_SERVERS: JSON.stringify([
            {
              name: "Test Python server",
              languageId: "python",
              extensions: [".py"],
              command: executable,
              args: [fixture],
            },
          ]),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
