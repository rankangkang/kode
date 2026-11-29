import type { EnvironmentId, ProjectContentMatch } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CaseSensitiveIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  RegexIcon,
  WholeWordIcon,
  XIcon,
} from "lucide-react";
import { type RefObject, useState } from "react";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useProjectContentSearch } from "~/state/queries";
import { type EditorWorkspace } from "./editorWorkspace";

interface EditorSearchProps {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly workspace: EditorWorkspace;
  readonly pathname: string | undefined;
  readonly line: number | undefined;
  readonly onChange: (patch: Partial<EditorWorkspace>) => void;
  readonly onOpen: (match: ProjectContentMatch) => void;
}

function matchKey(match: ProjectContentMatch) {
  return `${match.path}\0${match.lineNumber}`;
}

export function EditorSearch({ inputRef, ...props }: EditorSearchProps) {
  const gt = useGT();
  const m = useMessages();
  const theme = useRenderedAppearance();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [visible, setVisible] = useState(100);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dismissed, setDismissed] = useState<{
    searchKey: string;
    matches: ReadonlySet<string>;
  } | null>(null);
  const { workspace } = props;
  const searchKey = JSON.stringify([
    workspace.search,
    workspace.caseSensitive,
    workspace.wholeWord,
    workspace.useRegex,
  ]);
  const search = useProjectContentSearch(
    {
      environmentId: props.environmentId,
      cwd: props.cwd,
      query: workspace.search,
      caseSensitive: workspace.caseSensitive,
      wholeWord: workspace.wholeWord,
      useRegex: workspace.useRegex,
    },
    m,
  );
  const dismissedMatches = dismissed?.searchKey === searchKey ? dismissed.matches : undefined;
  const results = dismissedMatches
    ? search.matches.filter((match) => !dismissedMatches.has(matchKey(match)))
    : search.matches;
  const counts = new Map<string, number>();
  for (const match of results) {
    counts.set(match.path, (counts.get(match.path) ?? 0) + 1);
  }
  const grouped = new Map<string, ProjectContentMatch[]>();
  for (const match of results.slice(0, visible)) {
    const group = grouped.get(match.path);
    if (group) group.push(match);
    else grouped.set(match.path, [match]);
  }
  const matches = Array.from(grouped.values())
    .flat()
    .filter((match) => !collapsed.has(match.path));
  const keyboardIndex = new Map(matches.map((match, index) => [match, index]));
  const allCollapsed = Array.from(grouped.keys()).every((path) => collapsed.has(path));
  const canOpen =
    search.canReadFiles && !search.isPending && !search.invalidRegex && search.error === null;
  const toggleGroup = (path: string) => {
    const next = new Set(collapsed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setCollapsed(next);
    setSelectedIndex(0);
  };
  const update = (patch: Partial<EditorWorkspace>) => {
    props.onChange(patch);
    setSelectedIndex(0);
    setVisible(100);
    setCollapsed(new Set());
    setDismissed(null);
  };
  const open = (match: ProjectContentMatch) => {
    if (canOpen) props.onOpen(match);
  };
  return (
    <section aria-label={gt("Search project contents")} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 border-b px-2 py-1.5">
        <Input
          ref={inputRef}
          nativeInput
          type="text"
          role="searchbox"
          size="compact"
          spellCheck={false}
          aria-label={gt("Search project contents")}
          placeholder={gt("Search project contents…")}
          disabled={!search.canReadFiles}
          value={workspace.search}
          onChange={(event) => update({ search: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || matches.length === 0) return;
            const index = Math.min(selectedIndex, matches.length - 1);
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next =
                (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
              setSelectedIndex(next);
              event.currentTarget
                .closest("section")
                ?.querySelector(`[data-editor-match="${next}"]`)
                ?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter") {
              event.preventDefault();
              const match = matches[index];
              if (match) open(match);
            }
          }}
        />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Match case")}
          title={gt("Match case")}
          aria-pressed={workspace.caseSensitive}
          onClick={() => update({ caseSensitive: !workspace.caseSensitive })}
        >
          <CaseSensitiveIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Match whole word")}
          title={gt("Match whole word")}
          aria-pressed={workspace.wholeWord}
          onClick={() => update({ wholeWord: !workspace.wholeWord })}
        >
          <WholeWordIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Use regular expression")}
          title={gt("Use regular expression")}
          aria-pressed={workspace.useRegex}
          onClick={() => update({ useRegex: !workspace.useRegex })}
        >
          <RegexIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1.5 py-1">
        <div className="flex min-h-8 items-center gap-1 px-1">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">
            {search.isPending
              ? gt("Searching…")
              : (search.error ??
                (search.invalidRegex
                  ? gt("Invalid regular expression")
                  : !search.hasQuery
                    ? gt("Type to search across your project.")
                    : gt(
                        "{count, plural, one {{count} result} other {{count} results}} in {files, plural, one {{files} file} other {{files} files}}",
                        {
                          count: results.length,
                          files: counts.size,
                        },
                      )))}
          </p>
          {canOpen && grouped.size > 0 && (
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={allCollapsed ? gt("Expand all files") : gt("Collapse all files")}
                  onClick={() => {
                    setCollapsed(allCollapsed ? new Set() : new Set(counts.keys()));
                    setSelectedIndex(0);
                  }}
                />
              }
              label={allCollapsed ? gt("Expand all files") : gt("Collapse all files")}
            >
              {allCollapsed ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
            </SharedTooltipTrigger>
          )}
          {search.hasQuery && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Clear search")}
              title={gt("Clear search")}
              onClick={() => {
                update({ search: "" });
                inputRef.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          )}
        </div>
        {canOpen &&
          Array.from(grouped, ([path, group]) => {
            const expanded = !collapsed.has(path);
            const name = path.split("/").at(-1) ?? path;
            const directory = path.slice(0, path.lastIndexOf("/") + 1);
            return (
              <div key={path} className="mb-0.5">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-label={path}
                  className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-start text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onClick={() => toggleGroup(path)}
                >
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={
                      expanded
                        ? "size-3 shrink-0 rotate-90 text-muted-foreground"
                        : "size-3 shrink-0 text-muted-foreground"
                    }
                  />
                  <PierreEntryIcon pathValue={path} theme={theme} kind="file" />
                  <span className="min-w-0 truncate font-medium">{name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {directory.replace(/\/$/, "")}
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
                    {counts.get(path)}
                  </span>
                </button>
                {expanded && (
                  <div className="ms-3.5 border-s border-border/80 ps-1">
                    {group.map((match) => {
                      const index = keyboardIndex.get(match);
                      const current = props.pathname === path && props.line === match.lineNumber;
                      const dismissLabel = gt("Dismiss result on line {line}", {
                        line: match.lineNumber,
                      });
                      return (
                        <div className="group/result flex items-center" key={match.lineNumber}>
                          <SharedTooltipTrigger
                            render={
                              <button
                                type="button"
                                className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center rounded-md px-1.5 text-start font-mono text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[selected=true]:bg-accent"
                                data-editor-match={index}
                                data-selected={index === selectedIndex}
                                aria-current={current ? "location" : undefined}
                                onClick={() => {
                                  if (index !== undefined) setSelectedIndex(index);
                                  open(match);
                                }}
                              />
                            }
                            label={gt("Go to line {line}", { line: match.lineNumber })}
                          >
                            <span className="min-w-0 truncate whitespace-pre">
                              <SearchMatchText match={match} />
                            </span>
                          </SharedTooltipTrigger>
                          <span className="shrink-0 opacity-0 group-focus-within/result:opacity-100 group-hover/result:opacity-100 pointer-coarse:opacity-100">
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={dismissLabel}
                              title={dismissLabel}
                              onClick={() => {
                                setDismissed({
                                  searchKey,
                                  matches: new Set([...(dismissedMatches ?? []), matchKey(match)]),
                                });
                                setSelectedIndex(0);
                                inputRef.current?.focus();
                              }}
                            >
                              <XIcon />
                            </Button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        {canOpen && visible < results.length && (
          <Button size="compact" variant="ghost" onClick={() => setVisible(visible + 100)}>
            <T>Show more results</T>
          </Button>
        )}
        {canOpen && search.truncated && (
          <p className="px-1 py-1 text-xs text-muted-foreground">
            <T>Some search results are omitted.</T>
          </p>
        )}
      </div>
    </section>
  );
}

function SearchMatchText({ match }: { readonly match: ProjectContentMatch }) {
  const { lineContent } = match;
  const leading = lineContent.length - lineContent.trimStart().length;
  const last = match.matchRanges.at(-1);
  return (
    <>
      {match.matchRanges.map((range, index) => {
        const start = match.matchRanges[index - 1]?.end ?? Math.min(leading, range.start);
        const preceding = lineContent.slice(start, range.start);
        return (
          <span key={range.start}>
            {preceding}
            <mark className="rounded-sm bg-primary/15 text-foreground">
              {lineContent.slice(range.start, range.end)}
            </mark>
          </span>
        );
      })}
      {lineContent.slice(last?.end ?? leading)}
    </>
  );
}
