import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ReaderLocation } from "@t3tools/contracts/editorWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { FolderTreeIcon, SearchIcon, XIcon } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import FileBrowserPanel, { type FileBrowserEntryChange } from "~/components/files/FileBrowserPanel";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useFileContextMenu } from "~/fileContextMenu";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useResizableWidth } from "~/hooks/useResizableWidth";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn, isMacPlatform } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import {
  effectiveShortcutsForCommand,
  selectionSurfaceShortcutContext,
  shortcutLabelForCommand,
} from "~/keybindings";
import { SelectionQuoteContext } from "~/lib/selectionQuote";
import { useEnvironmentScope } from "~/state/session";
import { readProjects } from "~/state/entities";
import { workspaceSaveCount } from "~/state/workspaceSaves";
import { EditorFrame, type EditorFrameHandle } from "./EditorFrame";
import { EditorBlame } from "./EditorBlame";
import { EditorReferences, type EditorSymbolResults } from "./EditorReferences";
import { EditorSearch } from "./EditorSearch";
import { EditorBreadcrumbBar, EditorToolbar } from "./EditorToolbar";
import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import {
  isEditorPath,
  searchLocation,
  symbolLocation,
  type EditorLocation,
} from "./editorLocation";
import { type EditorPreferences, useEditorPreferences } from "./editorPreferences";
import {
  editorTabKey,
  editorWorkspaceKey,
  EditorWorkspace,
  emptyEditorWorkspace,
  getEditorTrail,
  rememberEditorView,
  forgetEditorView,
  reconcileEditorPath,
  pushEditorHistory,
  moveEditorHistory,
  useEditorOpenRequest,
} from "./editorWorkspace";
import { workspaceFileSaves } from "~/components/files/workspaceFileDisk";
import { workspaceFileSaveKey } from "~/components/files/workspaceFileSaves";
import { confirmWorkspaceFileClose } from "~/components/files/workspaceFileClose";

interface EditorPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly projectId?: ProjectId;
  readonly projectName?: string;
  readonly active: boolean;
  readonly workspaceMutationId?: string | null;
}

export function EditorPanel(props: EditorPanelProps) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(props.threadRef.environmentId));
  const capabilities = config?.environment.capabilities;
  if (capabilities?.editorTools ?? capabilities?.editorPlugins) {
    const workspaceKey = editorWorkspaceKey(props.threadRef, props.cwd);
    return <EditorWorkspacePanel key={workspaceKey} {...props} workspaceKey={workspaceKey} />;
  }
  return (
    <div className="flex flex-1 items-center justify-center p-4 text-center text-sm text-muted-foreground">
      <p role="status">
        {config === null ? gt`Loading Editor…` : gt`Update the host to use Editor.`}
      </p>
    </div>
  );
}

