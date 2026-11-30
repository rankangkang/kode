import { expect, it } from "vite-plus/test";
import { splitPromptIntoComposerSegments } from "~/composer-editor-mentions";
import {
  collectEditorSelections,
  editorSelectionLabel,
  editorSelectionsToPlainText,
  formatEditorSelection,
  type EditorSelection,
} from "./editorSelection";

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
  expect(collectEditorSelections(prompt)).toEqual([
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
    collectEditorSelections(
      '~~~text kode-selection {"path":"README.md","start":[1,1],"end":[1,2]}\na',
    ),
  ).toEqual([]);
});
