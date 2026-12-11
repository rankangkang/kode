import { Fragment, type ReactNode } from "react";
import { parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import type { RootContent, PhrasingContent } from "mdast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
const parser = unified().use(remarkParse).use(remarkGfm);
export function safeHref(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
function node(
  value: RootContent | PhrasingContent,
  onOpenFile?: (path: string) => void,
): ReactNode {
  const children =
    "children" in value
      ? value.children.map((child, index) => (
          <Fragment key={child.position?.start.offset ?? index}>{node(child, onOpenFile)}</Fragment>
        ))
      : null;
  switch (value.type) {
    case "text":
      return value.value;
    case "paragraph":
      return <p>{children}</p>;
    case "heading":
      return <h3>{children}</h3>;
    case "strong":
      return <strong>{children}</strong>;
    case "emphasis":
      return <em>{children}</em>;
    case "delete":
      return <del>{children}</del>;
    case "inlineCode":
      return <code>{value.value}</code>;
    case "code":
      return (
        <pre>
          <code>{value.value}</code>
        </pre>
      );
    case "list":
      return value.ordered ? <ol>{children}</ol> : <ul>{children}</ul>;
    case "listItem":
      return (
        <li>
          {value.checked === null ? null : value.checked ? "☑ " : "☐ "}
          {children}
        </li>
      );
    case "blockquote":
      return <blockquote>{children}</blockquote>;
    case "link":
      return safeHref(value.url) ? (
        <a href={safeHref(value.url)} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      ) : onOpenFile && parseMarkdownFileLink(value.url) ? (
        <button
          className="text-button"
          onClick={() => onOpenFile(parseMarkdownFileLink(value.url)!.path)}
        >
          {children}
        </button>
      ) : (
        children
      );
    case "image":
      return <span>{value.alt ?? value.url}</span>;
    case "break":
      return <br />;
    case "thematicBreak":
      return <hr />;
    case "table":
      return (
        <div className="table-scroll">
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
      );
    case "tableRow":
      return <tr>{children}</tr>;
    case "tableCell":
      return <td>{children}</td>;
    default:
      return null;
  }
}
export function Markdown({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (path: string) => void;
}) {
  return (
    <div className="markdown">
      {parser.parse(text).children.map((child, index) => (
        <Fragment key={child.position?.start.offset ?? index}>{node(child, onOpenFile)}</Fragment>
      ))}
    </div>
  );
}
