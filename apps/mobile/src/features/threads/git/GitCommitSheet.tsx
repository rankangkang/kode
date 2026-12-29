import {
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { reviewEnvironment } from "../../../state/review";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { FitSheet } from "../../../components/ui/FitSheet";
import { SheetHeader } from "../../../components/ui/SheetHeader";
import { Button } from "../../../components/ui/Button";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { formatDiffCount } from "@t3tools/client-runtime/diff-count";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { useEnvironmentQuery } from "../../../state/query";
import {
  gitRepositoryTargetFromRoute,
  type GitRepositoryRouteParams,
} from "../../../state/thread-git-target";
import { useThreadSelection } from "../../../state/use-thread-selection";
import { useSelectedThreadGitActions } from "../../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../../state/use-selected-thread-worktree";
import { vcsEnvironment } from "../../../state/vcs";

type GitCommitSheetProps = StaticScreenProps<
  {
    readonly environmentId: string;
    readonly threadId: string;
  } & GitRepositoryRouteParams
>;

// The sheet unmounts on submit, but a reopened sheet needs to observe the action settling.
const retainedCommitDraftAtom = Atom.make<
  ReadonlyMap<
    string,
    {
      readonly refName: string | null;
      readonly excluded: ReadonlySet<string>;
      readonly commitMessage: string;
      readonly createdBranch: string | null | undefined;
    }
  >
>(new Map()).pipe(Atom.keepAlive);

export function GitCommitSheet(props: GitCommitSheetProps) {
  const repository = gitRepositoryTargetFromRoute(props.route.params);
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedThread } = useThreadSelection();
  const threadWorktree = useSelectedThreadWorktree();
  const selectedThreadCwd = repository?.cwd ?? threadWorktree.selectedThreadCwd;
  const gitState = useSelectedThreadGitState(repository);
  const gitActions = useSelectedThreadGitActions(repository);
  const { canWriteSourceControl, canCreateFeatureBranch } = gitActions;

  const slimGitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );
  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd, omitWorkingTreeFiles: false },
        })
      : null,
  );

  // Retained full-file status can lag behind slim status across the idle TTL after a branch change.
  const hasStaleBranchFullStatus =
    gitStatus.data !== null &&
    slimGitStatus.data !== null &&
    gitStatus.data.refName !== slimGitStatus.data.refName;
  const commitStatus = hasStaleBranchFullStatus
    ? slimGitStatus.data
    : (gitStatus.data ?? slimGitStatus.data);
  const hasFullFiles = commitStatus !== null && commitStatus.workingTree.filesOmitted !== true;
  const isAwaitingBranchFiles = hasStaleBranchFullStatus && !hasFullFiles;
  const rawFilesError = gitStatus.error ?? (!hasFullFiles ? slimGitStatus.error : null) ?? null;
  const isFilesLoading =
    (Boolean(gitStatus.isPending) && (!hasFullFiles || rawFilesError !== null)) ||
    (commitStatus !== null && !hasFullFiles && rawFilesError === null);
  const filesError = isFilesLoading ? null : rawFilesError;
  const hasCurrentFiles = hasFullFiles && rawFilesError === null;
  const isDefaultRef = commitStatus?.isDefaultRef ?? false;
  const [includeUnstaged, setIncludeUnstaged] = useState(false);
  const stage = useAtomCommand(vcsEnvironment.stageChanges);
  const unstage = useAtomCommand(vcsEnvironment.unstageChanges);
  const generateMessage = useAtomCommand(vcsEnvironment.generateCommitMessage);
  const generationRequest = useRef<object | null>(null);
  const [isGeneratingMessage, setIsGeneratingMessage] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus);
  const changedFiles = hasCurrentFiles ? commitStatus.workingTree.files : [];
  const stagedFiles = changedFiles.filter((file) => file.staged);
  const commitAll = includeUnstaged || stagedFiles.length === 0;
  const untrackedPreview = useEnvironmentQuery(
    selectedThread && selectedThreadCwd && changedFiles.some((file) => file.untracked)
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: selectedThread.environmentId,
            input: { cwd: selectedThreadCwd, sourceKind: "unstaged", metadataOnly: true },
          }),
          null,
          { detail: workingTreeStatusRevision(commitStatus) ?? "" },
        )
      : null,
  );
  const untrackedStats = new Map(
    untrackedPreview.data?.sources
      ?.find((source) => source.kind === "unstaged")
      ?.files?.map((file) => [file.path, file]),
  );
  const allFiles = (commitAll ? changedFiles : stagedFiles).map((file) => ({
    ...file,
    insertions: commitAll
      ? file.untracked
        ? (untrackedStats.get(file.path)?.additions ?? file.insertions)
        : file.insertions
      : (file.stagedInsertions ?? file.insertions),
    deletions: commitAll ? file.deletions : (file.stagedDeletions ?? file.deletions),
  }));

  const selectionKey =
    selectedThread !== null && selectedThreadCwd !== null
      ? `${selectedThread.environmentId}\u0000${selectedThreadCwd}`
      : null;
  const retained = useAtomValue(retainedCommitDraftAtom, (entries) =>
    selectionKey === null ? undefined : entries.get(selectionKey),
  );
  const setRetainedCommitDraft = useAtomSet(retainedCommitDraftAtom);
  const [dialogCommitMessage, setDialogCommitMessage] = useState(retained?.commitMessage ?? "");
  const [excludedFiles, setExcludedFiles] = useState<ReadonlySet<string>>(
    retained?.excluded ?? new Set(),
  );
  const [previousRetained, setPreviousRetained] = useState(retained);
  if (previousRetained !== retained) {
    setPreviousRetained(retained);
    if (retained === undefined) {
      if (previousRetained?.excluded === excludedFiles) {
        setExcludedFiles(new Set());
      }
      if (previousRetained?.commitMessage === dialogCommitMessage) {
        setDialogCommitMessage("");
      }
    }
  }
  const [selectionBranch, setSelectionBranch] = useState(
    retained !== undefined ? retained.refName : (commitStatus?.refName ?? null),
  );
  const [consumedTransfer, setConsumedTransfer] = useState<typeof retained>();
  const createdBranch =
    retained !== consumedTransfer && retained?.refName === selectionBranch
      ? retained.createdBranch
      : undefined;
  const busy = gitState.gitOperationLabel !== null || createdBranch === null || isGeneratingMessage;
  if (
    !isAwaitingBranchFiles &&
    commitStatus &&
    selectionBranch !== commitStatus.refName &&
    createdBranch !== null
  ) {
    setSelectionBranch(commitStatus.refName);
    setConsumedTransfer(retained);
    if (createdBranch !== commitStatus.refName) {
      setExcludedFiles(new Set());
    }
  }

  const selectedFiles = allFiles.filter((file) => !commitAll || !excludedFiles.has(file.path));
  const allSelected = selectedFiles.length === allFiles.length;
  const noneSelected = selectedFiles.length === 0;
  const selectedInsertions = selectedFiles.reduce((sum, file) => sum + file.insertions, 0);
  const selectedDeletions = selectedFiles.reduce((sum, file) => sum + file.deletions, 0);

  const generateDialogMessage = async () => {
    if (!canWriteSourceControl || !selectedThread || !selectedThreadCwd || noneSelected || busy)
      return;
    const request = {};
    generationRequest.current = request;
    setIsGeneratingMessage(true);
    setGenerationError(null);
    const result = await generateMessage({
      environmentId: selectedThread.environmentId,
      input: {
        cwd: selectedThreadCwd,
        threadId: selectedThread.id,
        commitScope: commitAll ? "all" : "staged",
        ...(commitAll && !allSelected ? { filePaths: selectedFiles.map((file) => file.path) } : {}),
      },
    });
    if (generationRequest.current !== request) return;
    setIsGeneratingMessage(false);
    if (result._tag === "Success") setDialogCommitMessage(result.value.message);
    else if (result._tag === "Failure")
      setGenerationError(gt`Could not generate a commit message. Try again.`);
  };

  const runCommitAction = async (featureBranch: boolean) => {
    if (
      !canWriteSourceControl ||
      (featureBranch && !canCreateFeatureBranch) ||
      !hasCurrentFiles ||
      noneSelected ||
      busy
    )
      return;
    const commitMessage = dialogCommitMessage.trim();
    const submitted = {
      refName: selectionBranch,
      excluded: excludedFiles,
      commitMessage: dialogCommitMessage,
      createdBranch: featureBranch ? null : createdBranch,
    };
    if (selectionKey !== null) {
      setRetainedCommitDraft((entries) => new Map(entries).set(selectionKey, submitted));
    }
    navigation.goBack();
    let checkedOutBranch: string | undefined;
    const result = await gitActions.onRunSelectedThreadGitAction({
      action: "commit",
      commitScope: commitAll ? "all" : "staged",
      featureBranch,
      ...(commitMessage ? { commitMessage } : {}),
      ...(commitStatus?.refName ? { expectedBranch: commitStatus.refName } : {}),
      ...(commitAll && excludedFiles.size > 0
        ? { filePaths: selectedFiles.map((file) => file.path) }
        : {}),
      onProgress: (event) => {
        if (event.kind === "action_failed") checkedOutBranch = event.createdBranch;
      },
    });
    if (selectionKey !== null) {
      setRetainedCommitDraft((entries) => {
        if (entries.get(selectionKey) !== submitted) return entries;
        const next = new Map(entries);
        if (result?.commit.status === "created") {
          next.delete(selectionKey);
        } else {
          next.set(selectionKey, {
            ...submitted,
            createdBranch: checkedOutBranch ?? createdBranch,
          });
        }
        return next;
      });
    }
  };

  return (
    <FitSheet
      header={
        <SheetHeader
          title={gt`Commit changes`}
          subtitle={[
            repository?.name,
            commitStatus !== null ? (commitStatus.refName ?? gt`(detached HEAD)`) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          onCancel={() => navigation.goBack()}
          accessibilityLabel={gt`Cancel commit`}
        />
      }
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
      contentContainerClassName="px-5 pt-4 gap-5"
    >
      {isDefaultRef ? (
        <Text className="text-sm text-warning-foreground">
          <T>You’re on the default branch. You can create a new branch when committing.</T>
        </Text>
      ) : null}
      <View className="gap-2">
        <Text className="text-sm font-t3-medium text-foreground">
          <T>Commit message</T>
        </Text>
        <TextInput
          multiline
          editable={!isGeneratingMessage}
          accessibilityLabel={gt`Commit message`}
          value={dialogCommitMessage}
          onChangeText={setDialogCommitMessage}
          placeholder={gt`Describe your changes…`}
          textAlignVertical="top"
          className="min-h-24 rounded-xl bg-subtle px-4 py-3 text-base"
        />
        <Button
          label={isGeneratingMessage ? gt`Generating message...` : gt`Generate message`}
          disabled={!canWriteSourceControl || noneSelected || busy}
          onPress={generateDialogMessage}
        />
        {generationError ? (
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {generationError}
          </Text>
        ) : null}
        <Text className="text-xs text-foreground-muted">
          <T>Leave empty to generate a message automatically.</T>
        </Text>
      </View>
      <View>
        <View className="flex-row items-center justify-between gap-2 pb-2">
          <View className="flex-1 gap-1">
            <Text className="text-base font-t3-bold text-foreground">
              <T>Changed files</T>
            </Text>
            {hasCurrentFiles ? (
              <Text className="text-xs text-foreground-muted">
                <T>
                  <Var>{selectedFiles.length}</Var> of <Var>{allFiles.length}</Var> selected · +
                  <Var>{formatDiffCount(selectedInsertions)}</Var> −
                  <Var>{formatDiffCount(selectedDeletions)}</Var>
                </T>
              </Text>
            ) : null}
          </View>
          {allFiles.length > 0 ? (
            <Button
              label={
                allSelected
                  ? gt`Deselect all`
                  : gt({ context: "selects every changed file to commit" })`Select all`
              }
              tone="text"
              disabled={busy}
              onPress={() =>
                setExcludedFiles(
                  allSelected
                    ? new Set([...excludedFiles, ...allFiles.map((file) => file.path)])
                    : new Set(),
                )
              }
            />
          ) : null}
        </View>
        {isFilesLoading ? (
          <View className="items-center py-4">
            <ActivityIndicator />
          </View>
        ) : filesError !== null ? (
          <View className="gap-3 py-3">
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {filesError}
            </Text>
            <Button
              label={gt`Try again`}
              tone="secondary"
              size="compact"
              onPress={() => {
                gitStatus.refresh();
                if (slimGitStatus.error !== null) slimGitStatus.refresh();
              }}
            />
          </View>
        ) : !hasCurrentFiles || allFiles.length === 0 ? (
          <Text className="py-4 text-sm text-foreground-muted">
            <T>No changed files to commit.</T>
          </Text>
        ) : (
          allFiles.map((file) => {
            const included = !commitAll || !excludedFiles.has(file.path);
            const slash = file.path.lastIndexOf("/");
            const name = file.path.slice(slash + 1);
            const directory = slash >= 0 ? file.path.slice(0, slash) : null;
            return (
              <View
                key={file.path}
                className="min-h-16 flex-row items-center gap-3 border-t border-border-subtle py-3"
              >
                <Pressable
                  className="flex-1 flex-row items-center gap-3"
                  disabled={!commitAll}
                  accessibilityRole="checkbox"
                  accessibilityLabel={file.path}
                  accessibilityState={{ checked: included }}
                  onPress={() =>
                    !busy &&
                    commitAll &&
                    setExcludedFiles((current) => {
                      const next = new Set(current);
                      if (next.has(file.path)) next.delete(file.path);
                      else next.add(file.path);
                      return next;
                    })
                  }
                >
                  <View
                    className={cn(
                      "size-5 items-center justify-center rounded-full",
                      included ? "bg-primary" : "border border-foreground/55",
                    )}
                  >
                    {included ? (
                      <SymbolView
                        name="checkmark"
                        size={13}
                        tintColorClassName="accent-primary-foreground"
                      />
                    ) : null}
                  </View>
                  <View className="flex-1 gap-1">
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="middle"
                      className="text-sm font-t3-medium text-foreground"
                    >
                      {name}
                    </Text>
                    {file.staged && file.unstaged ? (
                      <Text className="text-xs text-foreground-muted">{gt`Partial. Unstaged edits stay in the working tree.`}</Text>
                    ) : null}
                    {directory ? (
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        className="text-xs text-foreground-muted"
                      >
                        {directory}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                {file.staged && !file.conflicted ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Unstage file`}
                    className="min-h-11 min-w-11 items-center justify-center"
                    disabled={!canWriteSourceControl || busy}
                    onPress={async (event) => {
                      event.stopPropagation();
                      if (!selectedThread || !selectedThreadCwd) return;
                      await unstage({
                        environmentId: selectedThread.environmentId,
                        input: { cwd: selectedThreadCwd, paths: [file.path] },
                      });
                      await refreshStatus({
                        environmentId: selectedThread.environmentId,
                        input: { cwd: selectedThreadCwd, localOnly: true, omitResult: true },
                      });
                      gitStatus.refresh();
                    }}
                  >
                    <Text>−</Text>
                  </Pressable>
                ) : null}
                {file.unstaged && !file.conflicted ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Stage file`}
                    className="min-h-11 min-w-11 items-center justify-center"
                    disabled={!canWriteSourceControl || busy}
                    onPress={async (event) => {
                      event.stopPropagation();
                      if (!selectedThread || !selectedThreadCwd) return;
                      await stage({
                        environmentId: selectedThread.environmentId,
                        input: { cwd: selectedThreadCwd, paths: [file.path] },
                      });
                      await refreshStatus({
                        environmentId: selectedThread.environmentId,
                        input: { cwd: selectedThreadCwd, localOnly: true, omitResult: true },
                      });
                      gitStatus.refresh();
                    }}
                  >
                    <Text>+</Text>
                  </Pressable>
                ) : null}
                <View className="flex-row gap-2">
                  <Text className="text-xs text-adaptive-emerald-700-300">
                    +{formatDiffCount(file.insertions)}
                  </Text>
                  <Text className="text-xs text-adaptive-rose-700-300">
                    −{formatDiffCount(file.deletions)}
                  </Text>
                </View>
              </View>
            );
          })
        )}
      </View>
      <View className="gap-2">
        {stagedFiles.length > 0 ? (
          <Button
            label={includeUnstaged ? gt`✓ Include unstaged changes` : gt`Include unstaged changes`}
            disabled={busy}
            onPress={() => setIncludeUnstaged((value) => !value)}
          />
        ) : (
          <Text className="text-xs text-foreground-muted">{gt`The staging area is empty. Stage files above, or explicitly stage all and commit.`}</Text>
        )}
        <Button
          label={commitAll ? gt`Stage all & Commit` : gt`Commit staged changes`}
          icon="checkmark"
          tone="primary"
          fullWidth
          disabled={!canWriteSourceControl || noneSelected || busy}
          onPress={() => void runCommitAction(false)}
        />
        <Button
          label={gt`Commit on a new branch`}
          icon="arrow.branch"
          tone="text"
          fullWidth
          disabled={!canWriteSourceControl || !canCreateFeatureBranch || noneSelected || busy}
          onPress={() => void runCommitAction(true)}
        />
      </View>
    </FitSheet>
  );
}
