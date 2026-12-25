import type { ShortcutMatchContext } from "~/keybindings";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS,
  ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";

import { createContext } from "react";
import type { ComposerHandleRef } from "~/composerHandleContext";

import {
  isEditorSelection,
  isTextSelection,
  SELECTION_EXCERPT_MAX_CHARS,
  type SelectionExcerpt,
} from "@t3tools/shared/selectionExcerpts";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { captureAssistantTextSelection } from "./assistantTextSelection";
import { isEditableFocused } from "./editableFocus";
import { isElementOfAnyWindow } from "./ownerWindow";
import { reviewCommentContextRecord } from "./composerContextRecords";

export type SelectionQuote =
  | { kind: "excerpt"; selection: SelectionExcerpt; text: string }
  | { kind: "assistant"; citation: AssistantCitation }
  | { kind: "review"; comment: ReviewCommentContext };

const isAssistantCitation = Schema.is(AssistantCitation);
const isReviewCommentRecord = Schema.is(ReviewCommentContextRecord);

export function selectionQuoteError(quote: SelectionQuote): "too-long" | "invalid" | null {
  switch (quote.kind) {
    case "assistant":
      if (quote.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) return "too-long";
      return isAssistantCitation(quote.citation) ? null : "invalid";
    case "review":
      if (quote.comment.diff.length > COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS) return "too-long";
      return quote.comment.diff.trim() &&
        isReviewCommentRecord(reviewCommentContextRecord(quote.comment))
        ? null
        : "invalid";
    case "excerpt":
      if (quote.text.length > SELECTION_EXCERPT_MAX_CHARS) return "too-long";
      return quote.text.trim() &&
        (isEditorSelection(quote.selection) || isTextSelection(quote.selection))
        ? null
        : "invalid";
  }
}

export interface CapturedSelectionQuote {
  quote: SelectionQuote;
  clear?: () => void;
}

export interface SelectionAction {
  readonly id: string;
  readonly label: string;
  readonly destructive?: boolean;
  readonly run: () => void;
}

export interface SelectionSource {
  element: HTMLElement;
  owner: string;
  read: () => CapturedSelectionQuote | null;
  editableTarget?: (target: EventTarget | null) => boolean;
  nativeMenu?: boolean;
  actions?: () => readonly SelectionAction[];
}

export const SelectionQuoteContext = createContext<{
  owner: string;
  composer: ComposerHandleRef;
  shortcutState?: Partial<ShortcutMatchContext>;
  getShortcutContext?: (target: EventTarget | null) => ShortcutMatchContext;
} | null>(null);

const sources = new Map<HTMLElement, SelectionSource>();

export function registerSelectionQuote(source: SelectionSource): () => void {
  sources.set(source.element, source);
  return () => {
    if (sources.get(source.element) === source) sources.delete(source.element);
  };
}

function composedParent(node: Node): Node | null {
  return node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
}

export function selectionContains(root: Node, node: Node | null): boolean {
  for (let current = node; current; current = composedParent(current)) {
    if (current === root) return true;
  }
  return false;
}

export function visibleSelectionSource(source: SelectionSource, owner: string): boolean {
  return (
    source.owner === owner &&
    sources.get(source.element) === source &&
    source.element.isConnected &&
    source.element.closest("[hidden], [inert]") === null
  );
}

export function selectionSourceAt(
  target: EventTarget | null,
  owner: string,
): SelectionSource | null {
  for (
    let node = target instanceof Node || isElementOfAnyWindow(target) ? target : null;
    node;
    node = composedParent(node)
  ) {
    if (!(node instanceof HTMLElement)) continue;
    const source = sources.get(node);
    if (source && visibleSelectionSource(source, owner)) return source;
  }
  return null;
}

/** Registered sources own this command even inside the shared preview/right-panel container. */
export function selectionSourceFocus(target: EventTarget | null, owner: string): boolean {
  return resolveSelectionSource(owner, target) !== null;
}

function readSelectionRange(
  root: Node,
  selection = (root.ownerDocument ?? document).getSelection(),
): Range | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  return root.contains(range.startContainer) && root.contains(range.endContainer) ? range : null;
}

