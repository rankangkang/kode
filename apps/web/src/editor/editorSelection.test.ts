import { expect, it } from "vite-plus/test";
import { splitPromptIntoComposerSegments } from "@t3tools/client-runtime/composer-editor/mentions";
import {
  collectSelectionExcerpts,
  editorSelectionLabel,
  editorSelectionsToPlainText,
  formatEditorSelection,
  formatSelectionExcerpt,
  selectionExcerptText,
  type EditorSelection,
} from "@t3tools/shared/selectionExcerpts";

it("keeps a historical editor selection and its verbatim source in a single chat reference", () => {
  const selection: EditorSelection = {
    path: "src/example.ts",
    start: [12, 3],
    end: [16, 1],
    revision: "dc4d0cae3fca4f890577a45090f119f38c034eec",
  };
  const code = "🙂 @src/not-a-mention.ts\r\n~~~\r\nconst arg = '$example';\r\n";
  const source = formatEditorSelection(selection, code);
  const prompt = `Review this.\n${source}\nExplain the change.`;
  const start = "Review this.\n".length;

  expect(source).toContain(code);
  expect(collectSelectionExcerpts(prompt)).toEqual([
    { selection, source, start, end: start + source.length },
  ]);
  expect(splitPromptIntoComposerSegments(prompt)).toContainEqual({
    type: "mention",
    path: selection.path,
    selection,
    source,
  });
  expect(editorSelectionLabel(selection)).toBe("example.ts L12–15 @ dc4d0ca");
  expect(editorSelectionsToPlainText(prompt)).toBe(
    "Review this.\nexample.ts L12–15 @ dc4d0ca\nExplain the change.",
  );
});

it("leaves an invalid or incomplete reference as ordinary text", () => {
  const prompt = '~~~text kode-selection {"path":"../outside","start":[1,1],"end":[1,2]}\na\n~~~';
  expect(editorSelectionsToPlainText(prompt)).toBe(prompt);
  expect(
    collectSelectionExcerpts(
      '~~~text kode-selection {"path":"README.md","start":[1,1],"end":[1,2]}\na',
    ),
  ).toEqual([]);
});

it("keeps a non-file excerpt as one reference without treating the label as a file path", () => {
  const selection = { kind: "excerpt" as const, label: "Build output", source: "tool:fixture" };
  const text = "error\n~~~\n@src/file.ts 🤖";
  const source = formatSelectionExcerpt(selection, text);
  expect(selectionExcerptText(source)).toBe(text);
  expect(splitPromptIntoComposerSegments(source)).toEqual([
    { type: "mention", path: "", selection, source },
  ]);
  expect(editorSelectionsToPlainText(source)).toBe("Build output");
});
