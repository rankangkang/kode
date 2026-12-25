import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { resolveEditorOpenInput } from "./editor.ts";

type ResolveFlags = Parameters<typeof resolveEditorOpenInput>[0];

const flags = (
  file: string,
  overrides: Partial<Omit<ResolveFlags, "file">> = {},
): ResolveFlags => ({
  file,
  line: Option.none(),
  column: Option.none(),
  thread: Option.none(),
  ...overrides,
});

const resolve = (input: ResolveFlags, cwd: string, env: NodeJS.ProcessEnv = {}) =>
  resolveEditorOpenInput(input).pipe(
    Effect.provideService(HostProcess.Environment, env),
    Effect.provideService(HostProcess.WorkingDirectory, cwd),
  );

it.layer(NodeServices.layer)("Kode editor CLI", (it) => {
  it.effect("resolves relative paths and prefers --thread over T3CODE_THREAD_ID", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "kode-editor-cli-" });

      const fromEnv = yield* resolve(
        flags("src/App.tsx", { line: Option.some(12), column: Option.some(4) }),
        cwd,
        { T3CODE_THREAD_ID: " thread-env " },
      );
      assert.deepEqual(fromEnv, {
        path: path.resolve(cwd, "src/App.tsx"),
        line: 12,
        column: 4,
        threadId: ThreadId.make("thread-env"),
      });

      const fromFlag = yield* resolve(
        flags("src/App.tsx", {
          line: Option.some(12),
          column: Option.some(4),
          thread: Option.some(ThreadId.make("thread-flag")),
        }),
        cwd,
        { T3CODE_THREAD_ID: "thread-env" },
      );
      assert.equal(fromFlag.threadId, "thread-flag");
    }),
  );

  it.effect("does not require a thread when neither --thread nor T3CODE_THREAD_ID is set", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "kode-editor-cli-" });

      for (const env of [{}, { T3CODE_THREAD_ID: "  " }]) {
        const input = yield* resolve(flags("src/App.tsx"), cwd, env);
        assert.equal(input.path, path.resolve(cwd, "src/App.tsx"));
        assert.equal(input.threadId, undefined);
        assert.equal("line" in input, false);
        assert.equal("column" in input, false);
      }
    }),
  );

  it.effect("parses file:line and file:line:column shorthand", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "kode-editor-cli-" });

      assert.deepEqual(yield* resolve(flags("src/App.tsx:12"), cwd), {
        path: path.resolve(cwd, "src/App.tsx"),
        line: 12,
      });
      assert.deepEqual(yield* resolve(flags("src/App.tsx:12:4"), cwd), {
        path: path.resolve(cwd, "src/App.tsx"),
        line: 12,
        column: 4,
      });
      assert.deepEqual(yield* resolve(flags("src/App.tsx:12", { line: Option.some(5) }), cwd), {
        path: path.resolve(cwd, "src/App.tsx:12"),
        line: 5,
      });

      for (const invalid of [
        "src/App.tsx:0",
        "src/App.tsx:12:0",
        "src/App.tsx:0:4",
        "src/App.tsx:12:abc",
        ":12",
        "C:12",
      ]) {
        const input = yield* resolve(flags(invalid), cwd);
        assert.equal(input.path, path.resolve(cwd, invalid), invalid);
        assert.equal(input.line, undefined, invalid);
        assert.equal(input.column, undefined, invalid);
      }

      assert.deepEqual(yield* resolve(flags("C:\\repo\\App.tsx:12:4"), cwd), {
        path: path.resolve(cwd, "C:\\repo\\App.tsx"),
        line: 12,
        column: 4,
      });

      if ((yield* HostProcess.Platform) !== "win32") {
        const literalPath = path.resolve(cwd, "src/App.tsx:12:4");
        yield* fs.makeDirectory(path.dirname(literalPath), { recursive: true });
        yield* fs.writeFileString(literalPath, "export {}\n");
        const literal = yield* resolve(flags("src/App.tsx:12:4"), cwd);
        assert.deepEqual(literal, { path: literalPath });
      }
    }),
  );

  it.effect("rejects --column without --line", () =>
    Effect.gen(function* () {
      const error = yield* resolve(
        flags("src/App.tsx", { column: Option.some(4) }),
        "/work/site",
      ).pipe(Effect.flip);
      assert.equal(error._tag, "UserError");
      assert.equal(error.message, "--column requires --line.");
    }),
  );
});
