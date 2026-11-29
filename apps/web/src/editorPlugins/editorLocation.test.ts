import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { EditorViewport, searchLocation, selectionCoordinates } from "./editorLocation";

const isViewport = Schema.is(EditorViewport);

describe("Code Editor locations", () => {
  it("maps UTF-16 search offsets to Monaco's one-based selection", () => {
    const location = searchLocation({
      path: "src/example.ts",
      lineNumber: 17,
      lineContent: "🙂 const target = 1;",
      matchRanges: [{ start: 9, end: 15 }],
    });
    expect(location).toMatchObject({
      path: "src/example.ts",
      viewport: { line: 17, column: 16, anchorLine: 17, anchorColumn: 10 },
    });
    expect(selectionCoordinates(location.viewport)).toEqual({
      start: [17, 10],
      end: [17, 16],
    });
  });

  it("allows an absent neighboring line in the plugin's viewport", () => {
    expect(
      isViewport({
        line: 1,
        column: 1,
        lineText: "export const first = 1;",
        previousText: undefined,
        diffSide: "original",
        baseRevision: "dc4d0cae3fca4f890577a45090f119f38c034eec",
      }),
    ).toBe(true);
  });

  it("uses the source order when a backwards selection is added to chat", () => {
    expect(selectionCoordinates({ line: 20, column: 8, anchorLine: 21, anchorColumn: 3 })).toEqual({
      start: [20, 8],
      end: [21, 3],
    });
    expect(selectionCoordinates({ line: 20, column: 8 })).toBeNull();
  });
});
