import {
  EditorOpenRequestError,
  isEditorPath,
  type EditorOpenInput,
  type EditorOpenRequest,
} from "@t3tools/contracts/editorWorkspace";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

export class EditorOpenRequests extends Context.Service<
  EditorOpenRequests,
  {
    readonly open: (
      input: EditorOpenInput,
    ) => Effect.Effect<EditorOpenRequest, EditorOpenRequestError>;
    readonly requests: Stream.Stream<EditorOpenRequest>;
  }
>()("t3/editor/EditorOpenRequests") {}

interface WorkspaceCandidate {
  readonly workspaceRoot: string;
  readonly realRoot: string;
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const random = yield* SecureRandom.SecureRandom;
  const updates = yield* PubSub.sliding<EditorOpenRequest>(32);
  const subscribers = yield* Ref.make(0);

  const realDirectory = Effect.fnUntraced(function* (directory: string) {
    if (!path.isAbsolute(directory)) return null;
    return yield* fileSystem.realPath(path.resolve(directory)).pipe(
      Effect.map((real) => (path.dirname(real) === real ? null : real)),
      Effect.orElseSucceed(() => null),
    );
  });

  const workspaceCandidates = Effect.fnUntraced(function* (input: EditorOpenInput) {
    if (input.threadId !== undefined) {
      const shell = yield* threads
        .getThreadShell(input.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new EditorOpenRequestError({ reason: "workspace_unavailable", cause }),
          ),
        );
      if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
        return yield* new EditorOpenRequestError({ reason: "thread_not_found" });
      }
      const project = yield* projects
        .getShell(shell.projectId)
        .pipe(
          Effect.mapError(
            (cause) => new EditorOpenRequestError({ reason: "workspace_unavailable", cause }),
          ),
        );
      if (Option.isNone(project)) {
        return yield* new EditorOpenRequestError({ reason: "workspace_unavailable" });
      }
      const workspaceRoot = shell.worktreePath ?? project.value.workspaceRoot;
      const realRoot = yield* realDirectory(workspaceRoot);
      if (realRoot === null) {
        return yield* new EditorOpenRequestError({ reason: "workspace_unavailable" });
      }
      return [{ workspaceRoot, realRoot }] satisfies ReadonlyArray<WorkspaceCandidate>;
    }

    const projectShells = yield* projects
      .listShells()
      .pipe(
        Effect.mapError(
          (cause) => new EditorOpenRequestError({ reason: "workspace_unavailable", cause }),
        ),
      );
    const threadSnapshot = yield* threads
      .getShellSnapshot({ location: "active" })
      .pipe(
        Effect.mapError(
          (cause) => new EditorOpenRequestError({ reason: "workspace_unavailable", cause }),
        ),
      );
    const workspaceRoots = new Set<string>();
    for (const project of projectShells) workspaceRoots.add(project.workspaceRoot);
    for (const thread of threadSnapshot.threads) {
      if (thread.archivedAt !== null || thread.deletedAt !== null || thread.worktreePath === null) {
        continue;
      }
      workspaceRoots.add(thread.worktreePath);
    }

    const resolved = yield* Effect.forEach([...workspaceRoots], (workspaceRoot) =>
      realDirectory(workspaceRoot).pipe(
        Effect.map((realRoot) =>
          realRoot === null ? null : ({ workspaceRoot, realRoot } satisfies WorkspaceCandidate),
        ),
      ),
    );
    const candidates = resolved.filter(
      (candidate): candidate is WorkspaceCandidate => candidate !== null,
    );
    if (candidates.length === 0) {
      return yield* new EditorOpenRequestError({ reason: "outside_workspace" });
    }
    return candidates;
  });

  const open: EditorOpenRequests["Service"]["open"] = Effect.fn("EditorOpenRequests.open")(
    function* (input) {
      if (!path.isAbsolute(input.path) || input.path.includes("\0")) {
        return yield* new EditorOpenRequestError({ reason: "invalid_path" });
      }
      if (input.column !== undefined && input.line === undefined) {
        return yield* new EditorOpenRequestError({ reason: "invalid_path" });
      }

      const candidates = yield* workspaceCandidates(input);
      const resolvedInput = path.resolve(input.path);
      const realFilePath = yield* fileSystem.realPath(resolvedInput).pipe(
        Effect.mapError((cause) => {
          const lexicallyInside = candidates.some(
            (candidate) =>
              isWithinRoot(path, resolvedInput, candidate.workspaceRoot) ||
              isWithinRoot(path, resolvedInput, candidate.realRoot),
          );
          return lexicallyInside
            ? new EditorOpenRequestError({ reason: "file_not_found", cause })
            : new EditorOpenRequestError({ reason: "outside_workspace" });
        }),
      );

      const matchingCandidates = candidates.filter((candidate) =>
        isWithinRoot(path, realFilePath, candidate.realRoot),
      );
      if (matchingCandidates.length === 0) {
        return yield* new EditorOpenRequestError({ reason: "outside_workspace" });
      }
      if (yield* isServerInternalPath(realFilePath)) {
        return yield* new EditorOpenRequestError({ reason: "invalid_path" });
      }
      const fileInfo = yield* fileSystem
        .stat(realFilePath)
        .pipe(
          Effect.mapError(
            (cause) => new EditorOpenRequestError({ reason: "file_not_found", cause }),
          ),
        );
      if (fileInfo.type !== "File") {
        return yield* new EditorOpenRequestError({ reason: "invalid_path" });
      }

      const matches = matchingCandidates
        .map((candidate) => ({
          workspaceRoot: candidate.workspaceRoot,
          realRoot: candidate.realRoot,
          path: path.relative(candidate.realRoot, realFilePath).replaceAll(path.sep, "/"),
        }))
        .filter(
          ({ path: relativePath }) =>
            isEditorPath(relativePath) &&
            !relativePath.split("/").some((segment) => segment.toLowerCase() === ".git"),
        )
        .toSorted((left, right) => right.realRoot.length - left.realRoot.length);
      const primary = matches[0];
      if (primary === undefined) {
        return yield* new EditorOpenRequestError({ reason: "invalid_path" });
      }

      if ((yield* Ref.get(subscribers)) === 0) {
        return yield* new EditorOpenRequestError({ reason: "no_client" });
      }

      const line = input.line;
      const column = line === undefined ? undefined : (input.column ?? 1);
      const requestId = `editor-open:${yield* random.uuidV4()}`;
      const request: EditorOpenRequest = {
        requestId,
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        workspaceRoot: primary.workspaceRoot,
        path: primary.path,
        ...(input.threadId === undefined && matches.length > 1
          ? {
              workspaceMatches: matches.map(({ workspaceRoot, path: matchPath }) => ({
                workspaceRoot,
                path: matchPath,
              })),
            }
          : {}),
        ...(line === undefined ? {} : { line }),
        ...(column === undefined ? {} : { column }),
      };
      yield* PubSub.publish(updates, request);
      return request;
    },
  );

  const requests = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(updates);
      yield* Ref.update(subscribers, (count) => count + 1);
      yield* Effect.addFinalizer(() => Ref.update(subscribers, (count) => Math.max(0, count - 1)));
      return Stream.fromSubscription(subscription);
    }),
  );

  return EditorOpenRequests.of({ open, requests });
});

export const layer = Layer.effect(EditorOpenRequests, make);
