import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EditorOpenInput } from "@t3tools/contracts/editorWorkspace";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as EditorOpenRequests from "./EditorOpenRequests.ts";

const projectId = ProjectId.make("project-editor");
const projectsLayer = (
  projects: ReadonlyArray<{ readonly id: ProjectId; readonly workspaceRoot: string }>,
) => {
  const sqlite = SqlitePersistence.layerMemory;
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      for (const [index, project] of projects.entries()) {
        yield* store.apply({
          aggregateKind: "project",
          aggregateId: project.id,
          sequence: 1,
          eventId: EventId.make(`event-editor-project-${index}`),
          type: "project.created",
          occurredAt: "2026-01-01T00:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId: project.id,
            title: `Editor project ${index}`,
            workspaceRoot: project.workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        });
      }
    }),
  ).pipe(Layer.provideMerge(ProjectStore.layer), Layer.provide(sqlite));
};

const threadShell = (
  id: ThreadId,
  project: ProjectId,
  worktreePath: string | null,
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId: project,
    title: "Editor thread",
    worktreePath,
    archivedAt: null,
    deletedAt: null,
  }) as unknown as OrchestrationV2ThreadShell;

const threadManagementLayer = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) => {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const activeThreads = threads.filter(
    (thread) => thread.archivedAt === null && thread.deletedAt === null,
  );
  const archivedThreads = threads.filter(
    (thread) => thread.archivedAt !== null && thread.deletedAt === null,
  );
  return Layer.succeed(
    ThreadManagement.ThreadManagementService,
    ThreadManagement.ThreadManagementService.of({
      getThreadShell: (threadId: ThreadId) => Effect.succeed(threadsById.get(threadId) ?? null),
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: activeThreads,
          archivedThreads,
        }),
    } as unknown as ThreadManagement.ThreadManagementService["Service"]),
  );
};

const editorLayer = (input: {
  readonly workspaceRoot: string;
  readonly baseDir: string;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly workspaceRoot: string }>;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
}) => {
  return EditorOpenRequests.layer.pipe(
    Layer.provide(projectsLayer(input.projects)),
    Layer.provide(threadManagementLayer(input.threads)),
    Layer.provide(ServerConfig.layerTest(input.workspaceRoot, input.baseDir)),
    Layer.provide(NodeCrypto.layerSecureRandom),
    Layer.provide(NodeServices.layer),
  );
};

const subscribe = (
  requests: EditorOpenRequests.EditorOpenRequests["Service"]["requests"],
  count = 1,
) =>
  Effect.gen(function* () {
    const fiber = yield* requests.pipe(Stream.take(count), Stream.runCollect, Effect.forkScoped);
    yield* Effect.yieldNow;
    return fiber;
  });

const openAndRead = (
  requests: EditorOpenRequests.EditorOpenRequests["Service"],
  input: EditorOpenInput,
) =>
  Effect.gen(function* () {
    const subscriber = yield* subscribe(requests.requests);
    const opened = yield* requests.open(input);
    const streamed = yield* Fiber.join(subscriber);
    assert.deepEqual(streamed, [opened]);
    return opened;
  });

