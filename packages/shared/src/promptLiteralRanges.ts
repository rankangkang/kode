import type { Nodes } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { collectSelectionExcerpts } from "./selectionExcerpts.ts";

const markdownParser = unified().use(remarkParse);
const FENCE_OPENER = /^(?:`{3,}|~{3,})/;
const FENCE_CLOSER = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

// Parsed rather than matched: a fence ends with its list item or blockquote, and a four-space
// indent is not one. Only closed fences count: chips are appended at the end of the prompt, and
// an unclosed fence above them would run to the end and silently drop their context.
export function promptLiteralRanges(prompt: string, inline = false, unclosed = false) {
  const excerpts = collectSelectionExcerpts(prompt);
  const ranges = excerpts.map(({ start, end }) => ({ start, end }));
  let markdown = prompt;
  if (excerpts.length > 0) {
    // Excerpt chips remain literal even after an unfinished Markdown fence in the draft.
    let cursor = 0;
    markdown = "";
    for (const { source, start, end } of excerpts) {
      markdown +=
        prompt.slice(cursor, start) +
        source.replace(/[^\r\n]+/g, (line) => " ".repeat(line.length));
      cursor = end;
    }
    markdown += prompt.slice(cursor);
  }
  if (!markdown.includes(inline ? "`" : "```") && !markdown.includes("~~~")) return ranges;
  // Remark omits the leading BOM from its offsets.
  const sourceOffset = markdown.startsWith("\uFEFF") ? 1 : 0;
  const visit = (node: Nodes) => {
    if (node.type === "code" || (inline && node.type === "inlineCode")) {
      const parserStart = node.position?.start.offset;
      const parserEnd = node.position?.end.offset;
      if (parserStart === undefined || parserEnd === undefined) return;
      const start = parserStart + sourceOffset;
      const end = parserEnd + sourceOffset;
      const source = markdown.slice(start, end);
      if (node.type === "inlineCode") {
        ranges.push({ start, end });
        return;
      }
      const opener = FENCE_OPENER.exec(source)?.[0];
      const lastLineStart = Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r")) + 1;
      const closer = FENCE_CLOSER.exec(source.slice(lastLineStart))?.[1];
      const sourceLines = node.position!.end.line - node.position!.start.line + 1;
      const valueLines = node.value.length === 0 ? 0 : node.value.split(/\r\n|\r|\n/).length;
      if (
        opener !== undefined &&
        lastLineStart > 0 &&
        closer !== undefined &&
        closer[0] === opener[0] &&
        closer.length >= opener.length &&
        valueLines + 2 <= sourceLines
      ) {
        ranges.push({ start, end });
      } else if (unclosed && opener !== undefined) {
        ranges.push({ start, end: end + 1 });
      }
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(markdownParser.parse(markdown));
  return ranges.sort((left, right) => left.start - right.start);
}

export function isInsideMarkdownCode(markdown: string, cursor: number): boolean {
  return promptLiteralRanges(markdown, true, true).some(
    ({ start, end }) => start < cursor && cursor < end,
  );
}
