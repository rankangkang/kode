import { useRef, useState } from "react";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { GitDiscardChangesInput, GitPartialChangeInput } from "@t3tools/contracts/git";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";
import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CloudUploadIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  GitCommitIcon,
  ListFilterIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";

import type { DraftId } from "~/composerDraftStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useRetainedScopedValue } from "~/hooks/useRetainedScopedValue";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { createGitDiffFileContentsLoader } from "~/lib/diffFileContents";
import {
  fnv1a32,
  getRenderablePatch,
  resolveFileDiffPath,
  useDiffThemeName,
} from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import { DiffFilePathCopyButton } from "../DiffFilePathCopyButton";
import { GitActionsControl } from "../GitActionsControl";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { FileExplorerPane } from "../files/FileExplorerPane";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Group, GroupSeparator } from "../ui/group";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AnnotatableCodeView } from "./AnnotatableCodeView";
import { DiffViewedToggle, useViewedFiles } from "./DiffViewedToggle";
import { getDiffHeaderClickAction } from "./diffHeaderClick";
import { reportWorkingTreeMutationResult } from "./sourceControlActions";
import { useCodeViewFileReveal } from "./useCodeViewFileReveal";
import { useReviewFilePatches } from "./useReviewFilePatches";

type TreeStatusFilter = "all" | "staged" | "unstaged" | "untracked" | "unviewed";

function selectionIncludesChange(file: FileDiffMetadata, range: SelectedLineRange): boolean {
  const points = file.hunks.flatMap((hunk) =>
    hunk.hunkContent.flatMap<{ old: number | null; new: number | null; changed: boolean }>(
      (block) => {
        const oldLine = hunk.deletionStart + block.deletionLineIndex - hunk.deletionLineIndex;
        const newLine = hunk.additionStart + block.additionLineIndex - hunk.additionLineIndex;
        return block.type === "context"
          ? Array.from({ length: block.lines }, (_, index) => ({
              old: oldLine + index,
              new: newLine + index,
              changed: false,
            }))
          : [
              ...Array.from({ length: block.deletions }, (_, index) => ({
                old: oldLine + index,
                new: null,
                changed: true,
              })),
              ...Array.from({ length: block.additions }, (_, index) => ({
                old: null,
                new: newLine + index,
                changed: true,
              })),
            ];
      },
    ),
  );
  const startSide = range.side ?? "additions";
  const endSide = range.endSide ?? startSide;
  const start = points.findIndex(
    (point) => (startSide === "deletions" ? point.old : point.new) === range.start,
  );
  const end = points.findIndex(
    (point) => (endSide === "deletions" ? point.old : point.new) === range.end,
  );
  if (start >= 0 && end >= 0) {
    return points
      .slice(Math.min(start, end), Math.max(start, end) + 1)
      .some((point) => point.changed);
  }
  // When the selection starts or ends in expanded unchanged context outside any hunk,
  // check whether any changed line falls within the selected line span.
  const lineMin = Math.min(range.start, range.end);
  const lineMax = Math.max(range.start, range.end);
  return points.some((point) => {
    if (!point.changed) return false;
    if (point.old !== null && (startSide === "deletions" || endSide === "deletions")) {
      if (point.old >= lineMin && point.old <= lineMax) return true;
    }
    if (point.new !== null && (startSide === "additions" || endSide === "additions")) {
      if (point.new >= lineMin && point.new <= lineMax) return true;
    }
    // In unified view, a selection spanning from unchanged context across a hunk on the other side
    // still covers changed lines whose line numbers sit between the endpoints.
    const approxLine = point.new ?? point.old;
    return approxLine !== null && approxLine >= lineMin && approxLine <= lineMax;
  });
}

function useWorkingTreeSource(
  environmentId: EnvironmentId,
  cwd: string,
  kind: "staged" | "unstaged",
  enabled: boolean,
  ignoreWhitespace: boolean,
  revision: string | undefined,
  mutationId: string | null,
  theme: "light" | "dark",
) {
  const input = {
    cwd,
    sourceKind: kind,
    metadataOnly: true,
    includeFileFingerprints: true,
    ignoreWhitespace,
  };
  const query = useEnvironmentQuery(
    enabled
      ? revisionedQuery(
          reviewEnvironment.diffPreview({ environmentId, input }),
          mutationId ?? undefined,
          revision === undefined ? {} : { detail: revision },
        )
      : null,
  );
  const data = useRetainedScopedValue(
    JSON.stringify([environmentId, cwd, kind, ignoreWhitespace]),
    query.data,
    !enabled,
  );
  const source = data?.sources.find((source) => source.kind === kind) ?? null;
  const patches = useReviewFilePatches({
    enabled,
    environmentId,
    cwd,
    source,
    baseRef: source?.baseRef ?? null,
    ignoreWhitespace,
    theme,
    previewInput: input,
    preview: source ? getRenderablePatch(source.diff, `local:${kind}:${theme}`) : null,
    startsFolded: false,
  });
  return {
    kind,
    source,
    query,
    patches,
    filesByPath: new Map(source?.files?.map((file) => [file.path, file])),
  };
}

type Side = ReturnType<typeof useWorkingTreeSource>;
type SourceFile = NonNullable<ReviewDiffPreviewSource["files"]>[number];

interface TreeFolderNode {
  readonly kind: "folder";
  readonly path: string;
  readonly label: string;
  readonly depth: number;
  readonly descendantPaths: readonly string[];
}

interface TreeFileNode {
  readonly kind: "file";
  readonly path: string;
  readonly label: string;
  readonly depth: number;
  readonly file: SourceFile;
}

type TreeRow = TreeFolderNode | TreeFileNode;

interface RawDir {
  readonly name: string;
  readonly path: string;
  readonly dirs: Map<string, RawDir>;
  readonly files: SourceFile[];
}

