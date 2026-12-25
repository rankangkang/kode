import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReaderLocation, ReaderQueryKind } from "@t3tools/contracts/editorWorkspace";
import { n, plural, part, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import type { EditorLocation } from "./editorLocation";

export interface EditorSymbolResults {
  readonly source: EditorLocation;
  readonly symbol: string | null;
  readonly kind: ReaderQueryKind;
  readonly locations: ReadonlyArray<ReaderLocation>;
  readonly error?: string;
  readonly pending: boolean;
}

interface EditorReferencesProps {
  readonly results: EditorSymbolResults;
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly current: EditorLocation | null;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
  readonly onOpen: (location: ReaderLocation) => void;
}

const GROUP_PAGE = 16;
const locationKey = (location: ReaderLocation) =>
  `${location.path}:${location.line}:${location.column}:${location.endLine ?? ""}:${location.endColumn ?? ""}`;

export function EditorReferences(props: EditorReferencesProps) {
  const gt = useGT();
  const { results } = props;
  const [visible, setVisible] = useState(GROUP_PAGE);
  const grouped = new Map<string, ReaderLocation[]>();
  const seen = new Set<string>();
  for (const location of results.locations) {
    const key = locationKey(location);
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = grouped.get(location.path);
    if (existing) existing.push(location);
    else grouped.set(location.path, [location]);
  }
  const kind =
    results.kind === "callers"
      ? gt`Callers`
      : results.kind === "definition"
        ? gt`Definitions`
        : results.kind === "implementation"
          ? gt`Implementations`
          : results.kind === "typeDefinition"
            ? gt`Type definitions`
            : gt`References`;
  const title =
    results.symbol && results.kind === "references"
      ? gt`References to ${{ symbol: results.symbol }}`
      : [kind, results.symbol].filter(Boolean).join(" ");
  const groups = [...grouped].sort(([a], [b]) => a.localeCompare(b));
  const counts = { count: seen.size, files: grouped.size };
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={kind}>
      <div className="flex min-h-9 items-center gap-1.5 px-3 py-1">
        <SharedTooltipTrigger
          render={
            <span
              className="min-w-0 flex-1 line-clamp-2 text-xs font-medium leading-4"
              aria-label={title}
            />
          }
          label={title}
        >
          {title}
        </SharedTooltipTrigger>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Refresh results`}
          title={gt`Refresh results`}
          disabled={results.pending}
          onClick={props.onRefresh}
        >
          <RotateCwIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close editor sidebar`}
          title={gt`Close editor sidebar`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      <p
        className="flex items-center gap-1.5 px-2.5 py-2 text-xs text-muted-foreground"
        role="status"
      >
        {results.pending ? (
          <>
            <Spinner size="xs" />
            <T>Finding symbol locations…</T>
          </>
        ) : (
          (results.error ??
          (results.kind === "references"
            ? gt`${plural({ count: counts.count }, { one: part`${{ count: counts.count }} reference`, other: part`${{ count: counts.count }} references` })} in ${plural({ files: counts.files }, { one: part`${{ files: counts.files }} file`, other: part`${{ files: counts.files }} files` })}`
            : gt`${plural({ count: counts.count }, { one: part`${n} match`, other: part`${n} matches` })} in ${plural({ files: counts.files }, { one: part`${n} file`, other: part`${n} files` })}`))
        )}
      </p>
      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {groups.slice(0, visible).map(([path, matches], index) => (
          <ReferenceGroup
            key={path}
            path={path}
            matches={matches}
            defaultOpen={index < GROUP_PAGE}
            environmentId={props.environmentId}
            cwd={props.cwd}
            revision={results.source.revision}
            current={props.current}
            onOpen={props.onOpen}
          />
        ))}
        {grouped.size > visible && (
          <Button size="compact" variant="ghost" onClick={() => setVisible(visible + GROUP_PAGE)}>
            <T>Show more results</T>
          </Button>
        )}
      </div>
    </div>
  );
}

function ReferenceGroup(props: {
  readonly path: string;
  readonly matches: ReadonlyArray<ReaderLocation>;
  readonly defaultOpen: boolean;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly revision: string | undefined;
  readonly current: EditorLocation | null;
  readonly onOpen: (location: ReaderLocation) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const theme = useRenderedAppearance();
  const [open, setOpen] = useState(props.defaultOpen);
  const [limit, setLimit] = useState(40);
  const current = useEnvironmentQuery(
    open && !props.revision
      ? projectEnvironment.readFile({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, relativePath: props.path },
        })
      : null,
    messages,
  );
  const history = useEnvironmentQuery(
    open && props.revision
      ? serverEnvironment.readerDocument({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, revision: props.revision, path: props.path },
        })
      : null,
    messages,
  );
  const lines = (
    current.data?.readOnly ? undefined : (current.data?.contents ?? history.data?.contents)
  )?.split(/\r?\n/);
  const file = props.path.split("/").at(-1);
  const parent = props.path.split("/").slice(0, -1).join("/");
  return (
    <div className="mb-0.5">
      <button
        type="button"
        aria-expanded={open}
        aria-label={props.path}
        className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-start text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={
            open
              ? "size-3 shrink-0 rotate-90 text-muted-foreground"
              : "size-3 shrink-0 text-muted-foreground"
          }
        />
        <PierreEntryIcon pathValue={props.path} theme={theme} kind="file" />
        <span className="min-w-0 truncate font-medium">{file}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{parent}</span>
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
          {props.matches.length}
        </span>
      </button>
      {open && (
        <div className="ms-3.5 border-s border-border/80 ps-1">
          {props.matches.slice(0, limit).map((match) => {
            const line = lines?.[match.line - 1];
            const start = match.column - 1;
            const end =
              match.endLine === match.line ? (match.endColumn ?? match.column) - 1 : start;
            const selected =
              props.current?.path === match.path &&
              props.current.viewport?.line === (match.endLine ?? match.line) &&
              props.current.viewport?.column === (match.endColumn ?? match.column);
            return (
              <button
                key={locationKey(match)}
                type="button"
                aria-current={selected ? "location" : undefined}
                aria-label={gt`Go to line ${{ line: match.line }}`}
                className="flex min-h-7 w-full min-w-0 cursor-pointer items-center rounded-md px-1.5 text-start font-mono text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=location]:bg-accent"
                onClick={() => props.onOpen(match)}
              >
                <span className="min-w-0 truncate whitespace-pre">
                  {line === undefined ? (
                    match.label === match.path ? (
                      gt`Go to line ${{ line: match.line }}`
                    ) : (
                      match.label
                    )
                  ) : (
                    <>
                      {line.slice(0, start).trimStart()}
                      <mark className="rounded-sm bg-primary/15 text-foreground">
                        {line.slice(start, end)}
                      </mark>
                      {line.slice(Math.max(start, end))}
                    </>
                  )}
                </span>
              </button>
            );
          })}
          {props.matches.length > limit && (
            <Button size="compact" variant="ghost" onClick={() => setLimit(limit + 40)}>
              <T>Show more results</T>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
