import { ReaderRevision } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
export const EditorPath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^(?![~/])(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*[\\:\0]).+$/),
);
export const isEditorPath = Schema.is(EditorPath);

const coordinate = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const point = Schema.Tuple([coordinate, coordinate]);
const EditorSelection = Schema.Struct({
  path: EditorPath,
  start: point,
  end: point,
  revision: Schema.optionalKey(ReaderRevision),
}).check(
  Schema.makeFilter(
    ({ start, end }) => end[0] > start[0] || (end[0] === start[0] && end[1] > start[1]),
  ),
);
export type EditorSelection = typeof EditorSelection.Type;

const TextSelection = Schema.Struct({
  kind: Schema.Literal("excerpt"),
  label: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)),
  source: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096)),
  sourceId: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096))),
});
export type TextSelection = typeof TextSelection.Type;
export type SelectionExcerpt = EditorSelection | TextSelection;

export const isEditorSelection = Schema.is(EditorSelection);
export const isTextSelection = Schema.is(TextSelection);
const selectionFence = "text kode-selection ";
export const SELECTION_EXCERPT_MAX_CHARS = 64_000;

export function formatEditorSelection(selection: EditorSelection, text: string) {
  return formatSelectionExcerpt(selection, text);
}

export function formatSelectionExcerpt(selection: SelectionExcerpt, text: string) {
  let tildes = 3;
  for (const match of text.matchAll(/^ {0,3}(~{3,})/gm)) {
    const run = match[1]!;
    tildes = Math.max(tildes, run.length + 1);
  }
  // JSON metadata can contain backticks from a filename. Tilde fences permit them.
  const fence = "~".repeat(tildes);

  return `${fence}${selectionFence}${JSON.stringify(selection)}\n${text}\n${fence}`;
}

export function collectSelectionExcerpts(prompt: string) {
  const selections: Array<{
    selection: SelectionExcerpt;
    source: string;
    start: number;
    end: number;
  }> = [];
  if (!prompt.includes(selectionFence)) return selections;
  let previousEnd = 0;
  for (const match of prompt.matchAll(/^(~{3,})text kode-selection ([^\r\n]{1,65536})\r?\n/gm)) {
    if (match.index < previousEnd) continue;
    let selection: unknown;
    try {
      selection = JSON.parse(match[2]!);
    } catch {
      continue;
    }
    if (!isEditorSelection(selection) && !isTextSelection(selection)) continue;
    const textStart = match.index + match[0].length;
    const close = "\n" + match[1];
    const end = prompt.indexOf(close, textStart);
    if (
      end < 0 ||
      end - textStart > SELECTION_EXCERPT_MAX_CHARS ||
      !/^(?:\r?\n|$)/.test(prompt.slice(end + close.length, end + close.length + 2))
    )
      continue;
    const next = end + close.length;
    selections.push({
      selection,
      source: prompt.slice(match.index, next),
      start: match.index,
      end: next,
    });
    previousEnd = next;
  }
  return selections;
}

export function editorSelectionLabel(selection: EditorSelection) {
  const name = selection.path.split("/").at(-1) ?? selection.path;
  const first = selection.start[0];
  const last = Math.max(first, selection.end[0] - (selection.end[1] === 1 ? 1 : 0));
  const lines = first === last ? `L${first}` : `L${first}–${last}`;
  return selection.revision
    ? `${name} ${lines} @ ${selection.revision.slice(0, 7)}`
    : `${name} ${lines}`;
}

export function selectionExcerptLabel(selection: SelectionExcerpt) {
  return isTextSelection(selection) ? selection.label : editorSelectionLabel(selection);
}

export function selectionExcerptText(source: string) {
  return source.slice(source.indexOf("\n") + 1, source.lastIndexOf("\n"));
}

export function editorSelectionsToPlainText(prompt: string) {
  const selections = collectSelectionExcerpts(prompt);
  if (selections.length === 0) return prompt;
  let result = "";
  let position = 0;
  for (const { selection, start, end } of selections) {
    result += prompt.slice(position, start) + selectionExcerptLabel(selection);
    position = end;
  }
  return result + prompt.slice(position);
}
