import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ReaderRevision } from "@t3tools/contracts/editorWorkspace";
import { workspaceFileSaves } from "~/components/files/workspaceFileDisk";
import { workspaceFileSaveKey } from "~/components/files/workspaceFileSaves";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { projectContentSearch, projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useStableCallback } from "~/hooks/useStableCallback";
import * as Schema from "effect/Schema";

import { EditorPath } from "./editorLocation";

const request = Schema.Struct({
  type: Schema.Literals(["read", "list", "search"]),
  id: Schema.Int,
  path: Schema.optionalKey(EditorPath),
  revision: Schema.optionalKey(Schema.Union([ReaderRevision, Schema.Literal("HEAD")])),
  query: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
});
const isRequest = Schema.is(request);

export function useReaderWorkspace(
  environmentId: EnvironmentId,
  cwd: string,
  revision: string | undefined,
) {
  const read = useAtomQueryRunner(projectEnvironment.readFile, { reportFailure: false });
  const historical = useAtomQueryRunner(serverEnvironment.readerDocument, { reportFailure: false });
  const list = useAtomQueryRunner(projectEnvironment.listEntries, { reportFailure: false });
  const search = useAtomQueryRunner(projectContentSearch, { reportFailure: false });
  return useStableCallback(async (data: unknown, port: MessagePort, signal: AbortSignal) => {
    if (!isRequest(data)) return;
    const reply = (value: unknown) => {
      if (!signal.aborted) port.postMessage({ type: "response", id: data.id, value });
    };
    if (data.type === "read" && data.path) {
      const requestedRevision = data.revision ?? revision;
      if (requestedRevision) {
        const result = await historical(
          { environmentId, input: { cwd, revision: requestedRevision, path: data.path } },
          { signal },
        );
        reply(result._tag === "Success" ? result.value : null);
      } else {
        const result = await read(
          { environmentId, input: { cwd, relativePath: data.path } },
          { signal },
        );
        if (result._tag !== "Success" || result.value.readOnly) {
          reply(null);
          return;
        }
        const draft = workspaceFileSaves.store.getState().get(
          workspaceFileSaveKey({
            environmentId,
            cwd,
            relativePath: data.path,
          }),
        )?.draft;
        reply(
          draft == null
            ? { contents: result.value.contents, truncated: result.value.truncated }
            : { contents: draft, truncated: false },
        );
      }
    } else if (data.type === "list" && !revision) {
      const result = await list(
        { environmentId, input: { cwd, directoryPath: data.path ?? "", workspaceOnly: true } },
        { signal },
      );
      reply(result._tag === "Success" ? result.value : null);
    } else if (data.type === "search" && data.query && !revision) {
      const result = await search(
        {
          environmentId,
          input: {
            cwd,
            query: data.query,
            limit: 100,
            caseSensitive: true,
            wholeWord: true,
            useRegex: false,
          },
        },
        { signal },
      );
      reply(result._tag === "Success" ? result.value : null);
    } else reply(null);
  });
}
