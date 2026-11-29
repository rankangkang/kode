import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  AuthFilesystemWriteScope,
  type EditorPluginPackage,
  type ProjectId,
  type ReaderLocation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { FolderTreeIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import FileBrowserPanel, { type FileBrowserEntryChange } from "~/components/files/FileBrowserPanel";
import { Button } from "~/components/ui/button";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useFileContextMenu } from "~/fileContextMenu";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useResizableWidth } from "~/hooks/useResizableWidth";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn, isMacPlatform } from "~/lib/utils";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "~/rightPanelLayout";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { readProjects } from "~/state/entities";
import { workspaceSaveCount } from "~/state/workspaceSaves";
import { EditorFrame, type EditorFrameHandle } from "./EditorFrame";
import { EditorBlame } from "./EditorBlame";
import { EditorReferences, type EditorSymbolResults } from "./EditorReferences";
import { EditorSearch } from "./EditorSearch";
import { EditorToolbar } from "./EditorToolbar";
import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import {
  isEditorPath,
  searchLocation,
  symbolLocation,
  type EditorLocation,
} from "./editorLocation";
import { EditorPreferences, defaultEditorPreferences } from "./editorPreferences";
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
import { editorSaves } from "./editorDisk";
import { editorSaveKey } from "./editorSaves";
import { useReaderPreference } from "./readerPreference";

interface CodeEditorPanelProps {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly projectId?: ProjectId;
  readonly projectName?: string;
  readonly active: boolean;
  readonly workspaceMutationId?: string | null;
}

export function CodeEditorPanel(props: CodeEditorPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = props.threadRef;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [preferred] = useReaderPreference(environmentId);
  const available = config?.environment.capabilities.editorPlugins === true;
  const plugins = useEnvironmentQuery(
    available ? serverEnvironment.editorPlugins({ environmentId, input: {} }) : null,
    messages,
  );
  const manifest = plugins.data?.find((plugin) => plugin.id === preferred);
  const pkg = useEnvironmentQuery(
    manifest
      ? serverEnvironment.editorPluginPackage({ environmentId, input: { id: manifest.id } })
      : null,
    messages,
  );
  if (pkg.data && manifest && pkg.data.manifest.version === manifest.version) {
    const workspaceKey = editorWorkspaceKey(props.threadRef, props.cwd);
    return (
      <EditorWorkspacePanel
        key={`${workspaceKey}:${manifest.id}:${manifest.version}`}
        {...props}
        pkg={pkg.data}
        workspaceKey={workspaceKey}
      />
    );
  }
  const loading =
    config === null ||
    (plugins.data === null && plugins.isPending) ||
    (manifest !== undefined && pkg.isPending);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
      <p role="status">
        {pkg.error ??
          plugins.error ??
          (loading
            ? gt("Loading editor plugins…")
            : available
              ? gt("Install and enable a plugin to open Code Editor.")
              : gt("This environment does not support Code Editor plugins."))}
      </p>
      {available && !loading && (
        <Button
          variant="outline"
          size="sm"
          render={<Link to="/settings/maintenance" hash="code-editor-plugins" />}
        >
          <T>Manage editor plugins</T>
        </Button>
      )}
    </div>
  );
}