function buildCompactTreeRows(
  files: ReadonlyArray<SourceFile>,
  closedFolders: ReadonlySet<string>,
  expandAll: boolean,
): { readonly rows: TreeRow[]; readonly folderPaths: ReadonlySet<string> } {
  const root: RawDir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const file of files.toSorted((a, b) => a.path.localeCompare(b.path))) {
    const parts = file.path.split("/");
    let current = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i]!;
      const nextPath = current.path ? `${current.path}/${segment}` : segment;
      let child = current.dirs.get(segment);
      if (!child) {
        child = { name: segment, path: nextPath, dirs: new Map(), files: [] };
        current.dirs.set(segment, child);
      }
      current = child;
    }
    current.files.push(file);
  }

  const collectDescendants = (dir: RawDir): string[] => [
    ...dir.files.filter((file) => !file.conflicted).map((file) => file.path),
    ...[...dir.dirs.values()].flatMap(collectDescendants),
  ];

  const rows: TreeRow[] = [];
  const folderPaths = new Set<string>();

  const walk = (dir: RawDir, depth: number) => {
    const sortedDirs = [...dir.dirs.values()].toSorted((a, b) => a.name.localeCompare(b.name));
    for (const child of sortedDirs) {
      // Compress single-child directories (`a/b/c`) like DiffFileTree does.
      let compact = child;
      let label = child.name;
      while (compact.files.length === 0 && compact.dirs.size === 1) {
        const onlyChild = [...compact.dirs.values()][0]!;
        label = `${label}/${onlyChild.name}`;
        compact = onlyChild;
      }
      folderPaths.add(compact.path);
      rows.push({
        kind: "folder",
        path: compact.path,
        label,
        depth,
        descendantPaths: collectDescendants(compact),
      });
      if (expandAll || !closedFolders.has(compact.path)) {
        walk(compact, depth + 1);
      }
    }
    for (const file of dir.files) {
      rows.push({
        kind: "file",
        path: file.path,
        label: file.path.split("/").at(-1) ?? file.path,
        depth,
        file,
      });
    }
  };

  walk(root, 0);
  return { rows, folderPaths };
}

function fileStatusBadge(file: SourceFile): {
  readonly code: string;
  readonly className: string;
} {
  if (file.conflicted) return { code: "!", className: "text-destructive" };
  if (file.untracked) return { code: "U", className: "text-diff-addition-foreground" };
  if (file.changeType === "new") return { code: "A", className: "text-diff-addition-foreground" };
  if (file.changeType === "deleted") {
    return { code: "D", className: "text-diff-deletion-foreground" };
  }
  if (file.previousPath) return { code: "R", className: "text-primary" };
  return { code: "M", className: "text-warning" };
}

