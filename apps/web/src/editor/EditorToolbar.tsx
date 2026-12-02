import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  EllipsisIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import type { EditorLocation } from "./editorLocation";
import type { EditorPreferences } from "./editorPreferences";

interface EditorToolbarProps {
  readonly location: EditorLocation | null;
  readonly projectName: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly dirty: boolean;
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
  readonly singleFile: boolean;
  readonly preferences: EditorPreferences;
  readonly onHistory: (direction: "back" | "forward") => void;
  readonly onToggleSidebar: () => void;
  readonly onSearch: () => void;
  readonly onReferences: () => void;
  readonly onRevealPath: (path: string) => void;
  readonly onSave: () => void;
  readonly quoteShortcut: string | null;
  readonly onQuote: () => void;
  readonly onDiscard: () => void;
  readonly onRevealInFileManager: () => void;
  readonly onCopyPath: () => void;
  readonly onCloseFile: () => void;
  readonly onCompare: () => void;
  readonly onPreferences: (key: keyof EditorPreferences, checked: boolean) => void;
}

export function EditorToolbar(props: EditorToolbarProps) {
  const gt = useGT();
  const segments = props.location?.path.split("/") ?? [];
  const filename = segments.at(-1);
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
    <header className="flex h-10 min-w-0 shrink-0 items-center gap-1 border-b bg-muted/24 px-1.5 @md:gap-1.5 @md:px-2">
      <div className="flex shrink-0 items-center">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt("Go back")}
          title={gt("Go back")}
          disabled={!props.canGoBack}
          onClick={() => props.onHistory("back")}
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt("Go forward")}
          title={gt("Go forward")}
          disabled={!props.canGoForward}
          onClick={() => props.onHistory("forward")}
        >
          <ArrowRightIcon />
        </Button>
      </div>
      <nav
        aria-label={gt("File path")}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden whitespace-nowrap text-xs"
      >
        {segments.slice(0, -1).map((segment, index, folders) => {
          const path = segments.slice(0, index + 1).join("/");
          const lastFolder = index === folders.length - 1;
          return (
            <span
              key={path}
              className={
                lastFolder
                  ? "hidden shrink-0 items-center @sm:flex"
                  : "hidden shrink-0 items-center @3xl:flex"
              }
            >
              <Button
                size="micro"
                variant="ghost-muted"
                title={path}
                onClick={() => props.onRevealPath(path)}
              >
                {segment}
              </Button>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground/60"
              />
            </span>
          );
        })}
        <span className="group/tab flex min-w-0 items-center gap-1">
          <SharedTooltipTrigger
            render={<span className="min-w-0 max-w-72 truncate font-medium" />}
            label={props.location?.path ?? props.projectName}
          >
            {filename ?? props.projectName}
          </SharedTooltipTrigger>
          {props.dirty && !props.singleFile && (
            <span
              aria-label={gt("Unsaved changes")}
              className="size-1.5 shrink-0 rounded-full bg-primary"
            />
          )}
          {props.singleFile && props.location && (
            <PanelTabCloseButton
              label={gt("Close {file}", { file: filename ?? props.projectName })}
              onClick={props.onCloseFile}
            >
              {props.dirty ? (
                <span className="size-1.5 rounded-full bg-primary" />
              ) : (
                <XIcon aria-hidden="true" className="size-3 text-muted-foreground/70" />
              )}
            </PanelTabCloseButton>
          )}
        </span>
      </nav>
      <div className="ms-auto flex shrink-0 items-center gap-0.5 ps-1">
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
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
          size="icon-sm"
          variant="ghost"
          aria-label={gt("Search project contents")}
          title={gt("Search project contents")}
          aria-pressed={props.searchVisible}
          onClick={props.onSearch}
        >
          <SearchIcon />
        </Button>
        <Button
          size="icon-sm"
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
