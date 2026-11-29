import { it, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as ServerConfig from "./config.ts";
import { makeReaderSnapshots } from "./readerSnapshot.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import { KnownWorkspaces } from "./workspace/KnownWorkspaces.ts";

const testLayer = Layer.mergeAll(
  VcsProcess.layer,
  ServerConfig.layerTest(".", { prefix: "reader-blame-config-" }),
  Layer.mock(KnownWorkspaces)({ assertContains: () => Effect.void }),
).pipe(Layer.provideMerge(NodeServices.layer));

it.live("reads committed, uncommitted, and historical blame", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const proc = yield* VcsProcess.VcsProcess;
    const git = (...args: string[]) => proc.run({ operation: "test", command: "git", cwd, args });
    yield* git("init", "-q");
    yield* fs.writeFileString(cwd + "/entry.ts", "export const answer = 42;\n");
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
      "initial",
    );
    const revision = (yield* git("rev-parse", "HEAD")).stdout.trim();
    const snapshots = yield* makeReaderSnapshots();
    const committed = yield* snapshots.blame({ cwd, path: "entry.ts", line: 1 });
    assert.deepInclude(committed, {
      author: "reader",
      summary: "initial",
      uncommitted: false,
    });
    assert.strictEqual(committed?.commit, revision);
    assert.isString(committed?.date);

    yield* fs.writeFileString(cwd + "/entry.ts", "export const answer = 43;\n");
    const uncommitted = yield* snapshots.blame({ cwd, path: "entry.ts", line: 1 });
    assert.deepInclude(uncommitted, { uncommitted: true, commit: null });
    assert.strictEqual(
      (yield* snapshots.blame({ cwd, path: "entry.ts", line: 1, revision }))?.commit,
      revision,
    );
    assert.isNull(yield* snapshots.blame({ cwd, path: "entry.ts", line: 2 }));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
