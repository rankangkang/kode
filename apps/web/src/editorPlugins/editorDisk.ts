import {
  AuthFilesystemWriteScope,
  ProjectWriteFileError,
  type EnvironmentId,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import type { FileSaveTarget } from "~/components/files/fileSaveSessions";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { workspaceSaveCount } from "~/state/workspaceSaves";
import { createEditorSaves } from "./editorSaves";

const isWriteError = Schema.is(ProjectWriteFileError);

type FormatDocument = (path: string, contents: string) => Promise<string>;
const formatters = new Map<string, Set<FormatDocument>>();
const formatterKey = (environmentId: EnvironmentId, cwd: string) =>
  JSON.stringify([environmentId, cwd]);

export function registerEditorFormatter(
  environmentId: EnvironmentId,
  cwd: string,
  format: FormatDocument,
) {
  const key = formatterKey(environmentId, cwd);
  const registered = formatters.get(key) ?? new Set<FormatDocument>();
  registered.add(format);
  formatters.set(key, registered);
  return () => {
    registered.delete(format);
    if (registered.size === 0) formatters.delete(key);
  };
}

export function editorDiskQuery(target: FileSaveTarget, includeRevision: boolean) {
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

export const editorSaves = createEditorSaves({
  debounceMs: 500,
  canSave: ({ environmentId }) =>
    canGuardProjectWrites(environmentId) &&
    readEnvironmentScope(environmentId, AuthFilesystemWriteScope),
  write: async ({ environmentId, cwd, relativePath }, contents, expectedRevision) => {
    const format = Array.from(formatters.get(formatterKey(environmentId, cwd)) ?? []).at(-1);
    const savedContents = format ? await format(relativePath, contents) : contents;
    const result = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.writeFile,
      {
        environmentId,
        input: { cwd, relativePath, contents: savedContents, expectedRevision },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success")
      return result.value.revision
        ? {
            revision: result.value.revision,
            ...(savedContents === contents ? {} : { contents: savedContents }),
          }
        : "error";
    const error = squashAtomCommandFailure(result);
    return isWriteError(error) && error.failure === "revision_conflict" ? "conflict" : "error";
  },
  read: async (target) => {
    const result = await executeAtomQuery(appAtomRegistry, editorDiskQuery(target, true), {
      label: "code-editor:read-disk",
      refresh: true,
      reportFailure: false,
    });
    return result._tag === "Success" ? diskVersion(result.value) : undefined;
  },
  onSaved: ({ environmentId, cwd }) => {
    const count = workspaceSaveCount(environmentId, cwd);
    appAtomRegistry.set(count, appAtomRegistry.get(count) + 1);
  },
});
