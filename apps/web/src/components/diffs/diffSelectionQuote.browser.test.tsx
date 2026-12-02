import type { ReactNode } from "react";
import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { selectionActionRect } from "~/lib/selectionQuote";
import { readDiffQuote } from "./diffSelectionQuote";
import { StyledDiffCodeView } from "./StyledDiffCodeView";

vi.mock(import("~/components/DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

it.each(["split", "unified"] as const)(
  "quotes actual %s diff text with file and side metadata",
  async (diffStyle) => {
    await getSyntaxHighlighterPromise("text");
    const fileDiff = parsePatchFiles(
      "diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1,3 +1,3 @@\n first\n-before\n+after\n last\n",
    )[0]!.files[0]!;
    const rendered = new WeakMap<HTMLElement, FileDiffMetadata>();
    await using screen = await render(
      <StyledDiffCodeView
        className="h-100"
        items={[{ type: "diff", id: "notes", fileDiff, version: 1 }]}
        options={{
          diffStyle,
          theme: "pierre-dark",
          onPostRender: (host, instance, phase) => {
            if (phase !== "unmount" && "fileDiff" in instance && instance.fileDiff)
              rendered.set(host, instance.fileDiff);
            else rendered.delete(host);
          },
        }}
      />,
    );
    const host = () => screen.container.querySelector<HTMLElement>("diffs-container");
    const row = () =>
      host()?.shadowRoot?.querySelector("[data-line-type=change-deletion][data-line]");
    await vi.waitFor(() => expect(row()?.textContent).toBe("before"));
    const selection = document.getSelection()!;
    selection.selectAllChildren(row()!);
    // Chromium retargets getRangeAt(0) outside the shadow DOM; the button must use the real text rect.
    const rect = selectionActionRect(screen.container);
    const rowRect = row()!.getBoundingClientRect();
    expect(rect).not.toBeNull();
    expect(rect!.top).toBeGreaterThanOrEqual(rowRect.top);
    expect(rect!.bottom).toBeLessThanOrEqual(rowRect.bottom);

    const quote = readDiffQuote(screen.container, rendered, "unstaged", "Working tree");
    expect(quote?.quote).toEqual(
      expect.objectContaining({
        kind: "review",
        comment: expect.objectContaining({
          sectionId: "selection:unstaged",
          filePath: "notes.txt",
          selection: expect.objectContaining({ start: 2, end: 2, side: "deletions" }),
          diff: "@@ -2,1 +0,0 @@\n-before",
          text: "",
        }),
      }),
    );
    selection.removeAllRanges();
    expect(readDiffQuote(screen.container, rendered, "unstaged", "Working tree")).toBeNull();
  },
);
