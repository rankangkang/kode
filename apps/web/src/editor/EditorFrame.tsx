import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";
import { AuthFilesystemWriteScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ReaderQueryKind, type ReaderLocation } from "@t3tools/contracts/editorWorkspace";
import type { KeybindingShortcut } from "@t3tools/contracts/keybindings";
import type { ProjectEntry } from "@t3tools/contracts/project";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Hash from "effect/Hash";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import { FileCode2Icon } from "lucide-react";
import { type Ref, use, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { openCommandPalette } from "~/commandPaletteBus";
import { SelectionQuoteContext } from "~/lib/selectionQuote";
import { resolveDiffPathForWorkspace } from "~/diffFileActions";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import {
  diskVersion,
  workspaceFileDiskQuery,
  workspaceFileSaves,
} from "~/components/files/workspaceFileDisk";
import {
  workspaceFileSaveKey,
  type WorkspaceFileVersion,
} from "~/components/files/workspaceFileSaves";
import { WorkspaceFileSaveConflictDialog } from "~/components/files/WorkspaceFileSaveConflictDialog";
import { registerWorkspaceEditBarrier } from "~/components/files/workspaceFileClose";
import type { EditorPreferences } from "./editorPreferences";
import type { EditorSymbolResults } from "./EditorReferences";
import {
  editorRuleContents,
  editorRuleDirectory,
  editorRulePath,
  editorRuleStem,
} from "./editorRule";
import {
  EditorViewport,
  isEditorPath,
  selectionCoordinates,
  symbolLocation,
  type EditorLocation,
} from "./editorLocation";
import {
  formatEditorSelection,
  SELECTION_EXCERPT_MAX_CHARS,
} from "@t3tools/shared/selectionExcerpts";
import { syncEditorAppearance } from "./editorTheme";
import { loadEditorHtml, mountEditor } from "./runtime";
import { useReaderChanges } from "./workspaceChanges";
import { useReaderWorkspace } from "./useReaderWorkspace";

const isViewport = Schema.is(EditorViewport);
const isQueryKind = Schema.is(ReaderQueryKind);

type QuoteDestination = "current" | "new" | "rule";

export interface EditorFrameHandle {
  readonly focus: () => void;
  readonly syncEdits: () => Promise<boolean>;
  readonly closeDocument: (path: string) => void;
  readonly quote: (destination?: QuoteDestination) => void;
  readonly save: () => void;
  readonly discard: () => void;
  readonly action: (action: "diff" | "source" | "format", options?: { focus: boolean }) => void;
  readonly refreshResults: (result: EditorSymbolResults) => void;
}

interface SentEditorDocument {
  readonly path: string;
  readonly location: EditorLocation;
  readonly requestId: number;
  readonly generation: number;
  readonly editable: boolean;
  readonly supportsCreateRule: boolean;
  contents: string;
  base: WorkspaceFileVersion | null;
}

interface EditorFrameProps {
  readonly ref: Ref<EditorFrameHandle>;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly location: EditorLocation | null;
  readonly requestId: number;
  readonly active: boolean;
  readonly focusOnOpen: boolean;
  readonly activePaths: ReadonlyArray<string>;
  readonly workspaceMutationId: string | null;
  readonly preferences: EditorPreferences;
  readonly quoteShortcuts: ReadonlyArray<KeybindingShortcut>;
  readonly onView: (location: EditorLocation) => void;
  readonly onJump: (source: EditorLocation, target: EditorLocation) => void;
  readonly onHistory: (direction: "back" | "forward") => void;
  readonly onShowNavigator: (mode: "files" | "search", query?: string) => void;
  readonly onDismissNavigator: () => void;
  readonly onCloseFile: () => void;
  readonly onQuoteNew: (message: string) => Promise<boolean>;
  readonly onResults: (result: EditorSymbolResults) => void;
  readonly onComparison: (comparing: boolean, available: boolean) => void;
  readonly onReady: () => void;
}

interface EditorRuleCreateDialogProps {
  readonly open: boolean;
  readonly path: string | null;
  readonly contents: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function EditorRuleCreateDialog(props: EditorRuleCreateDialogProps) {
  const gt = useGT();
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{gt`Create project rule`}</DialogTitle>
          <DialogDescription className="break-all">
            {props.path ? gt`Create ${{ path: props.path }} as a manual rule.` : null}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[min(60dvh,32rem)] min-h-0 overflow-y-auto">
          <pre className="whitespace-pre-wrap break-words rounded-md border bg-muted/45 p-3 font-mono text-xs leading-relaxed">
            {props.contents}
          </pre>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogAction onClick={props.onConfirm}>
            <T>Create rule</T>
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function EditorFrame({ ref, ...props }: EditorFrameProps) {
  const gt = useGT();
  const messages = useMessages();
  const diffLayout = useClientSettings((settings) => settings.diffLayout);
  const selectionContext = use(SelectionQuoteContext);
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const abortQuery = useRef<AbortController | null>(null);
  const abortResults = useRef<AbortController | null>(null);
  const comparing = useRef(false);
  const formatSequence = useRef(0);
  const formatRequests = useRef(new Map<number, (formatted?: string) => void>());
  const syncRequests = useRef(new Map<number, (ready: boolean) => void>());
  const replies = useRef(new Map<number, ReadonlyArray<ReaderLocation>>());
  const lastDocument = useRef<SentEditorDocument | null>(null);
  const refreshedDocument = useRef<SentEditorDocument | null>(null);
  const replacedGeneration = useRef<number | null>(null);
  const generation = useRef(0);
  const quoteRequest = useRef<{
    generation: number;
    destination: QuoteDestination;
    owner: string | null;
  } | null>(null);
  const createRuleRequest = useRef<{ generation: number } | null>(null);
  const ruleConfirmation = useRef<{
    readonly resolve: (confirmed: boolean) => void;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [rulePreview, setRulePreview] = useState<{
    readonly path: string;
    readonly contents: string;
  } | null>(null);
  const location = props.location;
  const path = location?.path ?? null;
  const revision = location?.revision;
  const target = { environmentId: props.environmentId, cwd: props.cwd, relativePath: path ?? "" };
  const validPath = path !== null && isEditorPath(path);
  const server = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const guardedWrites = server?.environment.capabilities.guardedProjectWrites === true;
  const access = useFilesystemReadAccess(props.environmentId, messages);
  const canNavigate = useAtomValue(
    serverEnvironment.queryReaderLanguage.permissionAtom(props.environmentId),
  );
  const extendedLanguageNavigation =
    server?.environment.capabilities.editorLanguageServers === true;
  const canRunLanguageServers = useEnvironmentScope(props.environmentId, AuthTerminalOperateScope);
  const languageServers = useEnvironmentQuery(
    props.active && extendedLanguageNavigation && canNavigate && canRunLanguageServers
      ? serverEnvironment.readerLanguageServers({ environmentId: props.environmentId, input: {} })
      : null,
    messages,
  );
  const file = useEnvironmentQuery(
    validPath && !revision && access.canReadFiles
      ? workspaceFileDiskQuery(target, guardedWrites)
      : null,
    messages,
  );
  const diskChanges =
    props.active &&
    validPath &&
    !revision &&
    access.canReadFiles &&
    server?.environment.capabilities.workspaceFileChanges === true
      ? projectEnvironment.watchFile({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, relativePath: path },
        })
      : null;
  const diskGeneration = useEnvironmentQuery(diskChanges, messages).data;
  const documentKey = workspaceFileSaveKey(target);
  const saveState = useStore(workspaceFileSaves.store, (entries) =>
    validPath && !revision ? (entries.get(documentKey) ?? null) : null,
  );
  const conflictOpen = props.active && saveState?.promptOpen === true;
  const historical = useEnvironmentQuery(
    validPath && revision
      ? serverEnvironment.readerDocument({
          environmentId: props.environmentId,
          input: { cwd: props.cwd, path, revision },
        })
      : null,
    messages,
  );
  const canWrite = useEnvironmentScope(props.environmentId, AuthFilesystemWriteScope);
  const outsideWorkspace = !revision && file.data?.readOnly === true;
  const workingFile = file.data?.exists !== false && !outsideWorkspace ? file.data : null;
  const optimistic = useAtomValue(projectEnvironment.optimisticFile(target));
  const saved = optimistic?.saved && access.canReadFiles ? diskVersion(optimistic.data) : null;
  const baseline = saved ?? diskVersion(workingFile);
  const draft = saveState?.draft ?? null;
  const contents = revision
    ? historical.data?.contents
    : (draft ?? baseline?.contents ?? workingFile?.contents);
  const revisionHash = historical.data?.revision;
  const editable =
    validPath && guardedWrites && canWrite && !revision && (baseline !== null || draft !== null);
  const listEntries = useAtomQueryRunner(projectEnvironment.listEntries, { reportFailure: false });
  const mutateEntry = useAtomCommand(projectEnvironment.mutateEntry, { reportFailure: false });
  const canCreateRule =
    validPath &&
    !revision &&
    !outsideWorkspace &&
    access.canReadFiles &&
    canWrite &&
    server?.environment.capabilities.workspaceEntryMutations === true;
  const refreshDisk = useStableCallback(() => {
    if (props.active && validPath && !revision && access.canReadFiles) file.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck the active disk file when the editor or OS window regains focus
  useEffect(() => {
    if (!props.active || !path || revision) return;
    refreshDisk();
    window.addEventListener("focus", refreshDisk);
    return () => window.removeEventListener("focus", refreshDisk);
  }, [props.active, path, revision, refreshDisk]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidate the disk read on file changes and after reconnecting
  useEffect(() => {
    if (diskChanges && diskGeneration !== null) refreshDisk();
  }, [diskChanges, diskGeneration, refreshDisk]);
  useWorkspaceMutationRefresh({
    enabled: validPath && !revision && access.canReadFiles,
    mutationId: props.workspaceMutationId,
    refresh: file.refresh,
    resourceKey: path ?? "",
  });

  const changes = useReaderChanges(
    props.environmentId,
    props.cwd,
    props.active && validPath && !revision,
    props.workspaceMutationId,
  );
  const changed = changes.files?.find(
    (item) =>
      resolveDiffPathForWorkspace({
        filePath: item.path,
        workspaceRoot: props.cwd,
        repositoryRoot: changes.root,
      }) === path,
  );
  const comparison = useEnvironmentQuery(
    changed
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: props.environmentId,
            input: {
              cwd: changes.root,
              sourceKind: "working-tree",
              file: {
                path: changed.path,
                previousPath: changed.previousPath,
                sourceKind: "working-tree",
                ...(changed.changeType ? { changeType: changed.changeType } : {}),
              },
            },
          }),
          changes.revision,
        )
      : null,
    messages,
  );
  const patch =
    comparison.data?.sources.find((source) => source.kind === "working-tree")?.diff ?? "";
  const basePath = changed?.previousPath
    ? resolveDiffPathForWorkspace({
        filePath: changed.previousPath,
        workspaceRoot: props.cwd,
        repositoryRoot: changes.root,
      })
    : undefined;

  const query = useAtomCommand(serverEnvironment.queryReaderLanguage, { reportFailure: false });
  const read = useReaderWorkspace(props.environmentId, props.cwd, revisionHash);
  const focus = useStableCallback(() => {
    const port = channel.current;
    if (
      !props.active ||
      conflictOpen ||
      !port ||
      !location ||
      location.path !== lastDocument.current?.path
    )
      return;
    frame.current?.focus();
    port.postMessage({ type: "focus" });
  });
  const quote = useStableCallback((destination: QuoteDestination = "current") => {
    const current = lastDocument.current;
    if (
      !props.active ||
      conflictOpen ||
      !current ||
      current.path !== location?.path ||
      current.requestId !== props.requestId ||
      (destination === "current" && !selectionContext?.composer.current)
    )
      return;
    quoteRequest.current = {
      generation: current.generation,
      destination,
      owner: selectionContext?.owner ?? null,
    };
    channel.current?.postMessage({ type: "selection" });
  });
  const formatForSave = useStableCallback((relativePath: string, contents: string) => {
    const port = channel.current;
    if (!port || !props.preferences.formatOnSave || contents.length > 1024 * 1024) {
      return Promise.resolve(contents);
    }
    const id = ++formatSequence.current;
    return new Promise<string>((resolve) => {
      const finish = (formatted?: string) => {
        window.clearTimeout(timeout);
        formatRequests.current.delete(id);
        resolve(formatted ?? contents);
      };
      const timeout = window.setTimeout(finish, 4000);
      formatRequests.current.set(id, finish);
      port.postMessage({ type: "formatForSave", id, path: relativePath, contents });
    });
  });
  const syncEdits = useStableCallback(() => {
    const port = channel.current;
    if (!port) return Promise.resolve(true);
    const id = ++formatSequence.current;
    return new Promise<boolean>((resolve) => {
      const finish = (ready: boolean) => {
        window.clearTimeout(timeout);
        syncRequests.current.delete(id);
        resolve(ready);
      };
      const timeout = window.setTimeout(() => finish(false), 3000);
      syncRequests.current.set(id, finish);
      port.postMessage({ type: "syncEdits", id });
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- make the sandboxed editor's queued edits observable before a native close
  useEffect(() => registerWorkspaceEditBarrier(syncEdits), [syncEdits]);
  const save = useStableCallback(() => {
    if (editable) workspaceFileSaves.flush(target, formatForSave);
  });
  const language = useStableCallback(
    (
      kind: ReaderQueryKind,
      source: EditorLocation,
      signal: AbortSignal,
      contentHash?: number,
      includeDeclaration?: boolean,
    ) => {
      const unsaved = source.revision
        ? null
        : (workspaceFileSaves.store
            .getState()
            .get(workspaceFileSaveKey({ ...target, relativePath: source.path }))?.draft ?? null);
      return query(
        {
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            path: source.path,
            line: source.viewport?.line ?? 1,
            column: source.viewport?.column ?? 1,
            kind,
            ...(includeDeclaration === false ? { includeDeclaration } : {}),
            ...(source.revision ? { revision: source.revision } : {}),
            ...(unsaved !== null
              ? { contents: unsaved }
              : contentHash === undefined
                ? {}
                : { contentHash }),
          },
        },
        { signal },
      );
    },
  );
  const refreshResults = useStableCallback(async (previous: EditorSymbolResults) => {
    if (!props.active || !props.preferences.languageTools) return;
    abortResults.current?.abort();
    const request = new AbortController();
    abortResults.current = request;
    props.onResults({ ...previous, pending: true });
    const result = await language(previous.kind, previous.source, request.signal);
    if (request.signal.aborted) return;
    if (result._tag === "Success") {
      props.onResults({
        source: previous.source,
        kind: previous.kind,
        symbol: previous.symbol,
        locations: result.value,
        pending: false,
      });
    } else {
      const error = squashAtomCommandFailure(result);
      props.onResults({
        ...previous,
        pending: false,
        error: error instanceof Error ? error.message : gt`The environment request failed.`,
      });
    }
  });
  const discardChanges = useStableCallback(async () => {
    const before = lastDocument.current;
    if (!before || !editable) return;
    const confirmed = await requestConfirmDialog(
      gt`Discard unsaved changes to ${{ file: before.path }}?`,
      {
        variant: "destructive",
        initialFocus: "cancel",
      },
    );
    if (
      !confirmed ||
      lastDocument.current !== before ||
      !(await workspaceFileSaves.discardChanges(target))
    )
      return;
    if (lastDocument.current?.path !== before.path) return;
    replacedGeneration.current = lastDocument.current.generation;
    refreshedDocument.current = null;
  });
  const ruleErrorMessage = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const error = squashAtomCommandFailure(result);
    return error instanceof Error ? error.message : gt`The environment request failed.`;
  };
  const askRuleConfirmation = useStableCallback(
    (path: string, contents: string) =>
      new Promise<boolean>((resolve) => {
        ruleConfirmation.current?.resolve(false);
        ruleConfirmation.current = { resolve };
        setRulePreview({ path, contents });
      }),
  );
  const cancelRulePreview = useStableCallback(() => {
    const pending = ruleConfirmation.current;
    ruleConfirmation.current = null;
    setRulePreview(null);
    pending?.resolve(false);
  });
  const confirmRulePreview = useStableCallback(() => {
    const pending = ruleConfirmation.current;
    ruleConfirmation.current = null;
    setRulePreview(null);
    pending?.resolve(true);
  });
  const listRuleDirectory = useStableCallback(() =>
    listEntries({
      environmentId: props.environmentId,
      input: { cwd: props.cwd, directoryPath: editorRuleDirectory, workspaceOnly: true },
    }),
  );
  const ensureRuleDirectory = useStableCallback(async (directoryPath: string) => {
    const created = await mutateEntry({
      environmentId: props.environmentId,
      input: { cwd: props.cwd, operation: "create-directory", relativePath: directoryPath },
    });
    if (created._tag === "Success") return true;
    const error = squashAtomCommandFailure(created);
    if (
      typeof error === "object" &&
      error !== null &&
      "failure" in error &&
      error.failure === "already_exists"
    )
      return true;
    toastManager.add({ type: "error", title: ruleErrorMessage(created) });
    return false;
  });
  const createRuleFromSelection = useStableCallback(
    async (document: SentEditorDocument, sourcePath: string, selection: string) => {
      if (!canCreateRule || sourcePath !== document.path || lastDocument.current !== document)
        return;
      const contents = editorRuleContents(selection);
      if (contents.length > 64_000) {
        toastManager.add({
          type: "info",
          title: gt`Select a smaller block to create a project rule.`,
        });
        return;
      }
      const stem = editorRuleStem(sourcePath, selection);
      const listed = await listRuleDirectory();
      const existingPaths =
        listed._tag === "Success"
          ? new Set(listed.value.entries.map((entry: ProjectEntry) => entry.path))
          : new Set<string>();
      const requestedPath = editorRulePath(stem, existingPaths);
      const confirmed = await askRuleConfirmation(requestedPath, contents);
      if (!confirmed || lastDocument.current !== document) return;

      if (
        !(await ensureRuleDirectory(".cursor")) ||
        !(await ensureRuleDirectory(editorRuleDirectory))
      )
        return;
      const created = await mutateEntry({
        environmentId: props.environmentId,
        input: {
          cwd: props.cwd,
          operation: "create-file",
          relativePath: requestedPath,
          contents,
        },
      });
      if (created._tag === "Failure") {
        const error = squashAtomCommandFailure(created);
        toastManager.add({
          type: "error",
          title:
            typeof error === "object" &&
            error !== null &&
            "failure" in error &&
            error.failure === "already_exists"
              ? gt`The rule path already exists. Try again to choose a new name.`
              : ruleErrorMessage(created),
        });
        return;
      }
      toastManager.add({
        type: "success",
        title: gt`Created project rule ${{ path: requestedPath }}`,
      });
      props.onJump(document.location, { path: requestedPath, viewport: { line: 1, column: 1 } });
    },
  );
  useImperativeHandle(
    ref,
    () => ({
      focus,
      syncEdits,
      closeDocument: (path) => {
        if (lastDocument.current?.path !== path) return;
        replacedGeneration.current = lastDocument.current.generation;
        lastDocument.current = null;
        refreshedDocument.current = null;
      },
      quote,
      save,
      discard: () => void discardChanges(),
      action: (action, options) => {
        channel.current?.postMessage({ type: "editorAction", action, ...options });
      },
      refreshResults: (result) => void refreshResults(result),
    }),
    [focus, syncEdits, quote, save, discardChanges, refreshResults],
  );

  const receive = useStableCallback(async (payload: unknown, port: MessagePort) => {
    const current = lastDocument.current;
    if (
      payload &&
      typeof payload === "object" &&
      "type" in payload &&
      payload.type === "editsSynced" &&
      "id" in payload &&
      typeof payload.id === "number"
    ) {
      syncRequests.current.get(payload.id)?.(true);
      return;
    }
    if (port !== channel.current || !payload || typeof payload !== "object" || !("type" in payload))
      return;
    if (
      payload.type === "formatForSaveResult" &&
      "id" in payload &&
      typeof payload.id === "number"
    ) {
      const formatted =
        "contents" in payload &&
        typeof payload.contents === "string" &&
        payload.contents.length <= 2 * 1024 * 1024
          ? payload.contents
          : undefined;
      formatRequests.current.get(payload.id)?.(formatted);
      return;
    }
    if (!current) return;
    if (payload.type === "edit" || payload.type === "save") {
      if (
        !guardedWrites ||
        revision ||
        path !== current.path ||
        !readEnvironmentScope(props.environmentId, AuthFilesystemWriteScope) ||
        !("generation" in payload) ||
        payload.generation === replacedGeneration.current ||
        !("path" in payload) ||
        payload.path !== current.path
      )
        return;
      const source =
        payload.generation === current.generation ? current : refreshedDocument.current;
      if (!source?.editable || source.generation !== payload.generation) return;
      if (payload.type === "save") {
        workspaceFileSaves.flush(target, formatForSave);
      } else if (
        "contents" in payload &&
        typeof payload.contents === "string" &&
        payload.contents !== source.contents
      ) {
        if (source === current) refreshedDocument.current = null;
        source.contents = payload.contents;
        workspaceFileSaves.change(target, source.base, payload.contents, {
          autoSave: props.preferences.autoSave,
          format: formatForSave,
        });
      }
      return;
    }
    if (!props.active || path !== current.path || current.requestId !== props.requestId) return;
    if (payload.type === "createRule") {
      if (
        canCreateRule &&
        document.activeElement === frame.current &&
        navigator.userActivation.isActive
      ) {
        createRuleRequest.current = { generation: current.generation };
        port.postMessage({ type: "selection" });
      }
      return;
    }
    if (payload.type === "quote" || payload.type === "quoteNew" || payload.type === "quoteRule") {
      if (document.activeElement === frame.current && navigator.userActivation.isActive) {
        quote(
          payload.type === "quoteRule" ? "rule" : payload.type === "quoteNew" ? "new" : "current",
        );
      }
      return;
    }
    if (
      payload.type === "comparison" &&
      "comparing" in payload &&
      typeof payload.comparing === "boolean"
    ) {
      comparing.current = payload.comparing;
      props.onComparison(payload.comparing, Boolean(patch));
      return;
    }
    if (payload.type === "diffLayout") {
      if (
        comparing.current &&
        document.activeElement === frame.current &&
        navigator.userActivation.isActive &&
        "layout" in payload &&
        (payload.layout === "stacked" || payload.layout === "split")
      )
        updateClientSettings({ diffLayout: payload.layout });
      return;
    }
    if (payload.type === "files") return props.onShowNavigator("files", "");
    if (payload.type === "close") return props.onCloseFile();
    if (payload.type === "palette") return openCommandPalette();
    if (payload.type === "searchContents") {
      const selected =
        "selection" in payload && typeof payload.selection === "string"
          ? payload.selection.slice(0, 256)
          : "";
      return props.onShowNavigator("search", selected);
    }
    if (
      !("viewport" in payload) ||
      !isViewport(payload.viewport) ||
      ("path" in payload && payload.path !== current.path) ||
      ("requestId" in payload && payload.requestId !== current.requestId)
    )
      return;
    const viewport = payload.viewport;
    const source = { ...current.location, viewport };
    const sourceRevision = viewport.diffSide === "original" ? viewport.baseRevision : revisionHash;
    const sourcePath =
      viewport.diffSide === "original" ? (viewport.basePath ?? source.path) : source.path;
    if (payload.type === "view") return props.onView(source);
    if (payload.type === "back" || payload.type === "forward") return props.onHistory(payload.type);
    if (payload.type === "dismiss") {
      if (
        props.active &&
        current.path === location?.path &&
        current.requestId === props.requestId &&
        document.activeElement === frame.current
      )
        props.onDismissNavigator();
      return;
    }
    if (payload.type === "source" && viewport.diffSide) {
      if (viewport.diffSide === "original" && !sourceRevision) return;
      const { diffSide: _side, baseRevision: _base, basePath: _path, ...position } = viewport;
      props.onJump(source, {
        path: sourcePath,
        viewport: position,
        ...(sourceRevision ? { revision: sourceRevision } : {}),
      });
      return;
    }
    if (
      payload.type === "selection" &&
      createRuleRequest.current?.generation === current.generation
    ) {
      createRuleRequest.current = null;
      const coordinates = selectionCoordinates(viewport);
      if (
        !coordinates ||
        !("value" in payload) ||
        typeof payload.value !== "string" ||
        !payload.value ||
        payload.value.length > 64_000 ||
        sourceRevision ||
        viewport.diffSide !== undefined
      ) {
        toastManager.add({
          type: "info",
          title: gt`Select workspace code to create a project rule.`,
        });
        return;
      }
      void createRuleFromSelection(current, sourcePath, payload.value);
      return;
    }
    if (payload.type === "selection" && quoteRequest.current?.generation === current.generation) {
      const { destination, owner } = quoteRequest.current;
      quoteRequest.current = null;
      if (destination === "current" && owner !== selectionContext?.owner) return;
      const coordinates = selectionCoordinates(viewport);
      if (destination === "current" && !coordinates && "value" in payload && payload.value === "") {
        selectionContext?.composer.current?.focusSelectionComposer();
        return;
      }
      if (
        coordinates &&
        "value" in payload &&
        (payload.value === null ||
          (typeof payload.value === "string" && payload.value.length > SELECTION_EXCERPT_MAX_CHARS))
      ) {
        toastManager.add({
          type: "info",
          title: gt`Selection is too long to cite`,
          description: gt`Shorten selection`,
        });
        return;
      }
      if (
        !coordinates ||
        !("value" in payload) ||
        typeof payload.value !== "string" ||
        !payload.value ||
        !isEditorPath(sourcePath) ||
        (viewport.diffSide === "original" && !sourceRevision)
      ) {
        toastManager.add({ type: "info", title: gt`Select code to add to chat.` });
        return;
      }
      const location = {
        path: sourcePath,
        ...coordinates,
        ...(sourceRevision ? { revision: sourceRevision } : {}),
      };
      if (destination !== "current") {
        const selection = formatEditorSelection(location, payload.value);
        const prompt =
          destination === "rule"
            ? `${gt`Draft a project rule based on this code.`}\n\n${selection}`
            : selection;
        if (!(await props.onQuoteNew(prompt))) {
          toastManager.add({ type: "error", title: gt`Unable to add to chat` });
        }
        return;
      }
      if (!selectionContext?.composer.current) {
        toastManager.add({ type: "error", title: gt`Unable to add to chat` });
        return;
      }
      selectionContext.composer.current.addSelectionQuote(selectionContext.owner, {
        kind: "excerpt",
        selection: location,
        text: payload.value,
      });
      return;
    }
    if (
      payload.type === "open" &&
      "queryId" in payload &&
      typeof payload.queryId === "number" &&
      "index" in payload &&
      typeof payload.index === "number"
    ) {
      const result = replies.current.get(payload.queryId)?.[payload.index];
      if (result) props.onJump(source, symbolLocation(result, sourceRevision));
      return;
    }
    if (
      payload.type !== "query" ||
      !("kind" in payload) ||
      !isQueryKind(payload.kind) ||
      !("queryId" in payload) ||
      typeof payload.queryId !== "number" ||
      !isEditorPath(sourcePath) ||
      !props.preferences.languageTools
    )
      return;
    const queryId = payload.queryId;
    const showResults = "presentation" in payload && payload.presentation === "results";
    const pendingRequest = showResults ? abortResults : abortQuery;
    pendingRequest.current?.abort();
    const request = new AbortController();
    pendingRequest.current = request;
    const presentation = {
      source: {
        path: sourcePath,
        viewport,
        ...(sourceRevision ? { revision: sourceRevision } : {}),
      },
      kind: payload.kind,
      symbol:
        "symbol" in payload && typeof payload.symbol === "string"
          ? payload.symbol.slice(0, 128)
          : null,
      locations: [],
      pending: true,
    };
    if (showResults) props.onResults(presentation);
    const result = await language(
      payload.kind,
      presentation.source,
      request.signal,
      sourceRevision ? undefined : Hash.string(current.contents),
      !("includeDeclaration" in payload && payload.includeDeclaration === false),
    );
    if (channel.current !== port || (!showResults && lastDocument.current !== current)) return;
    if (request.signal.aborted) {
      port.postMessage({ type: "results", queryId, locations: [] });
    } else if (result._tag === "Success") {
      if (showResults)
        props.onResults({ ...presentation, locations: result.value, pending: false });
      if (replies.current.size >= 16) {
        const oldest = replies.current.keys().next().value;
        if (oldest !== undefined) replies.current.delete(oldest);
      }
      replies.current.set(queryId, result.value);
      port.postMessage({ type: "results", queryId, locations: result.value });
    } else {
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : gt`The environment request failed.`;
      if (showResults) props.onResults({ ...presentation, pending: false, error: message });
      port.postMessage({
        type: "results",
        queryId,
        error: message,
      });
    }
  });

  const sendDocument = useStableCallback(() => {
    const port = channel.current;
    if (!port || !location || !validPath || contents === undefined) return;
    const previous = lastDocument.current;
    if (
      previous?.path === location.path &&
      previous.generation !== replacedGeneration.current &&
      previous.requestId === props.requestId &&
      previous.contents === contents &&
      previous.editable === editable &&
      previous.supportsCreateRule === canCreateRule
    ) {
      if (draft === null) previous.base = baseline;
      return;
    }
    abortQuery.current?.abort();
    replies.current.clear();
    quoteRequest.current = null;
    createRuleRequest.current = null;
    const next = {
      path: location.path,
      location,
      requestId: props.requestId,
      generation: ++generation.current,
      contents,
      editable,
      supportsCreateRule: canCreateRule,
      base: baseline,
    };
    // An edit already sent by Monaco may arrive after a disk refresh has replaced its model.
    refreshedDocument.current =
      previous?.path === next.path &&
      previous.requestId === next.requestId &&
      previous.generation !== replacedGeneration.current &&
      !previous.location.revision &&
      previous.contents !== next.contents &&
      previous.base &&
      next.base &&
      previous.base.revision !== next.base.revision &&
      draft === null &&
      !revision
        ? previous
        : null;
    lastDocument.current = next;
    port.postMessage({
      type: "document",
      editable,
      historical: Boolean(revision),
      revision: revisionHash,
      supportsSourceNavigation: true,
      supportsContentSearch: true,
      supportsCreateRule: canCreateRule,
      openPaths: props.activePaths,
      path: location.path,
      contents,
      formatted:
        previous?.path === location.path &&
        previous.contents !== contents &&
        draft === null &&
        saved?.contents === contents,
      line: location.viewport?.line ?? null,
      viewport: location.viewport,
      generation: next.generation,
      requestId: props.requestId,
      focus: props.active && props.focusOnOpen,
    });
    if (props.active && props.focusOnOpen && (!previous || previous.requestId !== props.requestId))
      focus();
  });
  const sendPatch = useStableCallback(() => {
    channel.current?.postMessage({ type: "patch", patch, basePath });
    props.onComparison(comparing.current, Boolean(patch));
  });
  const sendPreferences = useStableCallback(() => {
    channel.current?.postMessage({
      type: "preferences",
      ...props.preferences,
      diffLayout,
      quoteShortcuts: props.quoteShortcuts,
    });
  });
  const sendLanguageNavigation = useStableCallback(() => {
    channel.current?.postMessage({
      type: "languageNavigation",
      allowed: canNavigate,
      extended: extendedLanguageNavigation && canRunLanguageServers,
      extensions:
        languageServers.data?.navigationExtensions ??
        languageServers.data?.servers.flatMap((server) => server.extensions) ??
        [],
    });
  });
  const sendPaths = useStableCallback(() => {
    const port = channel.current;
    port?.postMessage({ type: "openPaths", openPaths: props.activePaths });
  });

  const onEngineReady = useStableCallback(() => {
    setEngineReady(true);
    props.onReady();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the editor engine owns an isolated frame and message channel
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const resources = new AbortController();
    let dispose: (() => void) | undefined;
    let stopAppearanceSync: (() => void) | undefined;
    const visible = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting || resources.signal.aborted) return;
      visible.disconnect();
      void loadEditorHtml().then(
        (html) => {
          if (resources.signal.aborted) return;
          dispose = mountEditor(
            element,
            html,
            (port) => {
              channel.current = port;
              port.onmessage = ({ data: payload }) => {
                if (
                  payload?.type === "read" ||
                  payload?.type === "list" ||
                  payload?.type === "search"
                ) {
                  void read(payload, port, resources.signal);
                } else {
                  void receive(payload, port);
                }
              };
              stopAppearanceSync = syncEditorAppearance(port);
              sendLanguageNavigation();
              sendDocument();
              sendPatch();
              sendPreferences();
              onEngineReady();
            },
            () => setFailed(true),
          );
        },
        () => {
          if (!resources.signal.aborted) setFailed(true);
        },
      );
    });
    visible.observe(element);
    return () => {
      visible.disconnect();
      resources.abort();
      abortQuery.current?.abort();
      abortResults.current?.abort();
      workspaceFileSaves.releaseFormatter(formatForSave);
      for (const complete of formatRequests.current.values()) complete();
      for (const complete of syncRequests.current.values()) complete(false);
      channel.current = null;
      lastDocument.current = null;
      refreshedDocument.current = null;
      replacedGeneration.current = null;
      createRuleRequest.current = null;
      ruleConfirmation.current?.resolve(false);
      ruleConfirmation.current = null;
      setRulePreview(null);
      stopAppearanceSync?.();
      dispose?.();
    };
  }, [
    onEngineReady,
    read,
    receive,
    sendDocument,
    sendPatch,
    sendPreferences,
    sendLanguageNavigation,
    formatForSave,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update the retained sandbox without reloading its models
  useEffect(sendDocument, [
    sendDocument,
    location,
    contents,
    editable,
    canCreateRule,
    props.requestId,
    revisionHash,
    baseline,
    draft,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- supply the active document's current Git patch
  useEffect(sendPatch, [sendPatch, patch, basePath]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- apply editor settings in the sandbox without reloading it
  useEffect(sendPreferences, [
    sendPreferences,
    props.preferences,
    diffLayout,
    props.quoteShortcuts,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update navigation availability in the retained editor and diff models
  useEffect(sendLanguageNavigation, [
    sendLanguageNavigation,
    canNavigate,
    extendedLanguageNavigation,
    canRunLanguageServers,
    languageServers.data,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release models whose tabs were closed
  useEffect(sendPaths, [sendPaths, props.activePaths]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- return keyboard focus to the retained editor when its surface is selected
  useEffect(() => {
    if (props.active) focus();
  }, [props.active, focus]);

  const error = failed
    ? gt`Editor could not start.`
    : revision
      ? historical.error
      : draft !== null
        ? null
        : outsideWorkspace
          ? messages(msg("The path resolves to a location outside the workspace."))
          : file.data?.exists === false
            ? messages(msg`'${{ path: path ?? "" }}' does not exist.`)
            : (file.error ?? access.error);
  const ready = engineReady && validPath && contents !== undefined && !error;
  const reviewed = saveState?.reviewed ?? null;
  const checkedConflict = saveState?.status === "conflict" && !saveState.checking;
  const discardConflict = () => {
    if (!workspaceFileSaves.adoptDisk(target, reviewed?.revision)) return;
    replacedGeneration.current = lastDocument.current?.generation ?? null;
    refreshedDocument.current = null;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <EditorRuleCreateDialog
        open={rulePreview !== null}
        path={rulePreview?.path ?? null}
        contents={rulePreview?.contents ?? null}
        onCancel={cancelRulePreview}
        onConfirm={confirmRulePreview}
      />
      {path && (
        <WorkspaceFileSaveConflictDialog
          open={conflictOpen}
          path={path}
          checking={saveState?.checking === true}
          hasDiskVersion={reviewed !== null}
          onDiscard={checkedConflict ? discardConflict : undefined}
          onOverwrite={
            checkedConflict && reviewed && canWrite
              ? () => workspaceFileSaves.keepDraft(target, reviewed.revision, formatForSave)
              : undefined
          }
          onCancel={() => workspaceFileSaves.cancelConflict(target)}
          onClosed={focus}
        />
      )}
      {saveState?.status === "error" && (
        <div
          className="flex flex-wrap items-center gap-2 border-b bg-destructive/5 px-3 py-2 text-xs"
          role="alert"
        >
          <span className="flex-1">
            <T>Could not save the file. Your edits are still here.</T>
          </span>
          <Button size="xs" variant="outline" disabled={!editable} onClick={save}>
            <T>Retry save</T>
          </Button>
        </div>
      )}
      {server && !guardedWrites && !revision && ready && (
        <p className="border-b px-3 py-2 text-xs text-muted-foreground" role="status">
          <T>Update the host to edit files safely.</T>
        </p>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <iframe
          ref={frame}
          sandbox="allow-scripts"
          title={gt({ context: "noun, workspace code editor" })`Editor`}
          className="min-h-0 w-full flex-1 border-0"
          aria-hidden={!ready}
          tabIndex={ready ? 0 : -1}
        />
        {!ready && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center text-sm text-muted-foreground"
            role={error ? "alert" : "status"}
          >
            {error ? (
              <span>{error}</span>
            ) : location === null ? (
              <>
                <div className="flex size-10 items-center justify-center rounded-xl border border-border/60 bg-muted/40 text-muted-foreground/80">
                  <FileCode2Icon aria-hidden="true" className="size-5" />
                </div>
                <p className="text-xs text-muted-foreground">{gt`Open a file to start editing.`}</p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => props.onShowNavigator("files", "")}
                >
                  <T>Files</T>
                </Button>
              </>
            ) : (
              <span className="text-xs">{gt`Loading file…`}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