it.effect("streams an explicit thread request with a unique requestId and requires a client", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-workspace-" });
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-base-" });
    const file = path.join(workspaceRoot, "src/App.tsx");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "export function App() { return null; }\n");
    const threadId = ThreadId.make("thread-editor");

    yield* Effect.gen(function* () {
      const requests = yield* EditorOpenRequests.EditorOpenRequests;
      const noClient = yield* requests.open({ path: file, threadId }).pipe(Effect.flip);
      assert.equal(noClient.reason, "no_client");

      const opened = yield* openAndRead(requests, { path: file, threadId, line: 12, column: 3 });
      assert.match(opened.requestId, /^editor-open:[0-9a-f-]+$/);
      assert.deepEqual(opened, {
        requestId: opened.requestId,
        threadId,
        workspaceRoot,
        path: "src/App.tsx",
        line: 12,
        column: 3,
      });

      const next = yield* openAndRead(requests, { path: file, threadId, line: 4 });
      assert.notEqual(next.requestId, opened.requestId);
      assert.equal(next.column, 1);
      assert.equal("workspaceMatches" in next, false);
    }).pipe(
      Effect.provide(
        editorLayer({
          workspaceRoot,
          baseDir,
          projects: [{ id: projectId, workspaceRoot }],
          threads: [threadShell(threadId, projectId, workspaceRoot)],
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "matches project roots, active worktree roots, and nested roots deepest-first without a thread",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-project-" });
      const worktreeRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-worktree-" });
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-base-" });
      const nestedRoot = path.join(projectRoot, "examples/site");
      const projectFile = path.join(projectRoot, "src/App.tsx");
      const worktreeFile = path.join(worktreeRoot, "src/Worker.tsx");
      const nestedFile = path.join(nestedRoot, "src/Page.tsx");
      for (const file of [projectFile, worktreeFile, nestedFile]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "export {}\n");
      }
      const worktreeThread = ThreadId.make("thread-worktree");
      const nestedThread = ThreadId.make("thread-nested");

      yield* Effect.gen(function* () {
        const requests = yield* EditorOpenRequests.EditorOpenRequests;
        const subscriber = yield* subscribe(requests.requests, 3);

        const fromProject = yield* requests.open({ path: projectFile });
        assert.match(fromProject.requestId, /^editor-open:[0-9a-f-]+$/);
        assert.equal(fromProject.threadId, undefined);
        assert.equal(fromProject.workspaceRoot, projectRoot);
        assert.equal(fromProject.path, "src/App.tsx");
        assert.equal(fromProject.workspaceMatches, undefined);

        const fromWorktree = yield* requests.open({ path: worktreeFile });
        assert.equal(fromWorktree.threadId, undefined);
        assert.equal(fromWorktree.workspaceRoot, worktreeRoot);
        assert.equal(fromWorktree.path, "src/Worker.tsx");
        assert.equal(fromWorktree.workspaceMatches, undefined);

        const fromNested = yield* requests.open({ path: nestedFile });
        assert.equal(fromNested.threadId, undefined);
        assert.equal(fromNested.workspaceRoot, nestedRoot);
        assert.equal(fromNested.path, "src/Page.tsx");
        assert.deepEqual(fromNested.workspaceMatches, [
          { workspaceRoot: nestedRoot, path: "src/Page.tsx" },
          { workspaceRoot: projectRoot, path: "examples/site/src/Page.tsx" },
        ]);

        assert.deepEqual(yield* Fiber.join(subscriber), [fromProject, fromWorktree, fromNested]);
      }).pipe(
        Effect.provide(
          editorLayer({
            workspaceRoot: projectRoot,
            baseDir,
            projects: [{ id: projectId, workspaceRoot: projectRoot }],
            threads: [
              threadShell(worktreeThread, projectId, worktreeRoot),
              threadShell(nestedThread, projectId, nestedRoot),
            ],
          }),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "targets the explicit thread even when another thread has a more specific workspace",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-project-" });
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-base-" });
      const siteRoot = path.join(projectRoot, "examples/site");
      const rootFile = path.join(projectRoot, "src/App.tsx");
      const siteFile = path.join(siteRoot, "src/Page.tsx");
      yield* fs.makeDirectory(path.dirname(rootFile), { recursive: true });
      yield* fs.makeDirectory(path.dirname(siteFile), { recursive: true });
      yield* fs.writeFileString(rootFile, "export {}\n");
      yield* fs.writeFileString(siteFile, "export {}\n");

      const rootThread = ThreadId.make("thread-root-a");
      const secondRootThread = ThreadId.make("thread-root-b");
      const siteThread = ThreadId.make("thread-site");

      yield* Effect.gen(function* () {
        const requests = yield* EditorOpenRequests.EditorOpenRequests;
        const opened = yield* openAndRead(requests, { path: siteFile, threadId: rootThread });
        assert.match(opened.requestId, /^editor-open:[0-9a-f-]+$/);
        assert.equal(opened.threadId, rootThread);
        assert.equal(opened.workspaceRoot, projectRoot);
        assert.equal(opened.path, "examples/site/src/Page.tsx");
        assert.equal(opened.workspaceMatches, undefined);
      }).pipe(
        Effect.provide(
          editorLayer({
            workspaceRoot: projectRoot,
            baseDir,
            projects: [{ id: projectId, workspaceRoot: projectRoot }],
            threads: [
              threadShell(rootThread, projectId, null),
              threadShell(secondRootThread, projectId, null),
              threadShell(siteThread, projectId, siteRoot),
            ],
          }),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("does not reveal outside files and rejects invalid targets inside a workspace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-workspace-" });
    const outsideRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-outside-" });
    const baseDir = path.join(workspaceRoot, ".kode-test");
    const file = path.join(workspaceRoot, "src/App.tsx");
    const gitFile = path.join(workspaceRoot, ".git/config");
    const sqliteFile = path.join(baseDir, "userdata/statev2.sqlite");
    const outsideFile = path.join(outsideRoot, "Outside.tsx");
    const outsideDirectory = path.join(outsideRoot, "folder");
    const outsideMissing = path.join(outsideRoot, "Missing.tsx");
    const outsideLink = path.join(workspaceRoot, "src/OutsideLink.tsx");
    const sqliteLink = path.join(workspaceRoot, "src/State.sqlite");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.makeDirectory(path.dirname(gitFile), { recursive: true });
    yield* fs.makeDirectory(outsideDirectory, { recursive: true });
    yield* fs.writeFileString(file, "export {}\n");
    yield* fs.writeFileString(gitFile, "[core]\n");
    yield* fs.writeFileString(outsideFile, "export {}\n");
    const threadId = ThreadId.make("thread-boundaries");

    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(sqliteFile), { recursive: true });
      yield* fs.writeFileString(sqliteFile, "");
      if (symlinksSupported) {
        yield* fs.symlink(outsideFile, outsideLink);
        yield* fs.symlink(sqliteFile, sqliteLink);
      }
      const requests = yield* EditorOpenRequests.EditorOpenRequests;

      const cases = [
        { path: outsideMissing, reason: "outside_workspace" },
        { path: outsideDirectory, reason: "outside_workspace" },
        { path: outsideFile, reason: "outside_workspace" },
        { path: path.join(workspaceRoot, "missing.ts"), reason: "file_not_found" },
        { path: path.dirname(file), reason: "invalid_path" },
        { path: gitFile, reason: "invalid_path" },
        { path: sqliteFile, reason: "invalid_path" },
        { path: "src/App.tsx", reason: "invalid_path" },
        ...(symlinksSupported
          ? [
              { path: outsideLink, reason: "outside_workspace" },
              { path: sqliteLink, reason: "invalid_path" },
            ]
          : []),
      ] as const;
      for (const requestedThreadId of [undefined, threadId] as const) {
        for (const entry of cases) {
          const error = yield* requests
            .open({
              path: entry.path,
              ...(requestedThreadId === undefined ? {} : { threadId: requestedThreadId }),
            })
            .pipe(Effect.flip);
          assert.equal(error.reason, entry.reason, entry.path);
          assert.equal(error._tag, "EditorOpenRequestError");
        }
      }

      const missingThread = yield* requests
        .open({ path: file, threadId: ThreadId.make("thread-missing") })
        .pipe(Effect.flip);
      assert.equal(missingThread.reason, "thread_not_found");
    }).pipe(
      Effect.provide(
        editorLayer({
          workspaceRoot,
          baseDir,
          projects: [{ id: projectId, workspaceRoot }],
          threads: [threadShell(threadId, projectId, workspaceRoot)],
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects a column without a line", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-workspace-" });
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-base-" });
    const file = path.join(workspaceRoot, "src/App.tsx");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "export {}\n");
    const threadId = ThreadId.make("thread-column");

    yield* Effect.gen(function* () {
      const requests = yield* EditorOpenRequests.EditorOpenRequests;
      const error = yield* requests.open({ path: file, threadId, column: 3 }).pipe(Effect.flip);
      assert.equal(error.reason, "invalid_path");
    }).pipe(
      Effect.provide(
        editorLayer({
          workspaceRoot,
          baseDir,
          projects: [{ id: projectId, workspaceRoot }],
          threads: [threadShell(threadId, projectId, null)],
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects an unthreaded open when no workspace root is available", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-workspace-" });
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-editor-base-" });
    const file = path.join(workspaceRoot, "src/App.tsx");
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "export {}\n");

    yield* Effect.gen(function* () {
      const requests = yield* EditorOpenRequests.EditorOpenRequests;
      const error = yield* requests.open({ path: file }).pipe(Effect.flip);
      assert.equal(error.reason, "outside_workspace");
    }).pipe(
      Effect.provide(
        editorLayer({
          workspaceRoot,
          baseDir,
          projects: [],
          threads: [],
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
