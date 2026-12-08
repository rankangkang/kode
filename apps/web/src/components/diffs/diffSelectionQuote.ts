import type { FileDiffMetadata, SelectedLineRange, SelectionSide } from "@pierre/diffs";
import type { CapturedSelectionQuote } from "~/lib/selectionQuote";
import { randomUUID } from "~/lib/utils";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { buildDiffReviewComment } from "~/reviewCommentContext";

function lineSide(row: HTMLElement): SelectionSide {
  if (row.dataset.lineType === "change-deletion" || row.closest("[data-deletions]"))
    return "deletions";
  return "additions";
}

/** Native text selection in one diff file, not the gutter's review-comment selection. */
export function readDiffSelection(
  root: HTMLElement,
  rendered: WeakMap<HTMLElement, FileDiffMetadata>,
  selection = document.getSelection(),
): { fileDiff: FileDiffMetadata; range: SelectedLineRange } | null {
  if (!selection || selection.rangeCount !== 1) return null;
  const shadows = [...root.querySelectorAll<HTMLElement>("diffs-container")]
    .filter((host) => rendered.has(host))
    .flatMap((host) => (host.shadowRoot ? [host.shadowRoot] : []));
  let snapshot: StaticRange | Range | undefined;
  try {
    snapshot = selection.getComposedRanges({ shadowRoots: shadows })[0];
  } catch {
    snapshot = selection.getRangeAt(0);
  }
  if (!snapshot) return null;
  const shadow = snapshot.startContainer.getRootNode();
  if (!(shadow instanceof ShadowRoot) || snapshot.endContainer.getRootNode() !== shadow)
    return null;
  if (!root.contains(shadow.host)) return null;
  const fileDiff = rendered.get(shadow.host as HTMLElement);
  if (!fileDiff) return null;
  const range = document.createRange();
  range.setStart(snapshot.startContainer, snapshot.startOffset);
  range.setEnd(snapshot.endContainer, snapshot.endOffset);
  const rows = [...shadow.querySelectorAll<HTMLElement>("[data-line]")].filter((row) => {
    if (!range.intersectsNode(row) || !row.closest("[data-code]")) return false;
    const part = document.createRange();
    part.selectNodeContents(row);
    if (row.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (row.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    return part.toString().length > 0;
  });
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last || first.closest("[data-code]") !== last.closest("[data-code]")) return null;
  // Reject selections whose endpoints are in an annotation, header, or another panel.
  const isCodePoint = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    return (
      !!element &&
      element.closest("[data-content]") !== null &&
      !element?.closest(
        "[data-line-annotation], [data-gutter], [data-separator], [data-editor-widget]",
      )
    );
  };
  if (!isCodePoint(snapshot.startContainer) || !isCodePoint(snapshot.endContainer)) return null;
  const start = Number(first.dataset.line);
  const end = Number(last.dataset.line);
  if (![start, end].every((line) => Number.isInteger(line) && line > 0)) return null;
  return { fileDiff, range: { start, end, side: lineSide(first), endSide: lineSide(last) } };
}

export function readDiffQuote(
  root: HTMLElement | null,
  rendered: WeakMap<HTMLElement, FileDiffMetadata>,
  sectionId: string,
  sectionTitle: string,
): CapturedSelectionQuote | null {
  const selected = root ? readDiffSelection(root, rendered) : null;
  if (!selected) return null;
  const comment = buildDiffReviewComment({
    id: randomUUID(),
    sectionId: `selection:${sectionId}`.slice(0, 255),
    sectionTitle,
    filePath: resolveFileDiffPath(selected.fileDiff),
    fileDiff: selected.fileDiff,
    range: selected.range,
    text: "",
  });
  if (!comment) return null;
  return {
    quote: { kind: "review", comment },
    clear: () => document.getSelection()?.removeAllRanges(),
  };
}
