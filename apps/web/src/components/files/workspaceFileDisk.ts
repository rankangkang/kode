import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectWriteFileError, type ProjectReadFileResult } from "@t3tools/contracts/project";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "~/state/session";
import { workspaceSaveCount } from "~/state/workspaceSaves";
import { createWorkspaceFileSaves, type FileSaveTarget } from "./workspaceFileSaves";
import { createWorkspaceFileDraftBackups } from "./workspaceFileDraftBackups";

const isWriteError = Schema.is(ProjectWriteFileError);

export function workspaceFileDiskQuery(target: FileSaveTarget, includeRevision: boolean) {
  const { environmentId, cwd, relativePath } = target;
  return projectEnvironment.readFile({
    environmentId,
    input: {
      cwd,
      relativePath,
      allowMissing: true,
      ...(includeRevision ? { includeRevision: true } : {}),
    },
  });
}

export function diskVersion(data: ProjectReadFileResult | null) {
  return data?.revision && data.exists !== false && !data.truncated && !data.readOnly
    ? { contents: data.contents, revision: data.revision }
    : null;
}

function canGuardProjectWrites(environmentId: EnvironmentId) {
  return (
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .guardedProjectWrites === true
  );
}

export function subscribeFileWriteAccess(
  { environmentId }: FileSaveTarget,
  onWritable: () => void,
) {
  const session = environmentSession.sessionStateAtom(environmentId);
  // A reconnect can return the same grant retained while the socket was offline.
  const settledWritable = (state: Parameters<typeof sessionHasScope>[0]) =>
    !state.waiting && sessionHasScope(state, AuthFilesystemWriteScope);
  let writable = settledWritable(appAtomRegistry.get(session));
  return appAtomRegistry.subscribe(session, (state) => {
    const next = settledWritable(state);
    const regained = next && !writable;
    writable = next;
    if (regained) onWritable();
  });
}

export const workspaceFileDraftBackups = createWorkspaceFileDraftBackups();

export const workspaceFileSaves = createWorkspaceFileSaves({
  debounceMs: 500,
  canSave: ({ environmentId }) =>
    canGuardProjectWrites(environmentId) &&
    readEnvironmentScope(environmentId, AuthFilesystemWriteScope),
  subscribeWritable: subscribeFileWriteAccess,
  onDraftChange: workspaceFileDraftBackups.set,
  write: async ({ environmentId, cwd, relativePath }, contents, expectedRevision) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.writeFile,
      {
        environmentId,
        input: { cwd, relativePath, contents, expectedRevision },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success")
      return result.value.revision ? { revision: result.value.revision } : "error";
    const error = squashAtomCommandFailure(result);
    return isWriteError(error) && error.failure === "revision_conflict" ? "conflict" : "error";
  },
  read: async (target) => {
    const result = await executeAtomQuery(appAtomRegistry, workspaceFileDiskQuery(target, true), {
      label: "workspace-file:read-disk",
      refresh: true,
      reportFailure: false,
    });
    return result._tag === "Success" ? diskVersion(result.value) : undefined;
  },
  onSaved: (target, version) => {
    const query = workspaceFileDiskQuery(target, true);
    appAtomRegistry.set(projectEnvironment.optimisticFile(target), {
      saved: true,
      confirmingQuery: query,
      data: {
        relativePath: target.relativePath,
        contents: version.contents,
        revision: version.revision,
        byteLength: new TextEncoder().encode(version.contents).byteLength,
        truncated: false,
      },
    });
    void executeAtomQuery(appAtomRegistry, query, {
      label: "workspace-file:confirm-save",
      refresh: true,
      reportFailure: false,
    });
    const count = workspaceSaveCount(target.environmentId, target.cwd);
    appAtomRegistry.set(count, appAtomRegistry.get(count) + 1);
  },
});

export async function restoreWorkspaceFileDrafts() {
  for (const draft of await workspaceFileDraftBackups.load()) workspaceFileSaves.restore(draft);
}
