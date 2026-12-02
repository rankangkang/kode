import * as Hash from "effect/Hash";
import { WorkspaceFileSystem } from "./workspace/WorkspaceFileSystem.ts";
import { makeReaderSnapshots } from "./readerSnapshot.ts";
import {
  EditorRequestError,
  isReaderTypeScriptPath,
  type ReaderBlameInput,
  type ReaderQuery,
  type ReaderDocumentInput,
  type ReaderDocument,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import { makeIsServerInternalPath } from "./auth/serverInternalPaths.ts";
import { KnownWorkspaces } from "./workspace/KnownWorkspaces.ts";
import { startReaderLanguageClient, workspaceRelativePath } from "./readerLanguageClient.ts";
import { makeReaderLanguageRegistry, type LanguageServer } from "./readerLanguageServers.ts";

const isEditorRequestError = Schema.is(EditorRequestError);

export const makeReaderLanguageSession = Effect.fn("ReaderLanguage.makeSession")(function* () {
  const known = yield* KnownWorkspaces;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const internal = yield* makeIsServerInternalPath;
  const languages = yield* makeReaderLanguageRegistry();
  const lock = yield* Semaphore.make(1);
  let active:
    | {
        root: string;
        server: LanguageServer;
        command: string;
        client: ReturnType<typeof startReaderLanguageClient>;
      }
    | undefined;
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
      const relative = workspaceRelativePath(root, file);
      if (!relative || (yield* internal(file))) {
        return yield* new EditorRequestError({
          message: "Language navigation is unavailable for this file.",
        });
      }
      // Select the same extension that the RPC permission check authorized, not a symlink's target.
      const language = languages.find(input.path);
      if (!language) {
        return yield* new EditorRequestError({
          message:
            "No language server handles this file. Configure KODE_LANGUAGE_SERVERS on this host.",
        });
      }
      if (input.revision && !isReaderTypeScriptPath(input.path)) {
        return yield* new EditorRequestError({
          message:
            "Language navigation in Git revisions is only available for TypeScript and JavaScript.",
        });
      }
      const { server, languageId } = language;
      const launch = yield* languages.resolve(server);
      if (!launch)
        return yield* new EditorRequestError({
          message: `${server.name} was not found on this environment. ${server.setup}`,
        });
      const openClient = (cwd: string) =>
        Effect.try({
          try: () =>
            startReaderLanguageClient(launch, cwd, {
              platform: languages.platform,
              env: languages.hostEnv,
              initializationOptions: server.initializationOptions,
              waitForInitialIndex: server.waitForInitialIndex === true,
            }),
          catch: () => new EditorRequestError({ message: `Could not start ${server.name}.` }),
        });
      if (input.revision) {
        const revision = input.revision;
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const snapshot = yield* snapshots.materialize(root, revision);
            const target = path.join(snapshot, relative);
            const client = yield* Effect.acquireRelease(openClient(snapshot), (client) =>
              Effect.sync(() => client.dispose()),
            );
            const contents = yield* fs.readFileString(target);
            return yield* Effect.tryPromise({
              try: (signal) => client.query({ ...input, contents }, target, languageId, signal),
              catch: (error) =>
                isEditorRequestError(error)
                  ? error
                  : new EditorRequestError({ message: "Snapshot language service unavailable." }),
            }).pipe(Effect.timeout("30 seconds"));
          }),
        );
      }
      let contents = input.contents;
      if (contents === undefined) {
        const current = yield* workspace.readFile({
          cwd: root,
          relativePath: relative,
        });
        if (
          current.truncated ||
          current.readOnly ||
          (input.contentHash !== undefined && input.contentHash !== Hash.string(current.contents))
        ) {
          return yield* new EditorRequestError({
            message: "The workspace file changed. Refresh the file before navigating.",
          });
        }
        contents = current.contents;
      }
      const document = { ...input, contents };
      if (idle) yield* Fiber.interrupt(idle);
      if (
        active?.root !== root ||
        active.server !== server ||
        active.command !== launch.command ||
        active.client.isDisposed()
      ) {
        close();
        active = { root, server, command: launch.command, client: yield* openClient(root) };
      }
      const client = active.client;
      const results = yield* Effect.tryPromise({
        try: (signal) => client.query(document, file, languageId, signal),
        catch: (error) =>
          isEditorRequestError(error)
            ? error
            : new EditorRequestError({
                message: `${server.name} could not complete the language query.`,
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
              : new EditorRequestError({
                  message: "The language query could not access this workspace or timed out.",
                }),
          ),
        ),
  );
  return {
    listServers: languages.list,
    query,
    read: (
      input: ReaderDocumentInput,
    ): Effect.Effect<typeof ReaderDocument.Type, EditorRequestError> =>
      snapshots
        .read(input)
        .pipe(
          Effect.mapError((err) =>
            err._tag === "EditorPluginError"
              ? err
              : new EditorRequestError({ message: "Could not read the requested Git revision." }),
          ),
        ),
    blame: (input: ReaderBlameInput) =>
      snapshots
        .blame(input)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "EditorPluginError"
              ? error
              : new EditorRequestError({ message: "Could not read Git blame." }),
          ),
        ),
  };
});
