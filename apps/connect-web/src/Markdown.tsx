import { CodeBlockFrame } from "@t3tools/client-ui/code-block";
import { Button } from "@t3tools/client-ui/button";
import { Check, Copy, WrapText } from "lucide-react";
import { useGT, T } from "gt-react";
import { InlineButton } from "@t3tools/client-ui/button";
import { Fragment, useState, type ReactNode } from "react";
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
      if (value.depth === 1) return <h1>{children}</h1>;
      if (value.depth === 2) return <h2>{children}</h2>;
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
      return <CodeBlock code={value.value} language={value.lang ?? ""} />;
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
        <InlineButton onClick={() => onOpenFile(parseMarkdownFileLink(value.url)!.path)}>
          {children}
        </InlineButton>
      ) : (
        children
      );
    case "image":
      return onOpenFile && parseMarkdownFileLink(value.url) ? (
        <InlineButton onClick={() => onOpenFile(parseMarkdownFileLink(value.url)!.path)}>
          {value.alt || value.url}
        </InlineButton>
      ) : safeHref(value.url) ? (
        <a href={safeHref(value.url)} target="_blank" rel="noopener noreferrer">
          {value.alt || value.url}
        </a>
      ) : (
        <span>{value.alt ?? value.url}</span>
      );
    case "break":
      return <br />;
    case "thematicBreak":
      return <hr />;
    case "table":
      return (
        <div className="overflow-x-auto">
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

function CodeBlock({ code, language }: { code: string; language: string }) {
  const gt = useGT();
  const [wrapped, setWrapped] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <CodeBlockFrame
      language={language}
      wrapped={wrapped}
      actions={
        <span
          className="flex items-center gap-0.5"
          role="toolbar"
          aria-label={gt`Code block actions`}
        >
          <Button
            variant={wrapped ? "secondary" : "ghost-muted"}
            size="icon-sm-pill"
            aria-label={wrapped ? gt`Disable line wrap` : gt`Wrap lines`}
            aria-pressed={wrapped}
            onClick={() => setWrapped(!wrapped)}
          >
            <WrapText />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-sm-pill"
            aria-label={copied === code ? gt`Copied` : gt`Copy code`}
            onClick={() => {
              setFailed(false);
              void (navigator.clipboard?.writeText(code) ?? Promise.reject()).then(
                () => setCopied(code),
                () => setFailed(true),
              );
            }}
          >
            {copied === code ? <Check /> : <Copy />}
          </Button>
        </span>
      }
    >
      <pre className={wrapped ? "whitespace-pre-wrap! break-words" : "whitespace-pre!"}>
        <code>{code}</code>
      </pre>
      {failed && (
        <p role="alert" className="px-3 text-caption text-danger-foreground">
          <T>Could not copy. Select the code to copy it manually.</T>
        </p>
      )}
    </CodeBlockFrame>
  );
}
