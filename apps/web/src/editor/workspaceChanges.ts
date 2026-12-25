import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { vcsEnvironment } from "~/state/vcs";
import { useAtomValue } from "@effect/atom-react";
import { workingTreeRevision, workspaceSaveCount } from "~/state/workspaceSaves";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";

export function useReaderChanges(
  environmentId: EnvironmentId,
  cwd: string,
  enabled: boolean,
  revision: string | null,
) {
  const status = useEnvironmentQuery(
    enabled ? vcsEnvironment.status({ environmentId, input: { cwd } }) : null,
  );
  const root = status.data?.workingTree.rootPath ?? cwd;
  const saves = useAtomValue(workspaceSaveCount(environmentId, cwd));
  const currentRevision = workingTreeRevision(revision, saves);
  const changes = useEnvironmentQuery(
    enabled && (status.data?.hasWorkingTreeChanges || (saves > 0 && status.data?.isRepo))
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId,
            input: { cwd: root, sourceKind: "working-tree", metadataOnly: true },
          }),
          currentRevision,
        )
      : null,
  );
  return {
    root,
    revision: currentRevision,
    files: changes.data?.sources.find((source) => source.kind === "working-tree")?.files,
  };
}
