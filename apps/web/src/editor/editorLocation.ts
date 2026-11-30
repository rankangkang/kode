import { ReaderRevision, type ProjectContentMatch, type ReaderLocation } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const EditorPath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^(?![~/])(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\:\0]).+$/),
);
export const isEditorPath = Schema.is(EditorPath);

const coordinate = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export const EditorViewport = Schema.Struct({
  line: coordinate,
  column: coordinate,
  anchorLine: Schema.optionalKey(coordinate),
  anchorColumn: Schema.optionalKey(coordinate),
  lineText: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  previousText: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  nextText: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  scrollTop: Schema.optionalKey(Schema.Finite),
  scrollLeft: Schema.optionalKey(Schema.Finite),
  diffSide: Schema.optionalKey(Schema.Literals(["original", "modified"])),
  baseRevision: Schema.optionalKey(ReaderRevision),
  basePath: Schema.optionalKey(EditorPath),
});
export type EditorViewport = typeof EditorViewport.Type;
export interface EditorLocation {
  readonly path: string;
  readonly viewport?: EditorViewport;
  readonly revision?: string;
}

export function searchLocation(
  match: ProjectContentMatch,
): EditorLocation & { readonly viewport: EditorViewport } {
  const range = match.matchRanges[0];
  return {
    path: match.path,
    viewport: {
      line: match.lineNumber,
      column: range ? range.end + 1 : 1,
      ...(range ? { anchorLine: match.lineNumber, anchorColumn: range.start + 1 } : {}),
      ...(match.lineContent.length <= 256 ? { lineText: match.lineContent } : {}),
    },
  };
}

export function symbolLocation(location: ReaderLocation, revision?: string): EditorLocation {
  return {
    path: location.path,
    viewport: {
      line: location.endLine ?? location.line,
      column: location.endColumn ?? location.column,
      anchorLine: location.line,
      anchorColumn: location.column,
    },
    ...(revision ? { revision } : {}),
  };
}

export function selectionCoordinates(viewport: EditorViewport) {
  const anchorLine = viewport.anchorLine ?? viewport.line;
  const anchorColumn = viewport.anchorColumn ?? viewport.column;
  if (anchorLine === viewport.line && anchorColumn === viewport.column) return null;
  const anchor = [anchorLine, anchorColumn] as const;
  const cursor = [viewport.line, viewport.column] as const;
  const forward =
    anchorLine < viewport.line || (anchorLine === viewport.line && anchorColumn < viewport.column);
  return { start: forward ? anchor : cursor, end: forward ? cursor : anchor };
}
