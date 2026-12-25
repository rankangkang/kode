import { mSource, msg, type M } from "gt-i18n";
import type { ReviewDiffPreviewSource, ReviewDiffFileStat } from "@t3tools/contracts/review";

export function uncommittedReviewSource(
  sources: readonly ReviewDiffPreviewSource[],
  resolve: M = mSource,
): ReviewDiffPreviewSource | null {
  const sides = [
    sources.find((source) => source.kind === "staged"),
    sources.find((source) => source.kind === "unstaged"),
  ].filter((source): source is ReviewDiffPreviewSource => source !== undefined);
  if (sides.length === 0) return null;
  return {
    id: "working-tree",
    kind: "working-tree",
    title: resolve(msg("Uncommitted")),
    baseRef: null,
    headRef: null,
    diff: sides.map((source) => source.diff).join("\n"),
    diffHash: sides.map((source) => source.diffHash).join(":"),
    truncated: sides.some((source) => source.truncated),
    patchesDeferred: true,
    files: sides.flatMap((source) =>
      (source.files ?? []).map((file) => ({
        ...file,
        sourceKind: source.kind as "staged" | "unstaged",
      })),
    ),
  };
}

export function sourceControlReviewFileId(
  file: Pick<ReviewDiffFileStat, "path" | "sourceKind">,
): string {
  return file.sourceKind ? `${file.sourceKind}:${file.path}` : file.path;
}
