import { useLocalReviewFiles } from "./useLocalReviewFiles.ts";
import { useAtomValue } from "@effect/atom-react";
import { deriveThreadCheckpointSummaries } from "@t3tools/client-runtime/state/thread-checkpoints";
import { reviewTurnDiffText } from "@t3tools/client-runtime/state/thread-repositories";
import { buildCheckpointDiffTargets } from "@t3tools/client-runtime/state/threads";
import {
  branchChangesStatusRevision,
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { uncommittedReviewSource } from "@t3tools/client-runtime/state/review";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { GitPartialChangeInput, VcsStatusResult } from "@t3tools/contracts/git";
import {
  buildReviewCommentTarget,
  formatReviewSelectedRangeLabel,
  getSelectedReviewCommentLines,
} from "@t3tools/shared/reviewCommentFormat";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, plural, part } from "gt-i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import {
  SplitInspector,
  type SplitInspectorConfig,
  useCanUseSplitInspector,
  useOptionalSplitView,
} from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useFilesystemReadAccess } from "../../state/filesystem.ts";
import { formatQueryError } from "../../state/forge.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { reviewEnvironment } from "../../state/review.ts";
import {
  addReviewComment,
  pendingReviewCommentsAtom,
  relocateReviewComments,
} from "../../state/reviewComments.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption } from "../../ui/uikit.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { useThreadWorkspace } from "../files/threadWorkspace.ts";
import { ChangedFilesInspectorPane } from "./ChangedFilesInspectorPane.tsx";
import { getCachedNativeReviewDiffData } from "./nativeReviewDiffAdapter.ts";
import {
  EMPTY_REVIEW_COMMENT_SELECTION,
  inlineReviewComment,
  isSameReviewCommentSelectionScope,
  reviewCommentSelectionAtom,
} from "./reviewCommentSelection.ts";
import { type ReviewDiffHandle, ReviewDiffView } from "./ReviewDiffView.tsx";
import {
  applyReviewDiffMetadata,
  buildReviewSectionItems,
  getCachedReviewParsedDiff,
  getReadyReviewCheckpoints,
  getReviewSectionIdForCheckpoint,
  type ReviewGitSectionKind,
  resolveReviewSelectedSectionId,
  reviewDefaultSectionFor,
} from "./reviewModel.ts";
import { useFloatingBottom } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";

/**
 * A git preview of the thread's folder, or nothing while it cannot be read. It follows Git
 * status too: a checkout, pull or reset outside a turn moves no workspace mutation id.
 */
function useGitPreview(
  environmentId: EnvironmentId,
  cwd: string | null,
  sourceKind: ReviewGitSectionKind,
  status: VcsStatusResult | null,
) {
  const detail =
    sourceKind === "working-tree"
      ? workingTreeStatusRevision(status)
      : sourceKind === "branch-range"
        ? branchChangesStatusRevision(status)
        : workingTreeStatusRevision(status);
  const atom =
    cwd === null
      ? null
      : revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId,
            input: {
              cwd,
              sourceKind,
              includeFileFingerprints: true,
              metadataOnly: sourceKind === "staged" || sourceKind === "unstaged",
            },
          }),
          null,
          detail === undefined ? {} : { detail },
        );
  return { atom, result: useOptionalAtomValue(atom) };
}

export interface ThreadReviewInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onMaximize: () => void;
}

/**
 * apps/mobile's ReviewSheet for a thread: each turn's diff, its branch's changes and its
 * uncommitted files in the native diff. Tapping a line (or a long press, then the range's end)
 * comments on it; comments wait in the thread's next message.
 */
