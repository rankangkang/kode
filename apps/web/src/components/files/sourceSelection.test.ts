import { describe, expect, it, vi } from "vite-plus/test";

import {
  editorPointsForTextRange,
  excerptForEditorRange,
  SourceSelection,
} from "./sourceSelection";

describe("editorPointsForTextRange", () => {
  it("keeps a single-line span on that line", () => {
    expect(editorPointsForTextRange("abc\ndef", 0, 3)).toEqual({
      text: "abc",
      start: [1, 1],
      end: [1, 4],
    });
  });

  it("puts a selection that ends on a line break at the next line", () => {
    expect(editorPointsForTextRange("abc\ndef", 0, 4)).toEqual({
      text: "abc\n",
      start: [1, 1],
      end: [2, 1],
    });
    expect(editorPointsForTextRange("abc\r\ndef", 0, 5)?.end).toEqual([2, 1]);
  });

  it("drops an empty or blank span", () => {
    expect(editorPointsForTextRange("abc", 1, 1)).toBeNull();
    expect(editorPointsForTextRange("a \n b", 1, 3)).toBeNull();
  });
});

it("reads the exact unsaved editor selection with UTF-16 columns and CRLF", () => {
  expect(
    excerptForEditorRange("one\r\n🙂new\r\nlast", {
      start: { line: 1, character: 2 },
      end: { line: 2, character: 2 },
    }),
  ).toEqual({ text: "new\r\nla", start: [2, 3], end: [3, 3] });
});

it("indexes editable source once per text version, including repeated reads of a selection", () => {
  const selection = new SourceSelection();
  const text = "one\r\n🙂new\r\nlast";
  const range = { start: { line: 1, character: 2 }, end: { line: 2, character: 2 } };
  using scan = vi.spyOn(String.prototype, "matchAll");
  expect(selection.excerptForEditorRange(text, range)?.text).toBe("new\r\nla");
  expect(selection.excerptForEditorRange(text, range)?.text).toBe("new\r\nla");
  expect(
    scan.mock.calls.filter(
      ([pattern]) => pattern instanceof RegExp && pattern.source === /\r\n|\r|\n/g.source,
    ),
  ).toHaveLength(1);
  expect(selection.excerptForEditorRange("one\r\n🙂old\r\nlast", range)?.text).toBe("old\r\nla");
  expect(
    scan.mock.calls.filter(
      ([pattern]) => pattern instanceof RegExp && pattern.source === /\r\n|\r|\n/g.source,
    ),
  ).toHaveLength(2);
});