function SourceControlFiles({
  environmentId,
  cwd,
  side,
  query,
  statusFilter,
  hideTestFiles,
  viewedFiles,
  partialPaths,
  activeFileKey,
  pendingPaths,
  theme,
  onSelect,
  onAction,
  canWrite,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  side: Side;
  query: string;
  statusFilter: TreeStatusFilter;
  hideTestFiles: boolean;
  viewedFiles: Record<string, string>;
  partialPaths: ReadonlySet<string>;
  activeFileKey: string | null;
  pendingPaths: ReadonlySet<string>;
  theme: "light" | "dark";
  onSelect: (path: string) => void;
  onAction: (action: "stage" | "unstage" | "discard", paths?: string[]) => void;
  canWrite: boolean;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(new Set());

  const allSideFiles = side.source?.files ?? [];
  const filteredFiles = allSideFiles.filter((file) => {
    if (hideTestFiles && isTestChangedFile(file.path)) return false;
    if (query && !file.path.toLowerCase().includes(query.toLowerCase())) return false;
    if (statusFilter === "untracked" && !file.untracked) return false;
    if (statusFilter === "unviewed") {
      const key = JSON.stringify([environmentId, cwd, side.kind, file.path]);
      if (file.fingerprint && viewedFiles[key] === file.fingerprint) return false;
    }
    return true;
  });

  const { rows, folderPaths } = buildCompactTreeRows(filteredFiles, closedFolders, Boolean(query));
  const allActionPending = pendingPaths.has("*");

  return (
    <section aria-label={side.kind === "staged" ? gt`Staged changes` : gt`Unstaged changes`}>
      <div className="sticky top-0 z-10 flex h-8 items-center gap-1 border-y border-border/50 bg-background/95 px-2 text-xs backdrop-blur-xs">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 text-left font-medium text-foreground"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? (
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">
            {side.kind === "staged" ? gt`Staged changes` : gt`Unstaged changes`}
          </span>
          <span className="ml-0.5 tabular-nums text-muted-foreground">
            ({filteredFiles.length})
          </span>
        </button>
        {folderPaths.size > 0 ? (
          <SharedTooltipTrigger
            label={closedFolders.size ? gt`Expand all folders` : gt`Collapse all folders`}
            render={
              <Button
                variant="ghost"
                size="icon-micro"
                aria-label={closedFolders.size ? gt`Expand all folders` : gt`Collapse all folders`}
                onClick={() =>
                  setClosedFolders(closedFolders.size ? new Set() : new Set(folderPaths))
                }
              />
            }
          >
            {closedFolders.size ? (
              <ChevronsUpDownIcon className="size-3" />
            ) : (
              <ChevronsDownUpIcon className="size-3" />
            )}
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={side.kind === "staged" ? gt`Unstage all` : gt`Stage all`}
          render={
            <Button
              variant="ghost"
              size="icon-micro"
              disabled={!canWrite || allActionPending || !allSideFiles.length}
              aria-label={side.kind === "staged" ? gt`Unstage all` : gt`Stage all`}
              onClick={() => onAction(side.kind === "staged" ? "unstage" : "stage")}
            />
          }
        >
          {side.kind === "staged" ? (
            <MinusIcon className="size-3" />
          ) : (
            <PlusIcon className="size-3" />
          )}
        </SharedTooltipTrigger>
        {side.kind === "unstaged" ? (
          <SharedTooltipTrigger
            label={gt`Discard all unstaged changes`}
            render={
              <Button
                variant="ghost-destructive"
                size="icon-micro"
                disabled={!canWrite || allActionPending || !allSideFiles.length}
                aria-label={gt`Discard all unstaged changes`}
                onClick={() => onAction("discard")}
              />
            }
          >
            <RotateCcwIcon className="size-3" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {collapsed ? null : filteredFiles.length > 0 ? (
        <div className="space-y-0.5 px-1.5 py-1">
          {rows.map((row) => {
            if (row.kind === "folder") {
              const folderPending =
                allActionPending || row.descendantPaths.some((path) => pendingPaths.has(path));
              return (
                <div
                  key={`folder:${row.path}`}
                  style={{ paddingLeft: 4 + row.depth * 12 }}
                  className="group flex h-7 min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-accent/50"
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1 truncate text-left text-xs text-muted-foreground hover:text-foreground"
                    aria-expanded={Boolean(query) || !closedFolders.has(row.path)}
                    onClick={() =>
                      setClosedFolders((current) => {
                        const next = new Set(current);
                        if (!next.delete(row.path)) next.add(row.path);
                        return next;
                      })
                    }
                  >
                    {!query && closedFolders.has(row.path) ? (
                      <ChevronRightIcon className="size-3 shrink-0" />
                    ) : (
                      <ChevronDownIcon className="size-3 shrink-0" />
                    )}
                    <span className="truncate">{row.label}</span>
                  </button>
                  {canWrite && row.descendantPaths.length > 0 ? (
                    <span className="flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                      <SharedTooltipTrigger
                        label={side.kind === "staged" ? gt`Unstage folder` : gt`Stage folder`}
                        render={
                          <Button
                            variant="ghost"
                            size="icon-micro"
                            disabled={folderPending}
                            aria-label={
                              side.kind === "staged"
                                ? gt`Unstage ${{ path: row.path }}`
                                : gt`Stage ${{ path: row.path }}`
                            }
                            onClick={() =>
                              onAction(side.kind === "staged" ? "unstage" : "stage", [
                                ...row.descendantPaths,
                              ])
                            }
                          />
                        }
                      >
                        {side.kind === "staged" ? (
                          <MinusIcon className="size-3" />
                        ) : (
                          <PlusIcon className="size-3" />
                        )}
                      </SharedTooltipTrigger>
                    </span>
                  ) : null}
                </div>
              );
            }

            const { file } = row;
            const fileKey = JSON.stringify([environmentId, cwd, side.kind, file.path]);
            const isSelected = activeFileKey === fileKey;
            const filePending = allActionPending || pendingPaths.has(file.path);
            const badge = fileStatusBadge(file);
            const isViewed = Boolean(file.fingerprint && viewedFiles[fileKey] === file.fingerprint);

            return (
              <div
                key={`file:${file.path}`}
                style={{ paddingLeft: 6 + row.depth * 12 }}
                className={cn(
                  "group flex h-7 min-w-0 items-center gap-1 rounded-md pr-1 transition-colors",
                  isSelected ? "bg-accent text-foreground" : "hover:bg-accent/50",
                )}
              >
                <SharedTooltipTrigger
                  label={
                    partialPaths.has(file.path)
                      ? gt`${{ path: file.path }} (staged and unstaged changes)`
                      : file.path
                  }
                  render={
                    <button
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs"
                      onClick={() => onSelect(file.path)}
                    />
                  }
                >
                  <PierreEntryIcon
                    pathValue={file.path}
                    kind="file"
                    theme={theme}
                    className="size-3.5 shrink-0"
                  />
                  <span
                    className={cn("min-w-0 flex-1 truncate", isViewed && "text-muted-foreground")}
                  >
                    {row.label}
                  </span>
                  {partialPaths.has(file.path) ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-primary/70"
                    />
                  ) : null}
                  <DiffStatLabel
                    additions={file.additions}
                    deletions={file.deletions}
                    layout="inline"
                    className="shrink-0 text-2xs group-hover:hidden group-focus-within:hidden"
                  />
                  <span
                    className={cn(
                      "w-3 shrink-0 text-center font-mono text-2xs font-medium group-hover:hidden group-focus-within:hidden",
                      badge.className,
                    )}
                  >
                    {badge.code}
                  </span>
                </SharedTooltipTrigger>
                <span className="hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex">
                  <SharedTooltipTrigger
                    label={side.kind === "staged" ? gt`Unstage file` : gt`Stage file`}
                    render={
                      <Button
                        variant="ghost"
                        size="icon-micro"
                        disabled={!canWrite || filePending || file.conflicted}
                        aria-label={
                          side.kind === "staged"
                            ? gt`Unstage ${{ path: file.path }}`
                            : gt`Stage ${{ path: file.path }}`
                        }
                        onClick={() =>
                          onAction(side.kind === "staged" ? "unstage" : "stage", [file.path])
                        }
                      />
                    }
                  >
                    {side.kind === "staged" ? (
                      <MinusIcon className="size-3" />
                    ) : (
                      <PlusIcon className="size-3" />
                    )}
                  </SharedTooltipTrigger>
                  {side.kind === "unstaged" ? (
                    <SharedTooltipTrigger
                      label={gt`Discard unstaged changes`}
                      render={
                        <Button
                          variant="ghost-destructive"
                          size="icon-micro"
                          disabled={!canWrite || filePending || file.conflicted}
                          aria-label={gt`Discard unstaged changes in ${{ path: file.path }}`}
                          onClick={() => onAction("discard", [file.path])}
                        />
                      }
                    >
                      <RotateCcwIcon className="size-3" />
                    </SharedTooltipTrigger>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">
          {side.query.isPending
            ? gt`Loading changes...`
            : query || statusFilter !== "all"
              ? gt`No matching files`
              : side.kind === "staged"
                ? gt`No staged changes`
                : gt`No unstaged changes`}
        </p>
      )}
    </section>
  );
}

export function WorkingTreeReview({
  environmentId,
  cwd,
  visible,
  onOpenFile,
  onSelectScope,
  threadRef,
  projectId,
  composerDraftTarget,
  scope,
  ignoreWhitespace,
  layout,
  wordWrap,
  treeOpen,
  onCloseMobileTree,
  hideTestFiles,
  defaultCollapsed,
  collapseAllRequest,
  commitRequestVersion,
  mutationId,
}: {
  environmentId: EnvironmentId;
  visible: boolean;
  onOpenFile: (path: string) => void;
  onSelectScope?: (scope: "uncommitted" | "staged" | "unstaged" | "branch") => void;
  cwd: string;
  threadRef: ScopedThreadRef;
  projectId: ProjectId | null;
  composerDraftTarget: ScopedThreadRef | DraftId;
  scope: "uncommitted" | "staged" | "unstaged";
  ignoreWhitespace: boolean;
  layout: "stacked" | "split";
  wordWrap: boolean;
  treeOpen: boolean;
  onCloseMobileTree?: (() => void) | undefined;
  hideTestFiles: boolean;
  defaultCollapsed: boolean;
  collapseAllRequest?: { readonly version: number; readonly collapsed: boolean } | null;
  commitRequestVersion?: number;
  mutationId: string | null;
}) {
  const gt = useGT();
  const resolvedTheme = useRenderedAppearance();
  const themeName = useDiffThemeName(resolvedTheme);
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const viewedFiles = useViewedFiles((state) => state.files);
  const statusQuery = useEnvironmentQuery(
    visible
      ? vcsEnvironment.status({ environmentId, input: { cwd, omitWorkingTreeFiles: false } })
      : null,
  );
  const status = useRetainedScopedValue(
    JSON.stringify([environmentId, cwd]),
    statusQuery.data,
    !visible,
  );
  const revision = workingTreeStatusRevision(status);
  const staged = useWorkingTreeSource(
    environmentId,
    cwd,
    "staged",
    visible,
    ignoreWhitespace,
    revision,
    mutationId,
    resolvedTheme,
  );
  const unstaged = useWorkingTreeSource(
    environmentId,
    cwd,
    "unstaged",
    visible,
    ignoreWhitespace,
    revision,
    mutationId,
    resolvedTheme,
  );
  const sides =
    scope === "uncommitted" ? [staged, unstaged] : [scope === "staged" ? staged : unstaged];
  const stage = useAtomCommand(vcsEnvironment.stageChanges);
  const unstage = useAtomCommand(vcsEnvironment.unstageChanges);
  const discard = useAtomCommand(vcsEnvironment.discardChanges);
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });
  const getContents = useAtomCommand(reviewEnvironment.diffFileContents);

  // Per-path pending queue: rapid multi-file stage/unstage clicks execute serially without locking the entire UI.
  const [pendingPaths, setPendingPaths] = useState<ReadonlySet<string>>(new Set());
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [discardInput, setDiscardInput] = useState<GitDiscardChangesInput | null>(null);
  const [commitDialog, setCommitDialog] = useState<{
    readonly open: boolean;
    readonly action: "commit" | "commit_push" | "commit_push_pr";
  }>({ open: false, action: "commit" });
  const [handledCommitRequest, setHandledCommitRequest] = useState(commitRequestVersion ?? 0);
  if (commitRequestVersion && commitRequestVersion !== handledCommitRequest) {
    setHandledCommitRequest(commitRequestVersion);
    setCommitDialog({ open: true, action: "commit" });
  }
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<TreeStatusFilter>("all");
  const [activeFileKey, setActiveFileKey] = useState<string | null>(null);
  const [foldState, setFoldState] = useState<{
    readonly generation: number;
    readonly baseCollapsed: boolean | null;
    readonly overrides: Record<string, boolean>;
  }>({ generation: 0, baseCollapsed: null, overrides: {} });
  if (collapseAllRequest && collapseAllRequest.version !== foldState.generation) {
    setFoldState({
      generation: collapseAllRequest.version,
      baseCollapsed: collapseAllRequest.collapsed,
      overrides: {},
    });
  }
  const setFileFold = (key: string, collapsed: boolean) => {
    setFoldState((current) => ({
      ...current,
      overrides: { ...current.overrides, [key]: collapsed },
    }));
  };

  const reveal = useCodeViewFileReveal();
  const unstagedPaths = new Set(unstaged.source?.files?.map((file) => file.path));
  const partialPaths = new Set(
    (staged.source?.files ?? [])
      .filter((file) => unstagedPaths.has(file.path))
      .map((file) => file.path),
  );
  const refresh = useStableCallback(() => {
    staged.query.refresh();
    unstaged.query.refresh();
    statusQuery.refresh();
  });

  const enqueueMutation = useStableCallback(
    (
      action: "stage" | "unstage" | "discard",
      input:
        | GitDiscardChangesInput
        | { cwd: string; paths?: string[]; partial?: GitPartialChangeInput },
      trackedPaths: readonly string[],
    ) => {
      if (!canWrite) return;
      const keys = trackedPaths.length > 0 ? trackedPaths : ["*"];
      setPendingPaths((current) => {
        const next = new Set(current);
        for (const key of keys) next.add(key);
        return next;
      });
      const task = async () => {
        const target = { environmentId, input };
        const result =
          action === "stage"
            ? await stage(target)
            : action === "unstage"
              ? await unstage(target)
              : await discard({ environmentId, input: input as GitDiscardChangesInput });
        reportWorkingTreeMutationResult(result);
        await refreshStatus({ environmentId, input: { cwd, localOnly: true, omitResult: true } });
        refresh();
        setPendingPaths((current) => {
          const next = new Set(current);
          for (const key of keys) next.delete(key);
          return next;
        });
      };
      mutationQueueRef.current = mutationQueueRef.current.then(task, task);
    },
  );

  const act = (
    action: "stage" | "unstage" | "discard",
    side: Side,
    pathsOverride?: string[],
    partial?: GitPartialChangeInput,
  ) => {
    const paths = pathsOverride
      ? pathsOverride
      : (side.source?.files ?? []).filter((file) => !file.conflicted).map((file) => file.path);
    if (!paths.length) return;
    const expectedFiles = (side.source?.files ?? []).flatMap((file) =>
      paths.includes(file.path) && file.fingerprint
        ? [
            {
              path: file.path,
              previousPath: file.previousPath,
              sourceKind: side.kind,
              fingerprint: file.fingerprint,
              ignoreWhitespace,
            },
          ]
        : [],
    );
    const input = { cwd, ...(partial ? { partial } : { paths, expectedFiles }) };
    if (action === "discard") setDiscardInput({ ...input, scope: "unstaged" });
    else enqueueMutation(action, input, partial ? [partial.path] : (pathsOverride ?? ["*"]));
  };

  const effectiveDefaultCollapsed = foldState.baseCollapsed ?? defaultCollapsed;
  const effectiveSides =
    statusFilter === "staged"
      ? sides.filter((side) => side.kind === "staged")
      : statusFilter === "unstaged"
        ? sides.filter((side) => side.kind === "unstaged")
        : sides;
  const hasBothGroups =
    scope === "uncommitted" &&
    (staged.source?.files?.length ?? 0) > 0 &&
    (unstaged.source?.files?.length ?? 0) > 0;

  const entries = effectiveSides
    .flatMap((side) =>
      side.patches.renderableFiles.map((original) => {
        const fileDiff = { ...original, cacheKey: `local:${side.kind}:${original.cacheKey ?? ""}` };
        const path = resolveFileDiffPath(fileDiff);
        const stat = side.filesByPath.get(path);
        const state = side.patches.fileStates.get(path);
        const pending = fileDiff.cacheKey?.endsWith(":pending") === true;
        const key = JSON.stringify([environmentId, cwd, side.kind, path]);
        const userCollapsed = foldState.overrides[key] ?? effectiveDefaultCollapsed;
        return {
          side,
          fileDiff,
          filePath: path,
          fileKey: key,
          fileVersion: fnv1a32(`${fileDiff.cacheKey}:${stat?.fingerprint ?? ""}`),
          userCollapsed,
          collapsed: userCollapsed || pending,
          stat,
          pending,
          truncated: state?.truncated === true,
          error: state?.error === true,
        };
      }),
    )
    .filter((entry) => {
      if (hideTestFiles && isTestChangedFile(entry.filePath)) return false;
      if (filter && !entry.filePath.toLowerCase().includes(filter.toLowerCase())) return false;
      if (statusFilter === "untracked" && !entry.stat?.untracked) return false;
      if (
        statusFilter === "unviewed" &&
        entry.stat?.fingerprint &&
        viewedFiles[entry.fileKey] === entry.stat.fingerprint
      ) {
        return false;
      }
      return true;
    });

  const byMetadata = new Map<FileDiffMetadata, (typeof entries)[number]>(
    entries.map((entry) => [entry.fileDiff, entry]),
  );
  const byCachedPath = new Map(
    entries.map((entry) => [JSON.stringify([entry.fileDiff.cacheKey, entry.filePath]), entry]),
  );
  const entryFor = (file: FileDiffMetadata) =>
    byMetadata.get(file) ??
    byCachedPath.get(JSON.stringify([file.cacheKey, resolveFileDiffPath(file)]));

  const partialUnsupportedReason = (entry: (typeof entries)[number]): string | null => {
    if (entry.stat?.conflicted) return gt`Resolve merge conflicts before staging.`;
    if (entry.stat?.untracked) return gt`New files are staged as whole files.`;
    if (entry.fileDiff.type === "rename-pure" || entry.fileDiff.type === "rename-changed") {
      return gt`Renamed files are staged as whole files.`;
    }
    if (entry.truncated) return gt`Large diff preview; stage the whole file instead.`;
    if (entry.stat?.partialSupported === false) {
      return gt`Binary or mode-only files are staged as whole files.`;
    }
    return null;
  };

  const partialFor = (fileDiff: FileDiffMetadata, target: GitPartialChangeInput["target"]) => {
    const entry = entryFor(fileDiff);
    if (
      !entry ||
      entry.fileDiff.cacheKey !== fileDiff.cacheKey ||
      entry.pending ||
      entry.truncated ||
      entry.error ||
      !entry.stat?.fingerprint ||
      entry.stat.conflicted ||
      entry.stat.partialSupported === false ||
      entry.stat.untracked ||
      fileDiff.type === "rename-pure" ||
      fileDiff.type === "rename-changed"
    )
      return null;
    const fullStatus = status?.workingTree.files.find((file) => file.path === entry.filePath);
    if (fullStatus?.untracked || fullStatus?.conflicted) return null;
    return {
      path: entry.filePath,
      previousPath: entry.stat.previousPath,
      expectedFingerprint: entry.stat.fingerprint,
      ignoreWhitespace,
      target,
    };
  };

  const selectionActions = (file: FileDiffMetadata, range: SelectedLineRange) => {
    const entry = entryFor(file);
    const partial = partialFor(file, {
      kind: "lines",
      range: {
        start: range.start,
        end: range.end,
        side: range.side ?? "additions",
        ...(range.endSide ? { endSide: range.endSide } : {}),
      },
    });
    if (!entry || !partial || !canWrite || !selectionIncludesChange(file, range)) return [];
    return [
      {
        id: "git-selection",
        label: entry.side.kind === "staged" ? gt`Unstage lines` : gt`Stage lines`,
        run: () =>
          act(
            entry.side.kind === "staged" ? "unstage" : "stage",
            entry.side,
            [entry.filePath],
            partial,
          ),
      },
      ...(entry.side.kind === "unstaged"
        ? [
            {
              id: "git-discard-selection",
              label: gt`Discard lines`,
              destructive: true,
              run: () => act("discard", entry.side, [entry.filePath], partial),
            },
          ]
        : []),
    ];
  };

  const revealFile = (side: Side, path: string) => {
    const key = JSON.stringify([environmentId, cwd, side.kind, path]);
    onCloseMobileTree?.();
    setActiveFileKey(key);
    setFileFold(key, false);
    side.patches.requestFile(path);
    reveal.request(key);
  };

  const stagedCount = staged.source?.files?.length ?? 0;
  const unstagedCount = unstaged.source?.files?.length ?? 0;
  const totalCount = stagedCount + unstagedCount;
  const hasPrimaryRemote = status?.hasPrimaryRemote ?? false;
  const isDetachedHead = status?.refName === null;
  const anyMutationPending = pendingPaths.size > 0;
  const isFiltered = Boolean(filter) || statusFilter !== "all";

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-background">
      <div
        className={cn(
          "@container/diff-files flex min-h-0 min-w-0 flex-1 flex-col",
          treeOpen && onCloseMobileTree && "invisible absolute inset-0",
        )}
        onClickCapture={(event) => {
          const action = getDiffHeaderClickAction(event.nativeEvent);
          if (action?.type === "open") onOpenFile(action.filePath);
          else if (action?.type === "toggle") {
            const entry = entries.find((item) => item.fileKey === action.fileKey);
            if (entry) {
              setActiveFileKey(entry.fileKey);
              setFileFold(entry.fileKey, !entry.collapsed);
              if (entry.collapsed) entry.side.patches.requestFile(entry.filePath);
            }
          }
        }}
      >
        {sides.some((side) => side.query.error) ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <span className="min-w-0 truncate">
              {sides
                .map((side) => side.query.error)
                .filter(Boolean)
                .join(" ")}
            </span>
            <Button size="xs" variant="ghost" onClick={refresh}>
              {gt`Retry`}
            </Button>
          </div>
        ) : null}
        {entries.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            {sides.some((side) => side.query.isPending) ? (
              <p className="text-xs text-muted-foreground">{gt`Loading changes...`}</p>
            ) : isFiltered ? (
              <>
                <p className="text-xs text-muted-foreground">{gt`No matching files`}</p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setFilter("");
                    setStatusFilter("all");
                  }}
                >
                  {gt`Clear filter`}
                </Button>
              </>
            ) : scope === "unstaged" && stagedCount > 0 ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {gt`All changes are staged and ready to commit.`}
                </p>
                <div className="flex items-center gap-2">
                  {onSelectScope ? (
                    <Button size="xs" variant="outline" onClick={() => onSelectScope("staged")}>
                      {gt`View staged`}
                    </Button>
                  ) : null}
                  {canWrite ? (
                    <Button
                      size="xs"
                      onClick={() => setCommitDialog({ open: true, action: "commit" })}
                    >
                      {gt`Commit (${{ count: stagedCount }} staged)`}
                    </Button>
                  ) : null}
                </div>
              </>
            ) : scope === "staged" && unstagedCount > 0 ? (
              <>
                <p className="text-xs text-muted-foreground">{gt`No staged changes yet.`}</p>
                {onSelectScope ? (
                  <Button size="xs" variant="outline" onClick={() => onSelectScope("unstaged")}>
                    {gt`Review unstaged changes`}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">{gt`Working tree is clean.`}</p>
                {onSelectScope ? (
                  <Button size="xs" variant="outline" onClick={() => onSelectScope("branch")}>
                    <GitBranchIcon className="size-3.5" />
                    {gt`View branch changes`}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <AnnotatableCodeView
            codeViewKey={JSON.stringify([
              "scoped-local-v3",
              environmentId,
              cwd,
              scope,
              ignoreWhitespace,
            ])}
            environmentId={environmentId}
            projectId={projectId}
            composerDraftTarget={composerDraftTarget}
            viewerRef={reveal.attach}
            className="h-full min-h-0 flex-1 overflow-auto"
            unsafeCSSExtra="[data-additions-count], [data-deletions-count] { display: none; }"
            files={entries}
            pendingFiles={entries.filter((entry) => entry.pending).map((entry) => entry.fileDiff)}
            sectionId={`local:${scope}`}
            sectionTitle={gt`Uncommitted changes`}
            renderCodeViewFooter={() =>
              sides.map((side) =>
                side.patches.remainingFileCount > 0 ? (
                  <Button
                    key={side.kind}
                    variant="ghost"
                    size="sm"
                    onClick={() => side.patches.loadNextFiles()}
                  >
                    {gt`Load more changes`}
                  </Button>
                ) : null,
              )
            }
            renderHeaderFilenameSuffix={(file) => {
              const entry = entryFor(file);
              if (!entry) return null;
              const reason = partialUnsupportedReason(entry);
              return (
                <span className="inline-flex items-center gap-1.5">
                  <span data-diff-copy-path className="inline-flex">
                    <DiffFilePathCopyButton filePath={entry.filePath} workspaceRoot={cwd} />
                  </span>
                  {entry.error ? (
                    <Button
                      size="micro"
                      variant="ghost"
                      onClick={(event) => {
                        event.stopPropagation();
                        entry.side.patches.retry(entry.filePath);
                      }}
                    >
                      {gt`Retry`}
                    </Button>
                  ) : null}
                  {entry.stat?.conflicted ? (
                    <SharedTooltipTrigger
                      label={gt`Resolve merge conflicts before staging.`}
                      render={
                        <span className="inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-3xs font-medium text-destructive" />
                      }
                    >
                      <AlertTriangleIcon className="size-3" />
                      {gt`Conflict`}
                    </SharedTooltipTrigger>
                  ) : reason ? (
                    <SharedTooltipTrigger
                      label={reason}
                      render={
                        <span className="text-3xs text-muted-foreground/80 @max-[30rem]/diff-files:hidden" />
                      }
                    >
                      {entry.stat?.untracked
                        ? gt`New`
                        : entry.fileDiff.type === "rename-pure" ||
                            entry.fileDiff.type === "rename-changed"
                          ? gt`Renamed`
                          : entry.truncated
                            ? gt`Large diff`
                            : gt`Binary`}
                    </SharedTooltipTrigger>
                  ) : entry.stat?.changeType === "deleted" ? (
                    <span className="text-3xs font-medium text-diff-deletion-foreground @max-[30rem]/diff-files:hidden">
                      {gt`Deleted`}
                    </span>
                  ) : null}
                </span>
              );
            }}
            renderHeaderPrefix={(file, key, collapsed) => {
              const filePath = resolveFileDiffPath(file);
              const entry = entryFor(file);
              const shouldAutoLoad = entry?.pending === true && !entry.userCollapsed;
              return (
                <div className="flex items-center gap-1" data-diff-file-key={key}>
                  <SharedTooltipTrigger
                    label={collapsed ? gt`Expand diff` : gt`Collapse diff`}
                    render={
                      <Button
                        size="icon-micro"
                        variant="ghost"
                        className="-ms-0.5"
                        aria-label={
                          collapsed
                            ? gt`Expand ${{ path: filePath }}`
                            : gt`Collapse ${{ path: filePath }}`
                        }
                        aria-expanded={!collapsed}
                        ref={(node) => {
                          if (!node || !shouldAutoLoad || !entry) return;
                          return observeIntersection(
                            node,
                            (intersection) => {
                              if (intersection.isIntersecting) {
                                entry.side.patches.requestFile(filePath);
                              }
                            },
                            { rootMargin: "600px" },
                          );
                        }}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          setActiveFileKey(key);
                          setFileFold(key, !collapsed);
                          if (collapsed) entry?.side.patches.requestFile(filePath);
                        }}
                      />
                    }
                  >
                    {collapsed ? (
                      <ChevronRightIcon className="size-4 text-muted-foreground/80" />
                    ) : (
                      <ChevronDownIcon className="size-4 text-muted-foreground/80" />
                    )}
                  </SharedTooltipTrigger>
                </div>
              );
            }}
            renderHeaderMetadata={(file) => {
              const entry = entryFor(file);
              if (!entry) return null;
              const filePending = pendingPaths.has("*") || pendingPaths.has(entry.filePath);
              return (
                <div
                  className="flex items-center gap-1.5"
                  onClick={(event) => event.stopPropagation()}
                >
                  {hasBothGroups && entry.side.kind === "staged" ? (
                    <span className="rounded bg-diff-addition/12 px-1.5 py-0.5 text-3xs font-medium text-diff-addition-foreground @max-[30rem]/diff-files:hidden">
                      {gt`Staged`}
                    </span>
                  ) : null}
                  {partialPaths.has(entry.filePath) ? (
                    <SharedTooltipTrigger
                      label={gt`This file has both staged and unstaged changes.`}
                      render={
                        <span className="rounded bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground @max-[30rem]/diff-files:hidden" />
                      }
                    >
                      {gt`Partial`}
                    </SharedTooltipTrigger>
                  ) : null}
                  {entry.stat ? (
                    <DiffStatLabel
                      additions={entry.stat.additions}
                      deletions={entry.stat.deletions}
                      layout="inline"
                    />
                  ) : null}
                  {canWrite ? (
                    <div className="flex items-center gap-0.5">
                      <SharedTooltipTrigger
                        label={entry.side.kind === "staged" ? gt`Unstage file` : gt`Stage file`}
                        render={
                          <Button
                            size="icon-micro"
                            variant="ghost"
                            disabled={filePending || entry.stat?.conflicted}
                            aria-label={
                              entry.side.kind === "staged" ? gt`Unstage file` : gt`Stage file`
                            }
                            onClick={() =>
                              act(entry.side.kind === "staged" ? "unstage" : "stage", entry.side, [
                                entry.filePath,
                              ])
                            }
                          />
                        }
                      >
                        {entry.side.kind === "staged" ? (
                          <MinusIcon className="size-3" />
                        ) : (
                          <PlusIcon className="size-3" />
                        )}
                      </SharedTooltipTrigger>
                      {entry.side.kind === "unstaged" ? (
                        <SharedTooltipTrigger
                          label={gt`Discard unstaged changes`}
                          render={
                            <Button
                              size="icon-micro"
                              variant="ghost-destructive"
                              disabled={filePending || entry.stat?.conflicted}
                              aria-label={gt`Discard unstaged changes`}
                              onClick={() => act("discard", entry.side, [entry.filePath])}
                            />
                          }
                        >
                          <RotateCcwIcon className="size-3" />
                        </SharedTooltipTrigger>
                      ) : null}
                    </div>
                  ) : null}
                  <DiffViewedToggle
                    threadKey={scopedThreadKey(threadRef)}
                    identity={entry.fileKey}
                    fingerprint={entry.stat?.fingerprint}
                    onViewedChange={(viewed) => setFileFold(entry.fileKey, viewed)}
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button size="icon-micro" variant="ghost" aria-label={gt`File actions`} />
                      }
                    >
                      <MoreHorizontalIcon className="size-3.5" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => onOpenFile(entry.filePath)}>
                        {gt`Open file`}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          void writeTextToClipboard(entry.filePath);
                        }}
                      >
                        {gt`Copy path`}
                      </DropdownMenuItem>
                      {canWrite ? (
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={filePending || entry.stat?.conflicted}
                          onClick={() =>
                            setDiscardInput({
                              cwd,
                              scope: "all",
                              paths: [
                                entry.filePath,
                                ...(entry.stat?.previousPath ? [entry.stat.previousPath] : []),
                              ],
                              expectedFiles: [staged, unstaged].flatMap((side) =>
                                (side.source?.files ?? []).flatMap((item) =>
                                  item.path === entry.filePath && item.fingerprint
                                    ? [
                                        {
                                          path: item.path,
                                          previousPath: item.previousPath,
                                          sourceKind: side.kind,
                                          fingerprint: item.fingerprint,
                                          ignoreWhitespace,
                                        },
                                      ]
                                    : [],
                                ),
                              ),
                            })
                          }
                        >
                          {gt`Discard all uncommitted changes`}
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            }}
            renderHunkActions={(file, hunkIndex, selectionActive) => {
              const entry = entryFor(file);
              const partial = partialFor(file, { kind: "hunk", hunkIndex });
              if (!entry || !partial || !canWrite) return null;
              const filePending = pendingPaths.has("*") || pendingPaths.has(entry.filePath);
              return (
                <div
                  className={cn(
                    "flex h-6 items-center justify-end gap-1 px-2 transition-opacity",
                    selectionActive
                      ? "pointer-events-none opacity-0"
                      : "opacity-65 hover:opacity-100 focus-within:opacity-100",
                  )}
                >
                  <Button
                    size="micro"
                    variant="ghost"
                    disabled={filePending}
                    onClick={() =>
                      act(
                        entry.side.kind === "staged" ? "unstage" : "stage",
                        entry.side,
                        [entry.filePath],
                        partial,
                      )
                    }
                  >
                    {entry.side.kind === "staged" ? gt`Unstage hunk` : gt`Stage hunk`}
                  </Button>
                  {entry.side.kind === "unstaged" ? (
                    <Button
                      size="micro"
                      variant="ghost-destructive"
                      disabled={filePending}
                      onClick={() => act("discard", entry.side, [entry.filePath], partial)}
                    >
                      {gt`Discard hunk`}
                    </Button>
                  ) : null}
                </div>
              );
            }}
            selectionActions={selectionActions}
            onFileCollapsedChange={(key, collapsed) => setFileFold(key, collapsed)}
            options={{
              diffStyle: layout === "split" ? "split" : "unified",
              lineDiffType: "word-alt",
              overflow: wordWrap ? "wrap" : "scroll",
              theme: themeName,
              themeType: resolvedTheme,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              stickyHeaders: true,
              onPostRender: reveal.flush,
              loadDiffFiles: (file: FileDiffMetadata) => {
                const entry = entryFor(file);
                if (!entry?.side.source)
                  return Promise.reject(new Error("Diff contents are unavailable."));
                const source: ReviewDiffPreviewSource = entry.side.source;
                return createGitDiffFileContentsLoader(getContents, {
                  environmentId,
                  cwd,
                  sourceKind: source.kind,
                  baseRef: source.baseRef,
                  headRef: source.headRef,
                  cacheKey: source.diffHash,
                })(file);
              },
            }}
          />
        )}
      </div>
      {treeOpen ? (
        <FileExplorerPane
          resizable={!onCloseMobileTree}
          storageKey="t3code:diff-file-tree-width"
          defaultWidthFraction={0.35}
          contentMinWidth={360}
          resizeLabel={gt`Resize changed files`}
        >
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            <div className="flex shrink-0 items-center gap-1.5 px-2 py-2">
              <InputGroup className="min-w-0 flex-1">
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  aria-label={gt`Filter files`}
                  placeholder={gt`Search files`}
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
                {filter ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      size="icon-micro"
                      variant="ghost"
                      aria-label={gt`Clear search`}
                      onClick={() => setFilter("")}
                    >
                      <XIcon className="size-3" />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
              <DropdownMenu>
                <SharedTooltipTrigger
                  label={gt`Filter by status`}
                  render={
                    <DropdownMenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant={statusFilter === "all" ? "ghost" : "secondary"}
                          aria-label={gt`Filter by status`}
                        />
                      }
                    />
                  }
                >
                  <ListFilterIcon className="size-3.5" />
                </SharedTooltipTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup
                    value={statusFilter}
                    onValueChange={(value) => {
                      if (
                        value === "all" ||
                        value === "staged" ||
                        value === "unstaged" ||
                        value === "untracked" ||
                        value === "unviewed"
                      ) {
                        setStatusFilter(value);
                      }
                    }}
                  >
                    <DropdownMenuRadioItem value="all" closeOnClick>
                      {gt`All changes`}
                    </DropdownMenuRadioItem>
                    {scope === "uncommitted" ? (
                      <>
                        <DropdownMenuRadioItem value="staged" closeOnClick>
                          {gt`Staged only`}
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="unstaged" closeOnClick>
                          {gt`Unstaged only`}
                        </DropdownMenuRadioItem>
                      </>
                    ) : null}
                    <DropdownMenuRadioItem value="untracked" closeOnClick>
                      {gt`Untracked only`}
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="unviewed" closeOnClick>
                      {gt`Unviewed only`}
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <nav className="min-h-0 flex-1 overflow-auto" aria-label={gt`Changed files`}>
              {effectiveSides.map((side) => (
                <SourceControlFiles
                  key={side.kind}
                  environmentId={environmentId}
                  cwd={cwd}
                  side={side}
                  query={filter}
                  statusFilter={statusFilter}
                  hideTestFiles={hideTestFiles}
                  viewedFiles={viewedFiles}
                  partialPaths={partialPaths}
                  activeFileKey={activeFileKey}
                  pendingPaths={pendingPaths}
                  theme={resolvedTheme}
                  canWrite={canWrite}
                  onSelect={(path) => revealFile(side, path)}
                  onAction={(action, paths) => act(action, side, paths)}
                />
              ))}
            </nav>
            <div className="shrink-0 border-t border-border/60 p-2">
              <Group className="w-full">
                <Button
                  size="sm"
                  className="min-w-0 flex-1"
                  disabled={!canWrite || anyMutationPending || totalCount === 0}
                  onClick={() => setCommitDialog({ open: true, action: "commit" })}
                >
                  <span className="truncate">
                    {stagedCount ? gt`Commit (${{ count: stagedCount }} staged)` : gt`Commit...`}
                  </span>
                </Button>
                {hasPrimaryRemote ? (
                  <>
                    <GroupSeparator />
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            disabled={!canWrite || anyMutationPending || totalCount === 0}
                            aria-label={gt`More commit actions`}
                          />
                        }
                      >
                        <ChevronDownIcon className="size-3.5" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" side="top">
                        <DropdownMenuItem
                          onClick={() => setCommitDialog({ open: true, action: "commit" })}
                        >
                          <GitCommitIcon className="size-3.5 text-muted-foreground" />
                          {gt`Commit`}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={isDetachedHead}
                          onClick={() => setCommitDialog({ open: true, action: "commit_push" })}
                        >
                          <CloudUploadIcon className="size-3.5 text-muted-foreground" />
                          {gt`Commit & Push`}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={isDetachedHead}
                          onClick={() => setCommitDialog({ open: true, action: "commit_push_pr" })}
                        >
                          <GitBranchPlusIcon className="size-3.5 text-muted-foreground" />
                          {gt`Commit, Push & Create PR`}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ) : null}
              </Group>
            </div>
          </div>
        </FileExplorerPane>
      ) : null}
      {visible ? (
        <GitActionsControl
          target={{ key: cwd, cwd, name: cwd.split(/[\\/]/).at(-1) ?? cwd }}
          threadRef={threadRef}
          owner={{ threadId: threadRef.threadId, ...(projectId ? { projectId } : {}) }}
          showActions={false}
          showChanges={false}
          commitDialogOpen={commitDialog.open}
          commitDialogAction={commitDialog.action}
          onCommitDialogOpenChange={(open) => setCommitDialog((current) => ({ ...current, open }))}
        />
      ) : null}
      <Dialog
        open={discardInput !== null}
        onOpenChange={(open) => {
          if (!open) setDiscardInput(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {discardInput?.scope === "all"
                ? gt`Discard all uncommitted changes?`
                : gt`Discard unstaged changes?`}
            </DialogTitle>
            <DialogDescription>
              {discardInput?.scope === "all"
                ? gt`Both staged and unstaged changes in the selected files will be lost. Files will return to HEAD, and files absent from HEAD will be permanently deleted.`
                : gt`Tracked files will be restored to the staged version. Staged changes are kept. Selected untracked files will be permanently deleted.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscardInput(null)}>
              {gt`Cancel`}
            </Button>
            <Button
              variant="destructive"
              disabled={anyMutationPending}
              onClick={() => {
                const input = discardInput;
                setDiscardInput(null);
                if (input) {
                  enqueueMutation(
                    "discard",
                    input,
                    input.partial ? [input.partial.path] : (input.paths ?? ["*"]),
                  );
                }
              }}
            >
              {discardInput?.scope === "all"
                ? gt`Discard all uncommitted changes`
                : gt`Discard unstaged changes`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