export function ThreadReviewScreen(props?: { readonly inspector?: ThreadReviewInspectorProps }) {
  const m = useMessages();
  const locale = useLocale();
  const theme = useTheme();
  const insets = useSafeArea("left", "right");
  const selectionBarBottom = useFloatingBottom(12);
  const quoteBarBottom = useFloatingBottom(16);
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const routeParams = useRoute().params as DetailRoutes["ThreadReview"];
  const inspector = props?.inspector;
  const environmentId = inspector?.environmentId ?? routeParams.environmentId;
  const threadId = inspector?.threadId ?? routeParams.threadId;
  const canUseInspector = useCanUseSplitInspector() && inspector === undefined;
  const split = useOptionalSplitView();
  const [threadRef] = useState<ScopedThreadRef>(() => ({
    environmentId,
    threadId,
  }));
  const { thread, cwd, projectName } = useThreadWorkspace(threadRef);
  const access = useFilesystemReadAccess(environmentId);
  const gitCwd = access.canReadFiles ? cwd : null;
  const statusResult = useOptionalAtomValue(
    gitCwd === null ? null : vcsEnvironment.status({ environmentId, input: { cwd: gitCwd } }),
  );
  const status = statusResult === null ? null : AsyncResult.getOrElse(statusResult, () => null);
  const staged = useGitPreview(environmentId, gitCwd, "staged", status);
  const unstaged = useGitPreview(environmentId, gitCwd, "unstaged", status);
  const combined = uncommittedReviewSource(
    [staged, unstaged].flatMap((query) =>
      query.result ? (AsyncResult.getOrElse(query.result, () => null)?.sources ?? []) : [],
    ),
  );
  const workingTree = {
    atom: null,
    result:
      combined && staged.result
        ? AsyncResult.map(staged.result, (data) => ({ ...data, sources: [combined] }))
        : unstaged.result,
  };
  const branch = useGitPreview(environmentId, gitCwd, "branch-range", status);
  const previewFor = (kind: ReviewGitSectionKind) =>
    kind === "staged"
      ? staged
      : kind === "unstaged"
        ? unstaged
        : kind === "working-tree"
          ? workingTree
          : branch;
  const gitSections = [workingTree, staged, unstaged, branch].flatMap(
    ({ result }) =>
      AsyncResult.getOrElse(result ?? AsyncResult.initial(), () => null)?.sources ?? [],
  );
  const gitState = (kind: ReviewGitSectionKind) => {
    if (access.isPending) return "loading" as const;
    const { result } = previewFor(kind);
    if (result === null) return null;
    if (result._tag === "Failure") return "failed" as const;
    return result._tag === "Initial" || result.waiting ? ("loading" as const) : null;
  };

  const checkpoints = useMemo(
    () =>
      getReadyReviewCheckpoints(
        thread === null ? [] : deriveThreadCheckpointSummaries(thread.projection),
      ),
    [thread],
  );
  // A file link's Open diff names a turn and a file in it; the selection starts on that turn.
  const target = inspector === undefined ? routeParams : null;
  const targetSectionId =
    target?.turnCount === undefined
      ? null
      : getReviewSectionIdForCheckpoint({ checkpointTurnCount: target.turnCount });
  const reviewKey = `${environmentId}:${threadId}`;
  const persistedSectionId = useAtomValue(
    preferencesAtom,
    (preferences) => preferences.reviewSelections?.[reviewKey] ?? null,
  );
  const [pickedSectionId, setPickedSectionId] = useState<string | null>(null);
  const storedSectionId = pickedSectionId ?? targetSectionId ?? persistedSectionId;
  const setStoredSectionId = (id: string) => {
    setPickedSectionId(id);
    const current = appAtomRegistry.get(preferencesAtom).reviewSelections ?? {};
    void savePreferences({
      reviewSelections: Object.fromEntries(
        [...Object.entries(current).filter(([key]) => key !== reviewKey), [reviewKey, id]].slice(
          -128,
        ),
      ),
    });
  };
  const baseSections = buildReviewSectionItems({
    checkpoints,
    gitSections,
    turnDiffById: {},
    gitSectionStates: {
      "working-tree": gitState("working-tree"),
      staged: gitState("staged"),
      unstaged: gitState("unstaged"),
      "branch-range": gitState("branch-range"),
    },
    rootName: projectName,
    resolve: m,
  });
  const defaultScope = useAtomValue(preferencesAtom, (p) => p.defaultDiffScope);
  const defaultSection = useAtomValue(preferencesAtom, (p) => p.reviewDefaultSection);
  const selectedId = resolveReviewSelectedSectionId(
    baseSections,
    storedSectionId,
    defaultScope ?? defaultSection,
  );
  const checkpoint =
    checkpoints.find((item) => getReviewSectionIdForCheckpoint(item) === selectedId) ?? null;

  const turnAtom = useMemo(() => {
    const targets = buildCheckpointDiffTargets({
      environmentId,
      threadId,
      fromTurnCount: checkpoint === null ? null : Math.max(0, checkpoint.checkpointTurnCount - 1),
      toTurnCount: checkpoint?.checkpointTurnCount ?? null,
      ignoreWhitespace: false,
    });
    return targets.fullThread !== null
      ? orchestrationEnvironment.fullThreadDiff(targets.fullThread)
      : targets.turn !== null
        ? orchestrationEnvironment.turnDiff(targets.turn)
        : null;
  }, [checkpoint, environmentId, threadId]);
  const turnResult = useOptionalAtomValue(turnAtom);
  const turnDiff = turnResult === null ? null : AsyncResult.getOrElse(turnResult, () => null);
  const turnText = useMemo(
    () => (turnDiff === null ? null : reviewTurnDiffText(turnDiff)),
    [turnDiff],
  );

  const baseSection = baseSections.find((item) => item.id === selectedId) ?? null;
  const section =
    baseSection?.kind === "turn" && turnText !== null
      ? { ...baseSection, diff: turnText }
      : baseSection;
  const sectionKey = `${cwd ?? ""}:${section?.id ?? "none"}`;
  const diffText = section?.diff;
  const files = section?.files;
  const truncated = section?.truncated;
  const source = section?.source;
  const parsedPreview = useMemo(
    () =>
      applyReviewDiffMetadata(
        getCachedReviewParsedDiff(diffText, sectionKey, m, locale),
        {
          ...(files === undefined ? {} : { files }),
          ...(truncated === undefined ? {} : { truncated }),
          ...(source === undefined ? {} : { source }),
        },
        m,
      ),
    [diffText, files, truncated, source, sectionKey, m, locale],
  );
  const { parsed, loadFile } = useLocalReviewFiles({
    environmentId,
    cwd,
    source,
    fallback: parsedPreview,
  });
  const pending = useAtomValue(pendingReviewCommentsAtom(threadRef));
  const sectionId = section?.id;
  // Pending comments live in an app atom; a refreshed diff moves the lines they quote.
  useEffect(() => {
    if (sectionId === undefined || parsed.kind !== "files") return;
    relocateReviewComments(threadRef, sectionId, parsed.files);
  }, [parsed, sectionId, threadRef]);
  const comments = useMemo(
    () =>
      pending
        .filter(
          (comment) =>
            comment.record.sectionId === section?.id && comment.record.text.trim().length > 0,
        )
        .map(inlineReviewComment),
    [pending, section?.id],
  );
  const data = useMemo(
    () => getCachedNativeReviewDiffData({ parsedDiff: parsed, comments, locale, resolve: m }),
    [parsed, comments, locale, m],
  );

  const defaultWordWrap = useAtomValue(preferencesAtom, (p) => p.codeWordBreak);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;
  const setWordWrap = (update: (current: boolean) => boolean) =>
    setWordWrapOverride((current) => update(current ?? defaultWordWrap));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [collapsedComments, setCollapsedComments] = useState<ReadonlySet<string>>(new Set());
  // Like apps/mobile's review sheet, viewed marks are the reader's own and last for the screen.
  const progressKey = `${environmentId}:${threadId}:${section?.id}`;
  const viewedVersions = useAtomValue(
    preferencesAtom,
    (preferences) => new Set(preferences.reviewViewed?.[progressKey] ?? []),
  );
  const setViewedVersions = (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => {
    const progress = appAtomRegistry.get(preferencesAtom).reviewViewed ?? {};
    void savePreferences({
      reviewViewed: Object.fromEntries(
        [
          ...Object.entries(progress).filter(([key]) => key !== progressKey),
          [progressKey, [...update(new Set(progress[progressKey] ?? []))]],
        ].slice(-128),
      ),
    });
  };
  const fileVersion = (id: string) => {
    const file = parsed.kind === "files" ? parsed.files.find((file) => file.id === id) : undefined;
    return `${file?.gitSourceKind ?? "review"}:${file?.path ?? id}\0${file?.fingerprint ?? file?.cacheKey ?? ""}`;
  };
  const viewed = new Set(
    data.files.filter((file) => viewedVersions.has(fileVersion(file.id))).map((file) => file.id),
  );
  const handle = useRef<ReviewDiffHandle | null>(null);

  const scope =
    section === null
      ? null
      : {
          key: JSON.stringify([environmentId, threadId, section.id]),
          content: section.source?.diffHash ?? section.diff,
        };
  const storedSelection = useAtomValue(reviewCommentSelectionAtom);
  const selection = isSameReviewCommentSelectionScope(storedSelection.scope, scope)
    ? storedSelection
    : EMPTY_REVIEW_COMMENT_SELECTION;
  const rangeTarget =
    selection.target !== null && selection.target.startIndex !== selection.target.endIndex
      ? selection.target
      : null;
  const selectedRowIds = rangeTarget
    ? getSelectedReviewCommentLines(rangeTarget).flatMap((line) => {
        const rowId = data.rowIdByCommentLineId.get(line.id);
        return rowId === undefined ? [] : [rowId];
      })
    : selection.pending
      ? [selection.pending.rowId]
      : [];
  const openComment = () => navigation.push("ThreadReviewComment", { ...threadRef });
  const clearSelection = () =>
    appAtomRegistry.set(reviewCommentSelectionAtom, EMPTY_REVIEW_COMMENT_SELECTION);
  const [quotedCount, setQuotedCount] = useState(0);
  useEffect(() => {
    if (quotedCount === 0) return;
    const timer = setTimeout(() => setQuotedCount(0), 2200);
    return () => clearTimeout(timer);
  }, [quotedCount]);
  const quoteRange = () => {
    if (rangeTarget === null) return;
    if (!addReviewComment(threadRef, rangeTarget, "")) {
      alert(
        m(msg("Too many context items")),
        m(msg("Remove some context from the draft and try again.")),
      );
      return;
    }
    clearSelection();
    setQuotedCount((count) => count + 1);
  };
  const quoteIcon = Platform.OS === "ios" ? "quote.bubble" : "text.bubble";

  const onPressLine = (rowId: string, gesture: "tap" | "longPress") => {
    if (section === null || scope === null) return;
    const target = data.commentTargetsByRowId.get(rowId);
    if (target === undefined) return;
    const base = {
      sectionId: section.id,
      sectionTitle: section.title,
      filePath: target.filePath,
      lines: target.lines,
    };
    if (gesture === "longPress") {
      appAtomRegistry.set(reviewCommentSelectionAtom, {
        scope,
        target: null,
        pending: { ...base, lineIndex: target.lineIndex, rowId },
      });
      return;
    }
    const pendingRange = selection.pending;
    if (pendingRange !== null && pendingRange.filePath === target.filePath) {
      appAtomRegistry.set(reviewCommentSelectionAtom, {
        scope,
        target: buildReviewCommentTarget(pendingRange, pendingRange.lineIndex, target.lineIndex),
        pending: pendingRange,
      });
      return;
    }
    appAtomRegistry.set(reviewCommentSelectionAtom, {
      scope,
      target: { ...base, startIndex: target.lineIndex, endIndex: target.lineIndex },
      pending: null,
    });
    openComment();
  };

  const loading =
    section?.kind === "turn"
      ? turnResult === null || turnResult._tag === "Initial" || turnResult.waiting
      : section !== null && (section.isLoading || access.isPending);
  const error =
    section?.kind === "turn"
      ? turnResult?._tag === "Failure"
        ? formatQueryError(turnResult.cause)
        : null
      : section !== null
        ? (() => {
            const { result } = previewFor(section.kind);
            return result?._tag === "Failure" ? formatQueryError(result.cause) : null;
          })()
        : !access.canReadFiles && !access.isPending
          ? (access.error ?? m(msg("This connection cannot read local diffs.")))
          : null;
  const empty =
    data.rows.length === 0
      ? error
        ? {
            icon: "exclamationmark.triangle",
            title: m(msg("Couldn't load changes")),
            detail: error,
          }
        : section === null && cwd === null
          ? { icon: "ellipsis", title: m(msg("Loading the thread's folder")), detail: "" }
          : loading || (section === null && access.isPending)
            ? { icon: "ellipsis", title: m(msg("Loading changes")), detail: "" }
            : section === null
              ? { icon: "checkmark.circle", title: m(msg("No changes")), detail: "" }
              : {
                  icon: "checkmark.circle",
                  title:
                    section.kind === "working-tree"
                      ? m(msg("No uncommitted changes"))
                      : m(msg("No changes")),
                  detail: section.subtitle ?? "",
                }
      : null;

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const scrollToChangedFile = (fileId: string) => {
    loadFile(fileId);
    setSelectedFileId(fileId);
    setCollapsed((current) => {
      const next = new Set(current);
      next.delete(fileId);
      return next;
    });
    handle.current?.scrollToFile(fileId);
  };
  const jumpToFile = () => {
    if (canUseInspector && split !== null && data.files.length > 0) {
      if (split.isInspectorVisible) split.hideInspector();
      else split.showInspector();
      return;
    }
    void chooseOption(
      m(msg("Jump to file")),
      data.files.map((file) => ({
        title: `${file.path}  +${file.additions} −${file.deletions}`,
        selected: viewed.has(file.id),
      })),
    ).then((index) => {
      const file = data.files[index];
      if (file === undefined) return;
      scrollToChangedFile(file.id);
    });
  };
  const filesRevision = `${sectionKey}:${data.files.length}:${viewed.size}:${selectedFileId ?? ""}`;
  const inspectorConfig: SplitInspectorConfig | null =
    !canUseInspector || data.files.length === 0
      ? null
      : {
          active: "changes",
          revealKey: `${environmentId}:${threadId}`,
          revision: filesRevision,
          panes: [
            {
              key: "changes",
              title: m(msg("Changed files")),
              render: () => (
                <ChangedFilesInspectorPane
                  files={data.files}
                  viewedIds={viewed}
                  selectedFileId={selectedFileId}
                  onSelectFile={scrollToChangedFile}
                />
              ),
            },
          ],
        };

  const refresh = () => {
    if (section?.kind === "turn") {
      if (turnAtom !== null) appAtomRegistry.refresh(turnAtom);
      return;
    }
    if (section?.kind === "working-tree") {
      if (staged.atom) appAtomRegistry.refresh(staged.atom);
      if (unstaged.atom) appAtomRegistry.refresh(unstaged.atom);
      return;
    }
    const { atom } = section === null ? branch : previewFor(section.kind);
    if (atom !== null) appAtomRegistry.refresh(atom);
  };

  const canWriteGit = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const [gitBusy, setGitBusy] = useState(false);
  const localReview =
    section?.kind === "working-tree" || section?.kind === "staged" || section?.kind === "unstaged";
  const gitStatus = status;
  const stagedCount = gitStatus?.workingTree.stagedFileCount ?? 0;

  const mutateGit = async (
    action: "stage" | "unstage" | "discard",
    paths: string[],
    partial?: GitPartialChangeInput,
    scope: "unstaged" | "all" = "unstaged",
  ) => {
    if (!canWriteGit || gitBusy || !cwd || paths.length === 0) return;
    if (
      action === "discard" &&
      !(await confirmAlert({
        title:
          scope === "all"
            ? m(msg("Discard all uncommitted changes?"))
            : m(msg("Discard unstaged changes?")),
        message:
          scope === "all"
            ? m(
                msg(
                  "Both staged and unstaged changes will be lost. Files absent from HEAD will be permanently deleted.",
                ),
              )
            : m(
                msg(
                  "Staged changes are kept. Unstaged edits will be lost, and selected untracked files will be permanently deleted.",
                ),
              ),
        confirmTitle: m(msg("Discard")),
        destructive: true,
      }))
    )
      return;
    setGitBusy(true);
    const expectedFiles = (section?.files ?? []).flatMap((file) =>
      paths.includes(file.path) && file.sourceKind && file.fingerprint
        ? [
            {
              path: file.path,
              previousPath: file.previousPath,
              sourceKind: file.sourceKind,
              fingerprint: file.fingerprint,
            },
          ]
        : [],
    );
    const input = { cwd, ...(partial ? { partial } : { paths, expectedFiles }) };
    const target = { environmentId, input };
    const result =
      action === "stage"
        ? await runAtomCommand(appAtomRegistry, vcsEnvironment.stageChanges, target)
        : action === "unstage"
          ? await runAtomCommand(appAtomRegistry, vcsEnvironment.unstageChanges, target)
          : await runAtomCommand(appAtomRegistry, vcsEnvironment.discardChanges, {
              environmentId,
              input: { ...input, scope },
            });
    if (result._tag === "Success" && result.value.status !== "applied")
      await showAlert(
        m(msg("Changes could not be applied")),
        result.value.status === "stale"
          ? m(msg("The file changed. Review the latest diff and try again."))
          : m(msg("Git is busy, or some changes could not be applied. Refresh and try again.")),
      );
    await runAtomCommand(appAtomRegistry, vcsEnvironment.refreshStatus, {
      environmentId,
      input: { cwd, localOnly: true, omitResult: true },
    });
    if (staged.atom) appAtomRegistry.refresh(staged.atom);
    if (unstaged.atom) appAtomRegistry.refresh(unstaged.atom);
    setGitBusy(false);
  };
  const openGitActions = async () => {
    if (parsed.kind !== "files" || !canWriteGit || gitBusy) return;
    const files = parsed.files.filter((file) => file.gitSourceKind && !file.conflicted);
    const selected = await chooseOption(m(msg("Stage and discard")), [
      { title: m(msg("Stage all")), selected: false },
      { title: m(msg("Unstage all")), selected: false },
      ...files.map((file) => ({
        title: `${file.gitSourceKind === "staged" ? m(msg("Staged")) : m(msg("Unstaged"))}: ${file.path}`,
        selected: false,
      })),
    ]);
    if (selected === 0 || selected === 1) {
      await mutateGit(
        selected === 0 ? "stage" : "unstage",
        files
          .filter((file) => file.gitSourceKind === (selected === 0 ? "unstaged" : "staged"))
          .map((file) => file.path),
      );
      return;
    }
    const file = files[selected - 2];
    if (!file) return;
    const action = file.gitSourceKind === "staged" ? ("unstage" as const) : ("stage" as const);
    const options = [
      {
        title: action === "unstage" ? m(msg("Unstage file")) : m(msg("Stage file")),
        run: () => mutateGit(action, [file.path]),
      },
      ...(file.gitSourceKind === "unstaged"
        ? [
            {
              title: m(msg("Discard unstaged changes")),
              run: () => mutateGit("discard", [file.path]),
            },
          ]
        : []),
      {
        title: m(msg("Discard all uncommitted changes")),
        run: () =>
          mutateGit(
            "discard",
            [file.path, ...(file.previousPath ? [file.previousPath] : [])],
            undefined,
            "all",
          ),
      },
      ...(!file.fingerprint || file.untracked || file.notice || file.partialSupported === false
        ? []
        : file.rows
            .filter((row) => row.kind === "hunk")
            .flatMap((hunk, hunkIndex) => [
              {
                title: `${action === "unstage" ? m(msg("Unstage hunk")) : m(msg("Stage hunk"))} ${hunkIndex + 1} · ${hunk.header}`,
                run: () =>
                  mutateGit(action, [file.path], {
                    path: file.path,
                    previousPath: file.previousPath,
                    expectedFingerprint: file.fingerprint!,
                    target: { kind: "hunk", hunkIndex },
                  }),
              },
              ...(file.gitSourceKind === "unstaged"
                ? [
                    {
                      title: `${m(msg("Discard hunk"))} ${hunkIndex + 1} · ${hunk.header}`,
                      run: () =>
                        mutateGit("discard", [file.path], {
                          path: file.path,
                          previousPath: file.previousPath,
                          expectedFingerprint: file.fingerprint!,
                          target: { kind: "hunk" as const, hunkIndex },
                        }),
                    },
                  ]
                : []),
            ])),
    ];
    const option = await chooseOption(
      file.path,
      options.map((option) => ({ title: option.title, selected: false })),
    );
    await options[option]?.run();
  };

  const commentCount = pending.length;
  const subtitle = [
    section?.subtitle,
    commentCount > 0
      ? m(
          msg`${plural({ count: commentCount }, { one: part`${{ count: commentCount }} comment`, other: part`${{ count: commentCount }} comments` })}`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const selectionTitle = rangeTarget
    ? m(msg`Comment on ${{ range: formatReviewSelectedRangeLabel(rangeTarget) }}`)
    : selection.pending
      ? m(msg("Select range end"))
      : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.codeBackground }}>
      {canUseInspector ? <SplitInspector config={inspectorConfig} /> : null}
      <NavigationBar
        title={{
          text: section?.title ?? m(msg("Review changes")),
          ...(subtitle ? { subtitle } : {}),
        }}
        actions={{
          items:
            inspector === undefined
              ? [
                  { id: "files", title: m(msg("Jump to file")), systemImage: "list.bullet" },
                  ...(canWriteGit && localReview
                    ? [
                        {
                          id: "git-changes",
                          title: m(msg("Stage and discard")),
                          systemImage: "plus.forwardslash.minus",
                        },
                      ]
                    : []),
                ]
              : [
                  {
                    id: "maximize",
                    title: m(msg("Expand")),
                    systemImage: "arrow.up.left.and.arrow.down.right",
                  },
                ],
          onSelect: (id) => {
            if (id === "git-changes") {
              void openGitActions();
              return;
            }
            if (id === "maximize") inspector?.onMaximize();
            else jumpToFile();
          },
        }}
        filters={{
          items: [
            ...baseSections.map((option) => ({
              id: option.id,
              title: option.title,
              ...(option.subtitle ? { subtitle: option.subtitle } : {}),
              group: m(msg({ context: "menu section, diff selection" })`Diff`),
              on: option.id === selectedId,
            })),
            {
              id: "default-uncommitted",
              title: m(msg("Default to Uncommitted")),
              group: m(msg("Default diff view")),
              on:
                defaultScope === "uncommitted" ||
                (!defaultScope && defaultSection === "working-tree"),
            },
            {
              id: "default-unstaged",
              title: m(msg("Default to Unstaged")),
              group: m(msg("Default diff view")),
              on: defaultScope === "unstaged",
            },
            {
              id: "default-branch",
              title: m(msg("Default to Branch changes")),
              group: m(msg("Default diff view")),
              on: defaultScope === "branch" || (!defaultScope && defaultSection === "branch-range"),
            },
            {
              id: "default-latest",
              title: m(msg("Default to Latest turn")),
              group: m(msg("Default diff view")),
              on: defaultScope === "latest" || (!defaultScope && defaultSection === "latest-turn"),
            },
            {
              id: "word-wrap",
              title: m(msg("Word wrap")),
              group: m(msg({ context: "menu section, display options" })`View`),
              on: wordWrap,
            },
          ],
          onSelect: (id) => {
            if (
              id === "default-uncommitted" ||
              id === "default-unstaged" ||
              id === "default-branch" ||
              id === "default-latest"
            ) {
              void savePreferences({
                defaultDiffScope:
                  id === "default-branch"
                    ? "branch"
                    : id === "default-unstaged"
                      ? "unstaged"
                      : id === "default-latest"
                        ? "latest"
                        : "uncommitted",
              });
              return;
            }
            if (id === "word-wrap") return setWordWrap((wrap) => !wrap);
            if (baseSections.some((option) => option.id === id)) {
              clearSelection();
              setStoredSectionId(id);
              const reviewDefaultSection = reviewDefaultSectionFor(baseSections, id);
              if (
                reviewDefaultSection !== null &&
                readPreferences().reviewDefaultSection !== reviewDefaultSection
              ) {
                void savePreferences({ reviewDefaultSection });
              }
            }
          },
        }}
      />
      {empty ? (
        <ListMessage {...empty} />
      ) : (
        <ReviewDiffView
          data={data}
          contentResetKey={sectionKey}
          initialFileId={
            target?.path !== undefined &&
            target.turnCount !== undefined &&
            section?.id ===
              getReviewSectionIdForCheckpoint({ checkpointTurnCount: target.turnCount })
              ? data.files.find((file) => file.path === target.path)?.id
              : undefined
          }
          collapsedFileIds={[...collapsed]}
          viewedFileIds={[...viewed]}
          selectedRowIds={selectedRowIds}
          collapsedCommentIds={[...collapsedComments]}
          wordWrap={wordWrap}
          extraBottomInset={selectionTitle !== null ? 80 : 0}
          handle={handle}
          refreshing={loading}
          bottomAccessoryInset={localReview ? 64 : 0}
          onPressLine={onPressLine}
          onVisibleFileChange={(fileId) => loadFile(fileId)}
          onPressNotice={(fileId) => loadFile(fileId, true)}
          onToggleComment={(commentId) =>
            setCollapsedComments((current) => toggled(current, commentId))
          }
          onToggleFile={(fileId) => setCollapsed((current) => toggled(current, fileId))}
          onToggleViewedFile={(fileId) => {
            const marking = !viewed.has(fileId);
            setViewedVersions((current) => toggled(current, fileVersion(fileId)));
            // Marking a file viewed closes it; unmarking opens it again.
            setCollapsed((current) =>
              marking === current.has(fileId) ? current : toggled(current, fileId),
            );
          }}
          onPullToRefresh={refresh}
        />
      )}
      {selectionTitle === null &&
      canWriteGit &&
      localReview &&
      (gitStatus?.workingTree.fileCount ?? gitStatus?.workingTree.files.length ?? 0) > 0 ? (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 16,
            right: insets.right + 16,
            bottom: insets.bottom + 12,
          }}
        >
          <Button
            label={
              stagedCount ? m(msg`Commit (${{ count: stagedCount }} staged)`) : m(msg("Commit..."))
            }
            disabled={gitBusy}
            tone="primary"
            fullWidth
            onPress={() => navigation.push("GitCommit", { ...threadRef })}
          />
        </View>
      ) : null}
      {selectionTitle === null ? null : (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 16,
            right: insets.right + 16,
            bottom: selectionBarBottom,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 8,
            paddingTop: 8,
            paddingBottom: 8,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 28 }}
        >
          <Text
            fontSize={15}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {selectionTitle}
          </Text>
          {rangeTarget ? (
            <>
              <Button
                label={m(msg({ context: "verb, quotes selected code into the prompt" })`Quote`)}
                icon={quoteIcon}
                tone="primary"
                compact
                onPress={quoteRange}
              />
              <Button
                label={m(msg({ context: "verb, submit button" })`Comment`)}
                icon="text.bubble"
                tone="secondary"
                compact
                onPress={openComment}
              />
            </>
          ) : null}
          <Pressable
            onPress={clearSelection}
            accessibilityTitle={m(msg("Clear line selection"))}
            layout={{ width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="xmark" size={15} color={theme.secondary} />
          </Pressable>
        </View>
      )}
      {selectionTitle === null && quotedCount > 0 ? (
        <View
          layout={{
            position: "absolute",
            left: insets.left + 24,
            right: insets.right + 24,
            bottom: quoteBarBottom,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.groupedCard, cornerRadius: 22 }}
        >
          <Icon name="checkmark.circle" size={16} color={theme.foreground} />
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} iosRenderer="label">
            {m(msg("Quoted in draft"))}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}
