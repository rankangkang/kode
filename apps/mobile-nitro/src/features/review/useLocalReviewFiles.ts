import { useAtomValue } from "@effect/atom-react";
import { sourceControlReviewFileId } from "@t3tools/client-runtime/state/review";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useMemo, useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { reviewEnvironment } from "../../state/review.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  buildReviewParsedDiff,
  type ReviewParsedDiff,
  type ReviewRenderableFile,
} from "./reviewModel.ts";

export function useLocalReviewFiles(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly source: ReviewDiffPreviewSource | undefined;
  readonly fallback: ReviewParsedDiff;
}) {
  const m = useMessages();
  const { source, cwd, environmentId } = input;
  const lazy = source?.patchesDeferred === true && source.files !== undefined;
  const scope = `${environmentId}:${cwd}:${source?.kind}`;
  const [requested, setRequested] = useState<{ scope: string; ids: readonly string[] }>({
    scope,
    ids: [],
  });
  const queries = useMemo(() => {
    if (!lazy || !source || !cwd) return [];
    const counts = new Map<string, number>();
    return source.files!.map((file) => {
      const kind = file.sourceKind ?? source.kind;
      const count = counts.get(kind) ?? 0;
      counts.set(kind, count + 1);
      if (
        count >= 4 &&
        !(requested.scope === scope && requested.ids.includes(sourceControlReviewFileId(file)))
      )
        return null;
      return reviewEnvironment.diffFilePatch({
        environmentId,
        input: {
          cacheKey: `${scope}:${kind}:${file.fingerprint ?? source.diffHash}`,
          preview: { cwd, sourceKind: kind === "commit" ? "working-tree" : kind },
          request: {
            cwd,
            file: { path: file.path, previousPath: file.previousPath, sourceKind: kind },
          },
        },
      });
    });
  }, [lazy, source, cwd, environmentId, requested, scope]);
  const patches = useAtomValue(
    useMemo(
      () => Atom.make((get) => queries.map((query) => (query ? get(query) : null))),
      [queries],
    ),
  );
  const parsed: ReviewParsedDiff = useMemo(() => {
    if (!lazy || !source?.files) return input.fallback;
    const files = source.files.map((stat, index): ReviewRenderableFile => {
      const patch = patches[index];
      const loadedSource = patch && AsyncResult.getOrElse(patch, () => null);
      const parsed = loadedSource
        ? buildReviewParsedDiff(loadedSource.diff, loadedSource.diffHash, m)
        : null;
      const loaded =
        parsed?.kind === "files" ? parsed.files.find((file) => file.path === stat.path) : undefined;
      return {
        ...(loaded ?? {
          path: stat.path,
          previousPath: stat.previousPath,
          changeType: stat.changeType ?? "change",
          languageHint: null,
          rows: [],
          additionLines: [],
          deletionLines: [],
          cacheKey: `${scope}:${stat.fingerprint ?? source.diffHash}:${stat.path}`,
        }),
        id: sourceControlReviewFileId(stat),
        path: stat.path,
        previousPath: stat.previousPath,
        ...(stat.sourceKind ? { gitSourceKind: stat.sourceKind } : {}),
        fingerprint: stat.fingerprint,
        conflicted: stat.conflicted,
        untracked: stat.untracked,
        partialSupported: stat.partialSupported,
        additions: stat.additions,
        deletions: stat.deletions,
        ...(loaded && !loadedSource?.truncated
          ? {}
          : {
              notice:
                patch?._tag === "Failure"
                  ? m(msg("Could not load diff. Select the file to retry."))
                  : loadedSource?.truncated
                    ? m(msg("File preview exceeds the size limit. Counts include all changes."))
                    : loadedSource
                      ? m(msg("Use a whole-file operation for this change."))
                      : m(msg("Loading diff…")),
              noticeActionable: !loadedSource,
            }),
      };
    });
    return files.length
      ? {
          kind: "files",
          files,
          fileCount: files.length,
          notice: null,
          additions: files.reduce((total, file) => total + file.additions, 0),
          deletions: files.reduce((total, file) => total + file.deletions, 0),
        }
      : { kind: "empty" };
  }, [input.fallback, lazy, source, patches, m, scope]);
  const loadFile = (id: string | null, retry = false) => {
    if (!id || !lazy || !source?.files) return;
    const index = source.files.findIndex((file) => sourceControlReviewFileId(file) === id);
    if (index < 0) return;
    const query = queries[index];
    if (retry && query) appAtomRegistry.refresh(query);
    setRequested((current) => {
      const ids = current.scope === scope ? current.ids : [];
      return ids.includes(id) ? current : { scope, ids: [...ids, id] };
    });
  };
  return { parsed, loadFile };
}