function EditorWorkspacePanel(
  props: EditorPanelProps & {
    readonly workspaceKey: string;
  },
) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const selectionContext = use(SelectionQuoteContext);
  const quoteShortcutContext = selectionSurfaceShortcutContext(
    selectionContext?.shortcutState,
    "editor",
    true,
  );
  const quoteShortcuts = effectiveShortcutsForCommand(keybindings, "composer.addSelection", {
    context: quoteShortcutContext,
  });
  const quoteShortcutLabel = shortcutLabelForCommand(keybindings, "composer.addSelection", {
    context: quoteShortcutContext,
  });
  const appearance = useRenderedAppearance();
  const navigate = useNavigate();
  const openNewThread = useNewThreadHandler();
  const [workspace, storeWorkspace] = useLocalStorage(
    `code-editor:${props.workspaceKey}`,
    emptyEditorWorkspace,
    EditorWorkspace,
  );
  const [preferences, storePreferences] = useEditorPreferences();
  const [symbolResults, setSymbolResults] = useState<EditorSymbolResults | null>(null);
  const [referencesVisible, setReferencesVisible] = useState(false);
  const [comparison, setComparison] = useState({ active: false, available: false });
  const [engineReady, setEngineReady] = useState(false);
  const [reveal, setReveal] = useState<{ path: string; id: number } | null>(null);
  const [cursor, setCursor] = useState<{ path: string; line: number; column: number } | null>(null);
  const selected = workspace.tabs.find((tab) => editorTabKey(tab) === workspace.selected) ?? null;
  const trail = getEditorTrail(props.workspaceKey);
  const [opening, setOpening] = useState<{
    readonly location: EditorLocation;
    readonly id: number;
    readonly focus: boolean;
  } | null>(null);
  const selectedKey = selected ? editorTabKey(selected) : null;
  const location: EditorLocation | null =
    opening && editorTabKey(opening.location) === selectedKey
      ? opening.location
      : selectedKey
        ? (trail.views.get(selectedKey) ?? selected)
        : null;
  const frame = useRef<EditorFrameHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const navigator = useRef<HTMLElement>(null);
  const navigatorWidth = useResizableWidth({
    storageKey: "kode:code-editor:navigator-width",
    defaultWidth: 292,
    minWidth: 180,
    maxWidth: 460,
    edge: "left",
  });
  const setNavigatorRef = useStableCallback((node: HTMLElement | null) => {
    navigator.current = node;
    const cleanup = navigatorWidth.handlers.ref(node);
    return () => {
      cleanup?.();
      navigator.current = null;
    };
  });
  const environmentId = props.threadRef.environmentId;
  const appliedAutoSave = useRef(preferences.autoSave);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update pending editor saves when preferences change from any mounted editor or Settings; never flush restored drafts on mount
  useEffect(() => {
    if (appliedAutoSave.current === preferences.autoSave) return;
    appliedAutoSave.current = preferences.autoSave;
    for (const tab of workspace.tabs) {
      if (!tab.revision)
        workspaceFileSaves.setAutoSave(
          { environmentId, cwd: props.cwd, relativePath: tab.path },
          preferences.autoSave,
        );
    }
  }, [preferences.autoSave, workspace.tabs, environmentId, props.cwd]);
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const hostFileMenu = useFileContextMenu(environmentId);
  const pendingPaths = useStore(
    workspaceFileSaves.store,
    useShallow((entries) =>
      workspace.tabs
        .filter(
          (tab) =>
            !tab.revision &&
            entries.get(
              workspaceFileSaveKey({
                environmentId,
                cwd: props.cwd,
                relativePath: tab.path,
              }),
            )?.draft != null,
        )
        .map((tab) => tab.path),
    ),
  );
  const saveStatus = useStore(workspaceFileSaves.store, (entries) =>
    location && !location.revision
      ? entries.get(
          workspaceFileSaveKey({ environmentId, cwd: props.cwd, relativePath: location.path }),
        )?.status
      : undefined,
  );
  const externalRequest = useEditorOpenRequest(
    (state) => state.requests[props.workspaceKey] ?? null,
  );

  const updateWorkspace = (patch: Partial<EditorWorkspace>) =>
    storeWorkspace((current) => {
      const next = { ...current, ...patch };
      if (
        next.search !== current.search ||
        next.caseSensitive !== current.caseSensitive ||
        next.wholeWord !== current.wholeWord ||
        next.useRegex !== current.useRegex
      )
        next.searchView = null;
      return next;
    });

  const open = (target: EditorLocation, focus = true) => {
    if (!isEditorPath(target.path)) return;
    const key = editorTabKey(target);
    const next = target.viewport ? target : (trail.views.get(key) ?? target);
    storeWorkspace((current) => {
      if (current.tabs.some((tab) => editorTabKey(tab) === key)) {
        return { ...current, selected: key };
      }
      const tabs = [
        ...current.tabs,
        { path: target.path, ...(target.revision ? { revision: target.revision } : {}) },
      ];
      const drafts = workspaceFileSaves.store.getState();
      while (tabs.length > 24) {
        const index = tabs.findIndex(
          (tab) =>
            editorTabKey(tab) !== key &&
            (tab.revision ||
              drafts.get(
                workspaceFileSaveKey({ environmentId, cwd: props.cwd, relativePath: tab.path }),
              )?.draft == null),
        );
        if (index < 0) break;
        tabs.splice(index, 1);
      }
      return { ...current, tabs, selected: key };
    });
    setOpening((current) => ({ location: next, id: (current?.id ?? 0) + 1, focus }));
    setReveal(null);
  };
  const openExternal = useStableCallback((target: EditorLocation) => open(target));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the host's file-open request for this workspace
  useEffect(() => {
    if (!props.active || externalRequest === null) return;
    useEditorOpenRequest.setState((state) => {
      const requests = { ...state.requests };
      delete requests[props.workspaceKey];
      return { requests };
    });
    if (Date.now() <= externalRequest.expiresAt) {
      openExternal(externalRequest.location);
    }
  }, [props.active, props.workspaceKey, externalRequest, openExternal]);

  const locationNow = () =>
    selectedKey === null ? null : (trail.views.get(selectedKey) ?? location);
  const jump = (source: EditorLocation | null, target: EditorLocation, focus = true) => {
    if (source) pushEditorHistory(props.workspaceKey, source);
    open(target, focus);
  };
  const move = (direction: "back" | "forward") => {
    const next = moveEditorHistory(props.workspaceKey, direction, locationNow());
    if (next) open(next);
  };
  const finishClose = useStableCallback((tab: (typeof workspace.tabs)[number]) => {
    const key = editorTabKey(tab);
    const index = workspace.tabs.findIndex((item) => editorTabKey(item) === key);
    if (index < 0) return;
    const tabs = workspace.tabs.filter((item) => editorTabKey(item) !== key);
    forgetEditorView(props.workspaceKey, key);
    if (workspace.selected !== key) {
      updateWorkspace({ tabs });
      return;
    }
    frame.current?.closeDocument(tab.path);
    const next = tabs[index] ?? tabs.at(-1);
    updateWorkspace({
      tabs,
      selected: next ? editorTabKey(next) : null,
      ...(next ? {} : { mode: "files" as const }),
    });
    if (next) open(next);
  });
  const close = useStableCallback(async (tab: (typeof workspace.tabs)[number]) => {
    if (frame.current && !(await frame.current.syncEdits())) return;
    const target = { environmentId, cwd: props.cwd, relativePath: tab.path };
    if (
      tab.revision ||
      workspaceFileSaves.store.getState().get(workspaceFileSaveKey(target))?.draft == null
    ) {
      finishClose(tab);
      return;
    }
    if (selectedKey !== editorTabKey(tab)) open(tab);
    if (await confirmWorkspaceFileClose([target])) finishClose(tab);
  });
  const showNavigator = (mode: "files" | "search", query?: string) => {
    const canHide =
      !referencesVisible && workspace.mode === mode && location !== null && query === undefined;
    setReferencesVisible(false);
    setReveal(null);
    updateWorkspace({
      mode: canHide ? "none" : mode,
      ...(mode === "search" && query ? { search: query } : {}),
    });
    if (!canHide) {
      requestAnimationFrame(() => {
        if (mode === "search") {
          searchInput.current?.focus();
          searchInput.current?.select();
        } else
          navigator.current
            ?.querySelector<HTMLInputElement>("[data-workspace-focus-default]")
            ?.focus();
      });
    }
  };
  const dismissNavigator = () => {
    if (referencesVisible) setReferencesVisible(false);
    else if (workspace.mode !== "none") updateWorkspace({ mode: "none" });
    else return;
    frame.current?.focus();
  };
  const toggleNavigator = () => {
    if (referencesVisible || workspace.mode !== "none") dismissNavigator();
    else showNavigator("files");
  };
  const openNewChatWithQuote = async (prompt: string) => {
    if (!props.projectId) return false;
    const project = readProjects().find(
      (item) => item.environmentId === environmentId && item.id === props.projectId,
    );
    if (!project) return false;
    const worktreePath = project.workspaceRoot === props.cwd ? null : props.cwd;
    const result = await openNewThread(scopeProjectRef(environmentId, props.projectId), {
      envMode: worktreePath ? "worktree" : "local",
      worktreePath,
      prompt,
    }).catch(() => null);
    return result !== null;
  };

  const localLocation = (target: EditorLocation) => jump(locationNow(), target);
  const view = (position: EditorLocation) => {
    rememberEditorView(props.workspaceKey, position);
    const viewport = position.viewport;
    if (viewport) {
      setCursor((previous) =>
        previous?.path === position.path &&
        previous.line === viewport.line &&
        previous.column === viewport.column
          ? previous
          : { path: position.path, line: viewport.line, column: viewport.column },
      );
    }
  };
  const revealPath = (path: string) => {
    setReferencesVisible(false);
    updateWorkspace({ mode: "files" });
    setReveal((previous) => ({ path, id: (previous?.id ?? 0) + 1 }));
  };
  const showResults = (results: EditorSymbolResults) => {
    setSymbolResults(results);
    if (results.pending) setReferencesVisible(true);
  };
  const openResult = (result: ReaderLocation) => {
    localLocation(symbolLocation(result, symbolResults?.source.revision));
  };
  const handleEntryChange = useStableCallback((change: FileBrowserEntryChange) => {
    const count = workspaceSaveCount(environmentId, props.cwd);
    appAtomRegistry.set(count, appAtomRegistry.get(count) + 1);
    if (change.operation === "create-file") {
      localLocation({ path: change.path });
      return;
    }
    if (
      change.operation !== "delete" &&
      change.operation !== "rename" &&
      change.operation !== "move"
    )
      return;
    const remap = (position: EditorLocation) =>
      reconcileEditorPath(position, change.path, change.targetPath);
    for (const [key, position] of Array.from(trail.views)) {
      const next = remap(position);
      if (next === position) continue;
      trail.views.delete(key);
      if (next) trail.views.set(editorTabKey(next), next);
    }
    for (const history of [trail.back, trail.forward]) {
      history.splice(0, history.length, ...history.map(remap).filter((entry) => entry !== null));
    }
    storeWorkspace((current) => {
      const selectedTab = current.tabs.find((tab) => editorTabKey(tab) === current.selected);
      const nextSelected = selectedTab ? remap(selectedTab) : null;
      const tabs = new Map<string, (typeof current.tabs)[number]>();
      for (const tab of current.tabs) {
        const next = remap(tab);
        if (next) tabs.set(editorTabKey(next), next);
      }
      return {
        ...current,
        tabs: [...tabs.values()],
        selected: nextSelected ? editorTabKey(nextSelected) : ([...tabs.keys()].at(-1) ?? null),
      };
    });
    setOpening((current) => {
      if (!current) return null;
      const next = remap(current.location);
      return next === current.location
        ? current
        : next
          ? { ...current, location: next, id: current.id + 1 }
          : null;
    });
    setReveal(null);
  });
  const updateComparison = (active: boolean, available: boolean) => {
    setComparison((state) =>
      state.active === active && state.available === available ? state : { active, available },
    );
  };
  const dirty = Boolean(location && !location.revision && pendingPaths.includes(location.path));
  const allowPathMutation = (path: string) => {
    for (const [key, state] of workspaceFileSaves.store.getState()) {
      if (state.draft === null) continue;
      const [host, root, file] = JSON.parse(key) as [string, string, string];
      if (
        host === environmentId &&
        root === props.cwd &&
        (file === path || file.startsWith(path + "/"))
      ) {
        toastManager.add({
          type: "info",
          title: gt`Save or discard the affected editor drafts first.`,
        });
        return false;
      }
    }
    return true;
  };
  const changePreference = (key: keyof EditorPreferences, checked: boolean) => {
    storePreferences((current) => ({ ...current, [key]: checked }));
  };
  const editable = canWrite;
  const canSave = editable && dirty && saveStatus !== "saving";
  const fileTarget = location
    ? { environmentId, filePath: location.path, workspaceRoot: props.cwd }
    : null;
  const copyPath = async () => {
    if (!location) return;
    const copied = await writeTextToClipboard(location.path).catch(() => false);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Copied relative path` : gt`Unable to copy path`,
    });
  };
  const navigatorMode = referencesVisible && symbolResults ? "references" : workspace.mode;
  const currentCursor =
    cursor && cursor.path === location?.path ? cursor : (location?.viewport ?? null);

  return (
    <div
      data-code-editor-workspace
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (
          event.key === "Escape" &&
          event.target instanceof Node &&
          navigator.current?.contains(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) dismissNavigator();
          return;
        }
        const mod = isMacPlatform(window.navigator.platform) ? event.metaKey : event.ctrlKey;
        if (mod && event.code === "KeyW" && !event.altKey && !event.shiftKey && selected) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void close(selected);
          return;
        }
      }}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <EditorToolbar
        location={location}
        projectName={props.projectName ?? props.cwd}
        tabs={workspace.tabs}
        selectedKey={selectedKey}
        pendingPaths={pendingPaths}
        appearance={appearance}
        canGoBack={trail.back.length > 0}
        canGoForward={trail.forward.length > 0}
        canSave={canSave}
        canDiscard={canSave}
        canCompare={comparison.available && engineReady}
        comparing={comparison.active}
        canFormat={engineReady && editable}
        canUseLanguageTools
        canConfigureEditor={engineReady}
        revealLabel={hostFileMenu.capabilities.revealLabel}
        filesVisible={navigatorMode === "files"}
        searchVisible={navigatorMode === "search"}
        hasResults={symbolResults !== null}
        referencesVisible={navigatorMode === "references"}
        preferences={preferences}
        onSelectTab={(tab) => open(tab, false)}
        onCloseTab={(tab) => void close(tab)}
        onReferences={() => {
          if (referencesVisible) dismissNavigator();
          else setReferencesVisible(true);
        }}
        onHistory={move}
        onToggleSidebar={toggleNavigator}
        onSearch={() => showNavigator("search")}
        onSave={() => frame.current?.save()}
        quoteShortcut={quoteShortcutLabel}
        onQuote={() => frame.current?.quote()}
        onDiscard={() => frame.current?.discard()}
        onRevealInFileManager={() => {
          if (fileTarget) void hostFileMenu.activate("reveal-in-folder", fileTarget);
        }}
        onCopyPath={() => void copyPath()}
        onLanguageServers={() =>
          void navigate({
            to: "/settings/editor",
            hash: "language-servers",
            search: { machine: environmentId },
            hashScrollIntoView: false,
          })
        }
        onCompare={() =>
          frame.current?.action(comparison.active ? "source" : "diff", { focus: false })
        }
        onPreferences={changePreference}
      />
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {(location || navigatorMode === "none") && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {location && (
              <EditorBreadcrumbBar
                location={location}
                dirty={dirty}
                canSave={canSave}
                onRevealPath={revealPath}
                onSave={() => frame.current?.save()}
              />
            )}
            <EditorFrame
              ref={frame}
              environmentId={environmentId}
              cwd={props.cwd}
              location={location}
              requestId={opening?.id ?? 0}
              active={props.active}
              focusOnOpen={opening?.focus ?? true}
              activePaths={workspace.tabs.filter((tab) => !tab.revision).map((tab) => tab.path)}
              workspaceMutationId={props.workspaceMutationId ?? null}
              preferences={preferences}
              quoteShortcuts={quoteShortcuts}
              onView={view}
              onJump={jump}
              onHistory={move}
              onShowNavigator={showNavigator}
              onDismissNavigator={dismissNavigator}
              onCloseFile={() => {
                if (selected) void close(selected);
              }}
              onQuoteNew={openNewChatWithQuote}
              onResults={showResults}
              onComparison={updateComparison}
              onReady={() => setEngineReady(true)}
            />
            {location && (
              <div className="flex h-6 min-w-0 shrink-0 items-center gap-3 border-t border-border/40 bg-background px-3 text-2xs text-muted-foreground/80">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {props.active && preferences.gitBlame && currentCursor && (
                    <EditorBlame
                      key={editorTabKey(location)}
                      environmentId={environmentId}
                      cwd={props.cwd}
                      location={location}
                      line={currentCursor.line}
                      dirty={dirty}
                      workspaceMutationId={props.workspaceMutationId ?? null}
                    />
                  )}
                </div>
                {currentCursor && (
                  <span className="shrink-0 tabular-nums">
                    {gt`Ln ${{ line: currentCursor.line }}, Col ${{ column: currentCursor.column }}`}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
        {navigatorMode !== "none" && (
          <aside
            ref={setNavigatorRef}
            className={cn(
              "relative flex min-h-0 min-w-0 shrink-0 flex-col",
              location
                ? "w-[var(--resizable-width)] basis-[var(--resizable-width)] border-s border-border/50 bg-sidebar/40"
                : "w-full flex-1 border-s-0 bg-background",
            )}
            style={
              location
                ? ({
                    maxWidth: "clamp(180px, calc(100% - 256px), 460px)",
                    "--resizable-width": `${navigatorWidth.width}px`,
                  } as CSSProperties)
                : undefined
            }
            aria-label={gt`Editor sidebar`}
          >
            {location && (
              <RightPanelResizeHandle
                handlers={navigatorWidth.handlers}
                label={gt`Editor sidebar`}
                tabIndex={0}
                aria-valuenow={navigatorWidth.width}
                aria-valuemin={180}
                aria-valuemax={460}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    navigatorWidth.setWidth(
                      navigatorWidth.width + (event.key === "ArrowLeft" ? 16 : -16),
                    );
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    navigatorWidth.setWidth(180);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    navigatorWidth.setWidth(460);
                  }
                }}
              />
            )}
            {navigatorMode !== "references" && (
              <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/40 px-2">
                <div className="flex min-w-0 flex-1 items-center gap-0.5">
                  <button
                    type="button"
                    aria-pressed={navigatorMode === "files"}
                    className={cn(
                      "flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      navigatorMode === "files"
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                    onClick={() => {
                      if (navigatorMode !== "files") showNavigator("files", "");
                    }}
                  >
                    <FolderTreeIcon aria-hidden="true" className="size-3 shrink-0" />
                    <span className="truncate">{gt`Files`}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={navigatorMode === "search"}
                    className={cn(
                      "flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      navigatorMode === "search"
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                    onClick={() => {
                      if (navigatorMode !== "search") showNavigator("search", "");
                    }}
                  >
                    <SearchIcon aria-hidden="true" className="size-3 shrink-0" />
                    <span className="truncate">{gt`Search`}</span>
                  </button>
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close editor sidebar`}
                  title={gt`Close editor sidebar`}
                  onClick={dismissNavigator}
                >
                  <XIcon />
                </Button>
              </div>
            )}
            {navigatorMode === "references" && symbolResults ? (
              <EditorReferences
                results={symbolResults}
                environmentId={environmentId}
                cwd={props.cwd}
                current={location}
                onRefresh={() => frame.current?.refreshResults(symbolResults)}
                onClose={dismissNavigator}
                onOpen={openResult}
              />
            ) : navigatorMode === "files" ? (
              <FileBrowserPanel
                environmentId={environmentId}
                cwd={props.cwd}
                projectName={props.projectName ?? props.cwd}
                selectedPath={reveal?.path ?? selected?.path ?? null}
                selectedPathRevealId={(opening?.id ?? 0) + (reveal?.id ?? 0)}
                onOpenFile={(path) => localLocation({ path })}
                workspaceMutationId={props.workspaceMutationId ?? null}
                cursorContextMenu
                {...(canWrite
                  ? { onEntryChange: handleEntryChange, canChangeEntry: allowPathMutation }
                  : {})}
              />
            ) : (
              <EditorSearch
                inputRef={searchInput}
                environmentId={environmentId}
                cwd={props.cwd}
                workspace={workspace}
                pathname={location?.path}
                line={currentCursor?.line}
                onChange={updateWorkspace}
                onOpen={(match) => jump(locationNow(), searchLocation(match), false)}
              />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
