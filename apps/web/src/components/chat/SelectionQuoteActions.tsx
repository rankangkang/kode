import { useAtomValue } from "@effect/atom-react";
import { QuoteIcon } from "lucide-react";
import { useGT } from "gt-react";
import { type RefObject, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStableCallback } from "~/hooks/useStableCallback";
import { shortcutLabelForCommand, type ShortcutMatchContext } from "~/keybindings";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import {
  registerSelectionQuote,
  selectionActionRect,
  resolveSelectionSource,
  selectionSourceAt,
  visibleSelectionSource,
  type SelectionSource,
  readTextSelection,
  SelectionQuoteContext,
  type CapturedSelectionQuote,
  type SelectionAction,
} from "~/lib/selectionQuote";
import { readLocalApi } from "~/localApi";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { HiddenThreadContext } from "./backgroundThread";
import { usePortalContainer } from "../ui/portal-container";

function runSelectionAction(action: SelectionAction) {
  action.run();
}

export function SelectionQuoteButton({
  position,
  buttonRef,
  shortcut,
  onAdd,
  onAction = runSelectionAction,
  actions = [],
}: {
  position: SelectionActionPoint;
  buttonRef: RefObject<HTMLButtonElement | null>;
  shortcut: string | null;
  onAdd: () => void;
  onAction?: (action: SelectionAction) => void;
  actions?: readonly SelectionAction[];
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const containerRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure the selection action before paint so it remains inside the window
  useLayoutEffect(() => {
    const button = containerRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    button.style.left = `${Math.max(8, Math.min(position.x, view.innerWidth - rect.width - 8))}px`;
    button.style.top = `${Math.max(8, Math.min(position.y, view.innerHeight - rect.height - 8))}px`;
  }, [position, view]);

  return createPortal(
    <div
      ref={containerRef}
      className="fixed z-50 flex max-w-[calc(100vw-1rem)] items-center gap-1 rounded-lg border border-border bg-background/95 p-1 shadow-lg"
      style={{ left: position.x, top: position.y }}
      data-selection-actions
      onPointerDown={(event) => event.preventDefault()}
    >
      {actions.map((action) => (
        <Button
          key={action.id}
          size="xs"
          variant={action.destructive ? "ghost-destructive" : "ghost"}
          onClick={() => onAction(action)}
        >
          {action.label}
        </Button>
      ))}
      {actions.length > 0 ? (
        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
      ) : null}
      <Button
        ref={buttonRef}
        type="button"
        size="xs"
        variant="glass"
        data-selection-quote-action
        aria-label={gt`Add to chat`}

        onPointerDown={(event) => event.preventDefault()}
        onClick={onAdd}
      >
        <QuoteIcon aria-hidden="true" className="size-3.5" />
        {gt`Add to chat`}
        {shortcut ? <span className="text-2xs text-muted-foreground">{shortcut}</span> : null}
      </Button>
    </div>,
    portalContainer ?? view.document.body,
  );
}

function sameQuote(first: CapturedSelectionQuote, second: CapturedSelectionQuote) {
  const key = ({ quote }: CapturedSelectionQuote) => {
    if (quote.kind === "review") {
      const { id: _id, ...comment } = quote.comment;
      return JSON.stringify(comment);
    }
    return JSON.stringify(quote);
  };
  return key(first) === key(second);
}

function clipboardText(captured: CapturedSelectionQuote, document: Document) {
  const { quote } = captured;
  if (quote.kind === "excerpt") return quote.text;
  if (quote.kind === "review") return document.getSelection()?.toString() ?? "";
  return quote.citation.text;
}

/** One selection action per mounted content surface; the chat owns keyboard dispatch and insertion. */
interface SelectionQuoteActionsProps {
  root: RefObject<HTMLElement | null>;
  read: () => CapturedSelectionQuote | null;
  editableTarget?: (target: EventTarget | null) => boolean;
  /** Editable surfaces keep their native cut/paste menu. */
  nativeMenu?: boolean;
  actions?: () => readonly SelectionAction[];
}

export function SelectionQuoteActions(props: SelectionQuoteActionsProps) {
  const owner = use(SelectionQuoteContext)?.owner;
  const read = useStableCallback(props.read);
  const actions = useStableCallback(() => props.actions?.() ?? []);
  const editableTarget = useStableCallback(
    (target: EventTarget | null) => props.editableTarget?.(target) === true,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the mounted source with its owning chat
  useEffect(() => {
    const root = props.root.current;
    if (!root || !owner) return;
    return registerSelectionQuote({
      element: root,
      owner,
      read,
      editableTarget,
      nativeMenu: props.nativeMenu !== false,
      actions,
    });
  }, [props.root, props.nativeMenu, owner, read, editableTarget, actions]);
  return null;
}

export function SelectionQuoteOverlay({ root }: { root: HTMLElement | null }) {
  return use(HiddenThreadContext) ? null : <VisibleSelectionQuoteOverlay root={root} />;
}

function VisibleSelectionQuoteOverlay({ root }: { root: HTMLElement | null }) {
  const context = use(SelectionQuoteContext);
  const owner = context?.owner;
  const gt = useGT();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [action, setAction] = useState<{
    source: SelectionSource;
    editorQuote: CapturedSelectionQuote | null;
    position: SelectionActionPoint;
    shortcutContext: Partial<ShortcutMatchContext>;
    actions: readonly SelectionAction[];
  } | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const readShortcutContext = useStableCallback((target: EventTarget | null) => ({
    ...context?.shortcutState,
    ...context?.getShortcutContext?.(target),
    selectionSourceFocus: true,
  }));
  const shortcut = action
    ? shortcutLabelForCommand(keybindings, "composer.addSelection", {
        context: { ...action.shortcutContext, ...context?.shortcutState },
      })
    : null;
  const insert = useStableCallback((source: SelectionSource, captured: CapturedSelectionQuote) => {
    if (!context || !visibleSelectionSource(source, context.owner)) return false;
    if (!context.composer.current?.addSelectionQuote(context.owner, captured.quote)) return false;
    captured.clear?.();
    setAction(null);
    return true;
  });
  const label = useStableCallback((target: EventTarget | null) => {
    const menuShortcut = shortcutLabelForCommand(keybindings, "composer.addSelection", {
      context: readShortcutContext(target),
    });
    return menuShortcut ? gt`Add to chat (${{ shortcut: menuShortcut }})` : gt`Add to chat`;
  });
  const copyLabel = useStableCallback(() => gt`Copy`);

  // A chat can have many mounted timeline rows. Observe gestures once, not once per row.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe live selection and native menus in the owning workspace
  useEffect(() => {
    if (!root || !owner) return;
    const document = root.ownerDocument;
    const view = document.defaultView ?? window;
    let gestureSource: SelectionSource | null = null;
    const actions = observeSelectionActions({
      element: root,
      getActionElement: () => buttonRef.current?.parentElement ?? null,
      immediateMultiClick: true,
      acceptPreventedPointerDown: true,
      shouldStart: (event) => {
        gestureSource = selectionSourceAt(event.target, owner);
        if (
          gestureSource &&
          isEditableFocused(event.target) &&
          !gestureSource.editableTarget?.(event.target)
        ) {
          gestureSource = null;
        }
        return gestureSource !== null;
      },
      onSelection: (pointer) => {
        const target = document.activeElement;
        const source =
          resolveSelectionSource(owner, target) ??
          (target === document.body && gestureSource ? gestureSource : null);
        const captured = source && visibleSelectionSource(source, owner) ? source.read() : null;
        if (!source || !captured) {
          setAction(null);
          return;
        }
        const bounds = source.element.getBoundingClientRect();
        const selectionRect = selectionActionRect(source.element);
        setAction({
          source,
          // The editor can discard its carets on pointerdown before the action receives a click.
          editorQuote: source.editableTarget?.(target) ? captured : null,
          actions: source.actions?.() ?? [],
          shortcutContext: readShortcutContext(target),
          position: resolveSelectionActionPosition({
            bounds:
              bounds.width && bounds.height
                ? bounds
                : (source.element.parentElement?.getBoundingClientRect() ?? bounds),
            selectionRect,
            pointer: pointer && { x: pointer.x, y: pointer.y + 4 },
            viewport: { width: view.innerWidth, height: view.innerHeight },
          }),
        });
      },
      onDismiss: () => setAction(null),
    });
    const menu = async (event: MouseEvent) => {
      const source = selectionSourceAt(event.target, owner);
      if (
        !source ||
        source.nativeMenu === false ||
        event.defaultPrevented ||
        isEditableFocused(event.target)
      )
        return;
      const captured = source.read();
      const api = readLocalApi();
      if (!captured || !api) return;
      const copiedText = clipboardText(captured, document);
      event.preventDefault();
      event.stopPropagation();
      const clicked = await api.contextMenu
        .show(
          [
            ...(source.actions?.() ?? []).map(({ id, label }) => ({ id, label })),
            { id: "add", label: label(event.target) },
            { id: "copy", label: copyLabel() },
          ],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .catch(() => null);
      if (!visibleSelectionSource(source, owner)) return;
      const currentQuote = source.read();
      const extraAction =
        currentQuote && sameQuote(currentQuote, captured)
          ? source.actions?.().find((action) => action.id === clicked)
          : undefined;
      if (extraAction) extraAction.run();
      else if (clicked === "copy") {
        await writeTextToClipboard(copiedText).catch(() => false);
      } else if (clicked === "add") {
        const current = source.read();
        if (current && sameQuote(current, captured)) insert(source, current);
      }
    };
    root.addEventListener("contextmenu", menu);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      actions.dispose();
      document.removeEventListener("selectionchange", actions.selectionChanged);
      root.removeEventListener("contextmenu", menu);
    };
  }, [root, owner, insert, label, copyLabel, readShortcutContext]);

  if (!context || !action || !visibleSelectionSource(action.source, context.owner)) return null;
  return (
    <SelectionQuoteButton
      buttonRef={buttonRef}
      position={action.position}
      actions={action.actions}
      onAction={(selected) => {
        setAction(null);
        selected.run();
      }}
      shortcut={shortcut}
      onAdd={() => {
        const captured = action.source.read() ?? action.editorQuote;
        if (captured) insert(action.source, captured);
        else setAction(null);
      }}
    />
  );
}

export function TextSelectionQuoteSurface({
  label,
  source,
  sourceId,
  children,
}: {
  label: string;
  source: string;
  sourceId?: string | undefined;
  children: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} className="contents">
      <SelectionQuoteActions
        root={root}
        read={() =>
          root.current ? readTextSelection(root.current, label, source, sourceId) : null
        }
      />
      {children}
    </div>
  );
}