export function readComposedSelectionRange(
  root: HTMLElement,
  selection = root.ownerDocument.getSelection(),
): Range | null {
  if (!selection || selection.rangeCount !== 1) return null;
  const shadowRoots = [...root.querySelectorAll("diffs-container")].flatMap((host) =>
    host.shadowRoot ? [host.shadowRoot] : [],
  );
  const snapshot =
    typeof selection.getComposedRanges === "function"
      ? selection.getComposedRanges({ shadowRoots })[0]
      : selection.getRangeAt(0);
  if (
    !snapshot ||
    !selectionContains(root, snapshot.startContainer) ||
    !selectionContains(root, snapshot.endContainer)
  )
    return null;
  const range = root.ownerDocument.createRange();
  range.setStart(snapshot.startContainer, snapshot.startOffset);
  range.setEnd(snapshot.endContainer, snapshot.endOffset);
  return range.collapsed ? null : range;
}

export function selectionActionRect(root: HTMLElement): DOMRect | null {
  const range = readComposedSelectionRange(root);
  if (!range) return null;
  const rects = range.getClientRects();
  return rects.item(rects.length - 1) ?? range.getBoundingClientRect();
}

export function readTextSelection(
  root: Node,
  label: string,
  source: string,
  sourceId?: string,
): CapturedSelectionQuote | null {
  const document = root.ownerDocument ?? window.document;
  const selection = document.getSelection();
  const range = readSelectionRange(root, selection);
  const text = range ? selection?.toString() : undefined;
  if (!text?.trim()) return null;
  return {
    quote: {
      kind: "excerpt",
      selection: {
        kind: "excerpt",
        label: label.slice(0, 200),
        source: source.slice(0, 4096),
        ...(sourceId ? { sourceId: sourceId.slice(0, 4096) } : {}),
      },
      text,
    },
    clear: () => document.getSelection()?.removeAllRanges(),
  };
}

/** Only the focused surface, or the surface containing the live DOM selection, may supply a quote. */
export function resolveSelectionSource(
  owner: string,
  target: EventTarget | null,
): SelectionSource | null {
  const focused = selectionSourceAt(target, owner);
  if (focused) {
    if (isEditableFocused(target) && !focused.editableTarget?.(target)) return null;
    return focused;
  }
  if (isEditableFocused(target)) return null;
  const document = isElementOfAnyWindow(target) ? target.ownerDocument : window.document;
  const selection = document.getSelection();
  if (!selection || selection.rangeCount !== 1 || !selection.toString().trim()) return null;
  for (const source of sources.values()) {
    if (
      visibleSelectionSource(source, owner) &&
      (target === document.body ||
        target === document.documentElement ||
        (target instanceof Node && selectionContains(target, source.element))) &&
      ((selectionContains(source.element, selection.anchorNode) &&
        selectionContains(source.element, selection.focusNode)) ||
        readComposedSelectionRange(source.element, selection) !== null)
    )
      return source;
  }
  return null;
}

export function readRegisteredSelection(
  owner: string,
  target: EventTarget | null,
): CapturedSelectionQuote | null {
  return resolveSelectionSource(owner, target)?.read() ?? null;
}

export function readAssistantSelection(
  threadRef: ScopedThreadRef | null,
  target: EventTarget | null,
): CapturedSelectionQuote | null {
  if (!threadRef || isEditableFocused(target)) return null;
  const document = isElementOfAnyWindow(target) ? target.ownerDocument : window.document;
  const selection = document.getSelection();
  const captured = captureAssistantTextSelection(document.body, selection);
  const messageId = captured?.source.dataset.assistantCitationSource;
  if (
    !captured ||
    !messageId ||
    captured.source.dataset.assistantCitationEnvironment !== threadRef.environmentId ||
    captured.source.dataset.assistantCitationThread !== threadRef.threadId ||
    captured.source.closest("[hidden], [inert]") !== null
  )
    return null;
  const viewport = captured.source.closest("[data-assistant-citation-viewport]") ?? captured.source;
  if (
    target !== document.body &&
    target !== document.documentElement &&
    (!(target instanceof Node) || !viewport.contains(target))
  )
    return null;
  return {
    quote: {
      kind: "assistant",
      citation: {
        version: 1,
        ...threadRef,
        messageId: MessageId.make(messageId),
        ...captured.selector,
      },
    },
    clear: () => selection?.removeAllRanges(),
  };
}
