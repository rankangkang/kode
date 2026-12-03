import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  EllipsisIcon,
  GitCompareArrowsIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { PierreEntryIcon } from "~/components/chat/PierreEntryIcon";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import type { EditorLocation } from "./editorLocation";
import type { EditorPreferences } from "./editorPreferences";
import { editorTabKey, type EditorWorkspace } from "./editorWorkspace";

export type EditorTab = EditorWorkspace["tabs"][number];

interface EditorToolbarProps {
  readonly location: EditorLocation | null;
  readonly projectName: string;
  readonly tabs: ReadonlyArray<EditorTab>;
  readonly selectedKey: string | null;
  readonly pendingPaths: ReadonlyArray<string>;
  readonly appearance: "light" | "dark";
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly canSave: boolean;
  readonly canDiscard: boolean;
  readonly canCompare: boolean;
  readonly comparing: boolean;
  readonly canFormat: boolean;
  readonly canUseLanguageTools: boolean;
  readonly canConfigureEditor: boolean;
  readonly revealLabel: string | undefined;
  readonly filesVisible: boolean;
  readonly searchVisible: boolean;
  readonly hasResults: boolean;
  readonly referencesVisible: boolean;
  readonly preferences: EditorPreferences;
  readonly onSelectTab: (tab: EditorTab) => void;
  readonly onCloseTab: (tab: EditorTab) => void;
  readonly onHistory: (direction: "back" | "forward") => void;
  readonly onToggleSidebar: () => void;
  readonly onSearch: () => void;
  readonly onReferences: () => void;
  readonly onSave: () => void;
  readonly quoteShortcut: string | null;
  readonly onQuote: () => void;
  readonly onDiscard: () => void;
  readonly onRevealInFileManager: () => void;
  readonly onCopyPath: () => void;
  readonly onLanguageServers: () => void;
  readonly onCompare: () => void;
  readonly onPreferences: (key: keyof EditorPreferences, checked: boolean) => void;
}