function EditorWorkspacePanel(
  props: CodeEditorPanelProps & {
    readonly pkg: EditorPluginPackage;
    readonly workspaceKey: string;
  },
) {
  const gt = useGT();
  const appearance = useRenderedAppearance();
  const openNewThread = useNewThreadHandler();
  const [workspace, storeWorkspace] = useLocalStorage(
    `code-editor:${props.workspaceKey}`,
    emptyEditorWorkspace,
    EditorWorkspace,
  );
  const [preferences, storePreferences] = useLocalStorage(
    "kode:code-editor:preferences:v1",
    defaultEditorPreferences,
    EditorPreferences,
  );
  const [symbolResults, setSymbolResults] = useState<EditorSymbolResults | null>(null);
  const [referencesVisible, setReferencesVisible] = useState(false);
  const [comparison, setComparison] = useState({ active: false, available: false });
  const [pluginFeatures, setPluginFeatures] = useState(false);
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
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const hostFileMenu = useFileContextMenu(environmentId);
  const pendingPaths = useStore(
    editorSaves.store,
    useShallow((entries) =>
      workspace.tabs
        .filter(
          (tab) =>
            !tab.revision &&
            entries.get(
              editorSaveKey({
                environmentId,
                cwd: props.cwd,
                relativePath: tab.path,
              }),
            )?.draft != null,
        )
        .map((tab) => tab.path),
    ),
  );
  const saveStatus = useStore(editorSaves.store, (entries) =>
    location && !location.revision
      ? entries.get(editorSaveKey({ environmentId, cwd: props.cwd, relativePath: location.path }))
          ?.status
      : undefined,
  );
  const externalRequest = useEditorOpenRequest((state) => state.request);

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
    storeWorkspace((current) => ({
      ...current,
      tabs: current.tabs.some((tab) => editorTabKey(tab) === key)
        ? current.tabs
        : [
            ...current.tabs,
            { path: target.path, ...(target.revision ? { revision: target.revision } : {}) },
          ].slice(-24),
      selected: key,
    }));
    setOpening((current) => ({ location: next, id: (current?.id ?? 0) + 1, focus }));
    setReveal(null);
  };
  const openExternal = useStableCallback((target: EditorLocation) => open(target));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the host's file-open request for this workspace
  useEffect(() => {
    if (!props.active || externalRequest?.key !== props.workspaceKey) return;
    useEditorOpenRequest.setState({ request: null });
    openExternal(externalRequest.location);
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
  const close = (tab: (typeof workspace.tabs)[number]) => {
    const key = editorTabKey(tab);
    const index = workspace.tabs.findIndex((item) => editorTabKey(item) === key);
    const tabs = workspace.tabs.filter((item) => editorTabKey(item) !== key);
    forgetEditorView(props.workspaceKey, key);
    if (workspace.selected !== key) {
      updateWorkspace({ tabs });
      return;
    }
    const next = tabs[index] ?? tabs.at(-1);
    updateWorkspace({
      tabs,
      selected: next ? editorTabKey(next) : null,
      ...(next ? {} : { mode: "files" as const }),
    });
    if (next) open(next);
  };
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
  const quoteDone = () => {
    const panel = useRightPanelStore.getState();
    if (selectThreadRightPanelState(panel.byThreadKey, props.threadRef).maximized) {
      panel.setMaximized(props.threadRef, false);
    }
    if (window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches) {
      panel.close(props.threadRef);
    }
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
    for (const [key, state] of editorSaves.store.getState()) {
      if (state.draft === null) continue;
      const [host, root, file] = JSON.parse(key) as [string, string, string];
      if (
        host === environmentId &&
        root === props.cwd &&
        (file === path || file.startsWith(path + "/"))
      ) {
        toastManager.add({
          type: "info",
          title: gt("Save or discard the affected editor drafts first."),
        });
        return false;
      }
    }
    return true;
  };
  const changePreference = (key: keyof EditorPreferences, checked: boolean) => {
    if (key === "autoSave") {
      for (const tab of workspace.tabs) {
        if (!tab.revision)
          editorSaves.setAutoSave(
            { environmentId, cwd: props.cwd, relativePath: tab.path },
            checked,
          );
      }
    }
    storePreferences((current) => ({ ...current, [key]: checked }));
  };
  const editable = canWrite && props.pkg.manifest.capabilities.includes("document.edit");
  const canSave = editable && dirty && saveStatus !== "saving";
  const fileTarget = location
    ? { environmentId, filePath: location.path, workspaceRoot: props.cwd }
    : null;
  const copyPath = async () => {
    if (!location) return;
    const copied = await writeTextToClipboard(location.path).catch(() => false);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt("Copied relative path") : gt("Unable to copy path"),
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
        if (
          event.repeat ||
          !location ||
          !mod ||
          event.altKey ||
          event.shiftKey ||
          event.code !== "KeyL" ||
          (event.target instanceof HTMLElement &&
            event.target.closest("input,textarea,[contenteditable],iframe"))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        frame.current?.quote();
      }}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <EditorToolbar
        location={location}
        projectName={props.projectName ?? props.cwd}
        canGoBack={trail.back.length > 0}
        canGoForward={trail.forward.length > 0}
        dirty={dirty}
        canSave={canSave}
        canDiscard={canSave}
        canCompare={comparison.available && pluginFeatures}
        comparing={comparison.active}
        canFormat={pluginFeatures && editable}
        canUseLanguageTools={props.pkg.manifest.capabilities.includes("language.query")}
        canConfigureEditor={pluginFeatures}
        revealLabel={hostFileMenu.capabilities.revealLabel}
        filesVisible={navigatorMode === "files"}
        searchVisible={navigatorMode === "search"}
        hasResults={symbolResults !== null}
        referencesVisible={navigatorMode === "references"}
        singleFile={workspace.tabs.length === 1}
        preferences={preferences}
        onReferences={() => {
          if (referencesVisible) dismissNavigator();
          else setReferencesVisible(true);
        }}
        onHistory={move}
        onToggleSidebar={toggleNavigator}
        onSearch={() => showNavigator("search")}
        onRevealPath={revealPath}
        onSave={() => frame.current?.save()}
        onQuote={() => frame.current?.quote()}
        onDiscard={() => frame.current?.discard()}
        onRevealInFileManager={() => {
          if (fileTarget) void hostFileMenu.activate("reveal-in-folder", fileTarget);
        }}
        onCopyPath={() => void copyPath()}
        onCloseFile={() => {
          if (selected) close(selected);
        }}
        onCompare={() =>
          frame.current?.action(comparison.active ? "source" : "diff", { focus: false })
        }
        onPreferences={changePreference}
      />
      {workspace.tabs.length > 1 && (
        <div
          className="flex min-h-8 min-w-0 shrink-0 items-stretch overflow-x-auto border-b bg-muted/16"
          aria-label={gt("Open files")}
        >
          {workspace.tabs.map((tab) => {
            const key = editorTabKey(tab);
            const name = tab.path.split("/").at(-1) ?? tab.path;
            const pending = pendingPaths.includes(tab.path) && !tab.revision;
            return (
              <div
                key={key}
                className="group/tab flex max-w-56 shrink-0 items-center gap-0.5 border-b-2 border-e border-b-transparent border-e-border/65 px-1.5 text-muted-foreground data-[active=true]:border-b-primary data-[active=true]:bg-background data-[active=true]:text-foreground"
                data-active={key === selectedKey}
              >
                <Button
                  size="compact"
                  variant="ghost"
                  aria-pressed={key === selectedKey}
                  title={tab.path}
                  onClick={() => open(tab, false)}
                >
                  <PierreEntryIcon pathValue={tab.path} theme={appearance} kind="file" />
                  <span className="min-w-0 max-w-40 truncate">
                    {name}
                    {tab.revision ? " @ " + tab.revision.slice(0, 7) : null}
                  </span>
                </Button>
                <PanelTabCloseButton
                  label={gt("Close {file}", { file: name })}
                  onClick={() => close(tab)}
                >
                  {pending ? (
                    <span
                      aria-label={gt("Unsaved changes")}
                      className="size-1.5 rounded-full bg-primary"
                    />
                  ) : (
                    <XIcon aria-hidden="true" className="size-3 text-muted-foreground/70" />
                  )}
                </PanelTabCloseButton>
              </div>
            );
          })}
        </div>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {(location || navigatorMode === "none") && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <EditorFrame
              ref={frame}
              environmentId={environmentId}
              cwd={props.cwd}
              pkg={props.pkg}
              location={location}
              requestId={opening?.id ?? 0}
              active={props.active}
              focusOnOpen={opening?.focus ?? true}
              activePaths={workspace.tabs.filter((tab) => !tab.revision).map((tab) => tab.path)}
              workspaceMutationId={props.workspaceMutationId ?? null}
              preferences={preferences}
              onView={view}
              onJump={jump}
              onHistory={move}
              onShowNavigator={showNavigator}
              onDismissNavigator={dismissNavigator}
              onQuote={quoteDone}
              onQuoteNew={openNewChatWithQuote}
              onResults={showResults}
              onComparison={updateComparison}
              onFeatures={setPluginFeatures}
            />
          </div>
        )}
        {navigatorMode !== "none" && (
          <aside
            ref={setNavigatorRef}
            className={cn(
              "relative flex min-h-0 min-w-0 shrink-0 flex-col border-s bg-background",
              location
                ? "w-[var(--resizable-width)] basis-[var(--resizable-width)]"
                : "w-full flex-1 border-s-0",
            )}
            style={
              location
                ? ({
                    maxWidth: "clamp(180px, calc(100% - 256px), 460px)",
                    "--resizable-width": `${navigatorWidth.width}px`,
                  } as CSSProperties)
                : undefined
            }
            aria-label={gt("Editor sidebar")}
          >
            {location && (
              <RightPanelResizeHandle
                handlers={navigatorWidth.handlers}
                label={gt("Editor sidebar")}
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
              <div className="flex h-8 shrink-0 items-center gap-2 border-b bg-muted/20 ps-2.5 pe-1">
                {navigatorMode === "files" ? (
                  <FolderTreeIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <SearchIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  {navigatorMode === "files"
                    ? (props.projectName ?? props.cwd)
                    : gt("Project search")}
                </span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Close editor sidebar")}
                  title={gt("Close editor sidebar")}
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
      {location && (
        <div className="flex h-7 min-w-0 shrink-0 items-center gap-2 border-t bg-muted/24 px-2.5 text-xs text-muted-foreground">
          {location.revision && (
            <SharedTooltipTrigger
              render={<span className="shrink-0 rounded-sm bg-muted px-1.5 font-mono" />}
              label={location.revision}
            >
              {location.revision.slice(0, 7)}
            </SharedTooltipTrigger>
          )}
          <SharedTooltipTrigger
            render={<span className="min-w-0 flex-1 truncate font-mono" />}
            label={location.path}
          >
            {location.path}
          </SharedTooltipTrigger>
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
          {currentCursor && (
            <span className="shrink-0 tabular-nums">
              {gt("Ln {line}, Col {column}", {
                line: currentCursor.line,
                column: currentCursor.column,
              })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
