import * as Hash from "effect/Hash";
import { WorkspaceFileSystem } from "./workspace/WorkspaceFileSystem.ts";
import { makeReaderSnapshots } from "./readerSnapshot.ts";
import {
  EditorPluginError,
  type ReaderBlameInput,
  type ReaderQuery,
  type ReaderDocumentInput,
  type ReaderDocument,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { makeIsServerInternalPath } from "./auth/serverInternalPaths.ts";
import { KnownWorkspaces } from "./workspace/KnownWorkspaces.ts";
import {
  installedReaderCompiler,
  startReaderLanguageClient,
  workspaceRelativePath,
} from "./readerLanguageClient.ts";

export const makeReaderLanguageSession = Effect.fn("ReaderLanguage.makeSession")(function* () {
  const known = yield* KnownWorkspaces;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const internal = yield* makeIsServerInternalPath;
  const env = yield* HostProcess.Environment;
  const lock = yield* Semaphore.make(1);
  let active: { root: string; client: ReturnType<typeof startReaderLanguageClient> } | undefined;
  const scope = yield* Effect.scope;
  let idle: Fiber.Fiber<void> | undefined;
  const close = () => {
    active?.client.dispose();
    active = undefined;
  };
  yield* Effect.addFinalizer(() => Effect.sync(close));
  const workspace = yield* WorkspaceFileSystem;
  const snapshots = yield* makeReaderSnapshots();
  const query = Effect.fn("ReaderLanguage.query")(
    function* (input: ReaderQuery) {
      const root = yield* fs.realPath(input.cwd);
      yield* known.assertContains(root);
      const file = input.revision
        ? path.resolve(root, input.path)
        : yield* fs.realPath(path.resolve(root, input.path));
      if (
        !workspaceRelativePath(root, file) ||
        (yield* internal(file)) ||
        !/\.[cm]?[jt]sx?$/i.test(file)
      ) {
        return yield* new EditorPluginError({
          message: "Language navigation is unavailable for this file.",
        });
      }
      const executable =
        env.KODE_TYPESCRIPT_LSP ??
        installedReaderCompiler(yield* HostProcess.Platform, yield* HostProcess.Architecture);
      if (!executable || !path.isAbsolute(executable)) {
        return yield* new EditorPluginError({
          message:
            "Configure KODE_TYPESCRIPT_LSP with the absolute path to a TypeScript compiler supporting --lsp --stdio on this environment.",
        });
      }
      if (input.revision) {
        const revision = input.revision;
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const snapshot = yield* snapshots.materialize(root, revision);
            const target = path.join(snapshot, input.path);
            const client = yield* Effect.acquireRelease(
              Effect.sync(() => startReaderLanguageClient(executable, snapshot)),
              (client) => Effect.sync(() => client.dispose()),
            );
            const contents = yield* fs.readFileString(target);
            return yield* Effect.tryPromise({
              try: (signal) => client.query({ ...input, contents }, target, signal),
              catch: () =>
                new EditorPluginError({ message: "Snapshot language service unavailable." }),
            }).pipe(Effect.timeout("30 seconds"));
          }),
        );
      }
      let contents = input.contents;
      if (contents === undefined) {
        const current = yield* workspace.readFile({
          cwd: root,
          relativePath: path.relative(root, file),
        });
        if (
          current.truncated ||
          current.readOnly ||
          input.contentHash !== Hash.string(current.contents)
        ) {
          return yield* new EditorPluginError({
            message: "The workspace file changed. Refresh the file before navigating.",
          });
        }
        contents = current.contents;
      }
      const document = { ...input, contents };
      if (idle) yield* Fiber.interrupt(idle);
      if (active?.root !== root) {
        close();
        active = { root, client: startReaderLanguageClient(executable, root) };
      }
      const client = active.client;
      const results = yield* Effect.tryPromise({
        try: (signal) => client.query(document, file, signal),
        catch: () =>
          new EditorPluginError({
            message: "The TypeScript language server could not complete the query.",
          }),
      }).pipe(
        Effect.timeout("30 seconds"),
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (exit._tag === "Failure") close();
            else
              idle = yield* Effect.sleep("30 seconds").pipe(
                Effect.andThen(Effect.sync(close)),
                Effect.forkIn(scope),
              );
          }),
        ),
      );
      return yield* Effect.filter(
        results,
        (result) => internal(path.join(root, result.path)).pipe(Effect.map((value) => !value)),
        { concurrency: 8 },
      );
    },
    (effect) =>
      lock
        .withPermits(1)(effect)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "EditorPluginError"
              ? error
              : new EditorPluginError({
                  message: "The language query could not access this workspace or timed out.",
                }),
          ),
        ),
  );
  return {
    release: lock.withPermits(1)(
      Effect.gen(function* () {
        if (idle) yield* Fiber.interrupt(idle);
        close();
      }),
    ),
    query,
    read: (
      input: ReaderDocumentInput,
    ): Effect.Effect<typeof ReaderDocument.Type, EditorPluginError> =>
      snapshots
        .read(input)
        .pipe(
          Effect.mapError((err) =>
            err._tag === "EditorPluginError"
              ? err
              : new EditorPluginError({ message: "Could not read the requested Git revision." }),
          ),
        ),
    blame: (input: ReaderBlameInput) =>
      snapshots
        .blame(input)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "EditorPluginError"
              ? error
              : new EditorPluginError({ message: "Could not read Git blame." }),
          ),
        ),
  };
});