export function EditorToolbar(props: EditorToolbarProps) {
  const gt = useGT();
  const modifier = /mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";
  const sidebarOpen = props.filesVisible || props.searchVisible || props.referencesVisible;
  const SidebarIcon = sidebarOpen ? PanelRightCloseIcon : PanelRightOpenIcon;
  const menuOptions = [
    { key: "lineNumbers", label: gt("Line numbers"), disabled: !props.canConfigureEditor },
    { key: "wordWrap", label: gt("Word wrap"), disabled: !props.canConfigureEditor },
    { key: "gitBlame", label: gt("Git blame"), disabled: false },
    { key: "autoSave", label: gt("Auto save"), disabled: false },
    { key: "formatOnSave", label: gt("Format on save"), disabled: !props.canFormat },
    { key: "tabCompletion", label: gt("Tab completion"), disabled: !props.canConfigureEditor },
  ] as const;

  return (
    <header className="flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-border/50 bg-sidebar/40 px-1.5">
      <div className="flex shrink-0 items-center">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Go back")}
          title={gt("Go back")}
          disabled={!props.canGoBack}
          onClick={() => props.onHistory("back")}
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Go forward")}
          title={gt("Go forward")}
          disabled={!props.canGoForward}
          onClick={() => props.onHistory("forward")}
        >
          <ArrowRightIcon />
        </Button>
      </div>
      {props.tabs.length > 0 ? (
        <div
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          aria-label={gt("Open files")}
        >
          {props.tabs.map((tab) => {
            const key = editorTabKey(tab);
            const active = key === props.selectedKey;
            const name = tab.path.split("/").at(-1) ?? tab.path;
            const pending = props.pendingPaths.includes(tab.path) && !tab.revision;
            return (
              <div
                key={key}
                data-active={active}
                className={cn(
                  "group/tab flex h-7 max-w-48 shrink-0 items-center gap-1 rounded-md ps-2 pe-1 text-xs transition-colors",
                  active
                    ? "bg-background text-foreground shadow-xs/10 ring-1 ring-border/50"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-pressed={active}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start focus-visible:outline-none"
                      onClick={() => props.onSelectTab(tab)}
                    />
                  }
                  label={tab.path}
                >
                  <PierreEntryIcon pathValue={tab.path} theme={props.appearance} kind="file" />
                  <span className={cn("min-w-0 truncate", active && "font-medium")}>
                    {name}
                    {tab.revision ? ` @ ${tab.revision.slice(0, 7)}` : null}
                  </span>
                </SharedTooltipTrigger>
                <span
                  className={cn(
                    "shrink-0 transition-opacity",
                    !active &&
                      !pending &&
                      "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100 pointer-coarse:opacity-100",
                  )}
                >
                  <PanelTabCloseButton
                    label={gt("Close {file}", { file: name })}
                    onClick={() => props.onCloseTab(tab)}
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
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <span className="min-w-0 flex-1 truncate px-1.5 text-xs font-medium text-muted-foreground">
          {props.projectName}
        </span>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-0.5 ps-1">
        {(props.canCompare || props.comparing) && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Diff view")}
            title={gt("Diff view")}
            aria-pressed={props.comparing}
            onClick={props.onCompare}
          >
            <GitCompareArrowsIcon />
          </Button>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Search project contents")}
          title={gt("Search project contents")}
          aria-pressed={props.searchVisible}
          onClick={props.onSearch}
        >
          <SearchIcon />
        </Button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Editor actions and preferences")}
                title={gt("Editor actions and preferences")}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem disabled={!props.canSave} onClick={props.onSave}>
              <T>Save file</T>
              <MenuShortcut>{modifier}S</MenuShortcut>
            </MenuItem>
            <MenuItem disabled={!props.canDiscard} onClick={props.onDiscard}>
              <T>Discard changes</T>
            </MenuItem>
            <MenuItem disabled={!props.location} onClick={props.onQuote}>
              <T>Add selection to chat</T>
              {props.quoteShortcut ? <MenuShortcut>{props.quoteShortcut}</MenuShortcut> : null}
            </MenuItem>
            <MenuSeparator />
            {props.revealLabel && (
              <MenuItem disabled={!props.location} onClick={props.onRevealInFileManager}>
                {props.revealLabel}
              </MenuItem>
            )}
            <MenuItem disabled={!props.location} onClick={props.onCopyPath}>
              <T>Copy relative path</T>
            </MenuItem>
            <MenuSeparator />
            <MenuCheckboxItem
              variant="switch"
              checked={props.comparing}
              disabled={!props.canCompare && !props.comparing}
              closeOnClick={false}
              onCheckedChange={props.onCompare}
            >
              <T>Diff view</T>
            </MenuCheckboxItem>
            <MenuCheckboxItem
              variant="switch"
              checked={props.preferences.languageTools}
              disabled={!props.canUseLanguageTools}
              closeOnClick={false}
              onCheckedChange={(checked) => props.onPreferences("languageTools", checked)}
            >
              <T>Language tools</T>
            </MenuCheckboxItem>
            <MenuItem onClick={props.onLanguageServers}>
              <T>Language servers…</T>
            </MenuItem>
            {props.hasResults && (
              <MenuItem onClick={props.onReferences}>
                <T>Symbol results</T>
              </MenuItem>
            )}
            <MenuSeparator />
            {menuOptions.map(({ key, label, disabled }) => (
              <MenuCheckboxItem
                key={key}
                variant="switch"
                checked={props.preferences[key]}
                disabled={disabled}
                closeOnClick={false}
                onCheckedChange={(checked) => props.onPreferences(key, checked)}
              >
                {label}
              </MenuCheckboxItem>
            ))}
          </MenuPopup>
        </Menu>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={sidebarOpen ? gt("Close editor sidebar") : gt("Open editor sidebar")}
          title={sidebarOpen ? gt("Close editor sidebar") : gt("Open editor sidebar")}
          aria-pressed={sidebarOpen}
          onClick={props.onToggleSidebar}
        >
          <SidebarIcon />
        </Button>
      </div>
    </header>
  );
}

interface EditorBreadcrumbBarProps {
  readonly location: EditorLocation;
  readonly dirty: boolean;
  readonly canSave: boolean;
  readonly onRevealPath: (path: string) => void;
  readonly onSave: () => void;
}

export function EditorBreadcrumbBar(props: EditorBreadcrumbBarProps) {
  const gt = useGT();
  const segments = props.location.path.split("/");
  const filename = segments.at(-1) ?? props.location.path;

  return (
    <div className="flex h-7 min-w-0 shrink-0 items-center gap-2 border-b border-border/30 bg-background px-3 text-2xs text-muted-foreground">
      <nav
        aria-label={gt("File path")}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden whitespace-nowrap"
      >
        {segments.slice(0, -1).map((segment, index, folders) => {
          const path = segments.slice(0, index + 1).join("/");
          const lastFolder = index === folders.length - 1;
          return (
            <span
              key={path}
              className={
                lastFolder
                  ? "hidden shrink-0 items-center @xs:flex"
                  : "hidden shrink-0 items-center @lg:flex"
              }
            >
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    className="cursor-pointer rounded-sm px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    onClick={() => props.onRevealPath(path)}
                  />
                }
                label={path}
              >
                {segment}
              </SharedTooltipTrigger>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground/50"
              />
            </span>
          );
        })}
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="min-w-0 cursor-pointer truncate rounded-sm px-1 py-0.5 font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onClick={() => props.onRevealPath(props.location.path)}
            />
          }
          label={props.location.path}
        >
          {filename}
        </SharedTooltipTrigger>
      </nav>
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {props.location.revision && (
          <SharedTooltipTrigger
            render={
              <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground" />
            }
            label={props.location.revision}
          >
            {props.location.revision.slice(0, 7)}
          </SharedTooltipTrigger>
        )}
        {props.dirty && props.canSave && (
          <Button size="micro" variant="ghost" onClick={props.onSave}>
            <T>Save</T>
          </Button>
        )}
      </div>
    </div>
  );
}
