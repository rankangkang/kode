import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ReaderRevision } from "@t3tools/contracts/editorWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import type { EditorSelection } from "@t3tools/shared/selectionExcerpts";
import { EditorPath, isEditorPath, type EditorLocation } from "./editorLocation";

export const EditorTab = Schema.Struct({
  path: EditorPath,
  revision: Schema.optionalKey(ReaderRevision),
});
export const EditorWorkspace = Schema.Struct({
  tabs: Schema.Array(EditorTab),
  selected: Schema.NullOr(Schema.String),
  mode: Schema.Literals(["files", "search", "none"]),
  search: Schema.String,
  caseSensitive: Schema.Boolean,
  wholeWord: Schema.Boolean,
  useRegex: Schema.Boolean,
  searchView: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        collapsed: Schema.Array(Schema.String),
        dismissed: Schema.Array(Schema.String),
      }),
    ),
  ),
});

export type EditorWorkspace = typeof EditorWorkspace.Type;
export const emptyEditorWorkspace: EditorWorkspace = {
  tabs: [],
  selected: null,
  mode: "files",
  search: "",
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
};

export const editorWorkspaceKey = (threadRef: ScopedThreadRef, cwd: string) =>
  JSON.stringify([scopedThreadKey(threadRef), cwd]);

export const editorTabKey = (tab: typeof EditorTab.Type) =>
  tab.revision ? JSON.stringify([tab.revision, tab.path]) : tab.path;

const EDITOR_OPEN_REQUEST_TTL_MS = 30_000;

export const useEditorOpenRequest = create<{
  readonly requests: Readonly<
    Record<string, { readonly location: EditorLocation; readonly expiresAt: number }>
  >;
}>(() => ({ requests: {} }));

function queueEditorOpenRequest(threadRef: ScopedThreadRef, cwd: string, location: EditorLocation) {
  const now = Date.now();
  const key = editorWorkspaceKey(threadRef, cwd);
  useEditorOpenRequest.setState((state) => {
    const requests: Record<
      string,
      { readonly location: EditorLocation; readonly expiresAt: number }
    > = {};
    for (const [entryKey, entry] of Object.entries(state.requests)) {
      if (entry.expiresAt >= now) requests[entryKey] = entry;
    }
    requests[key] = { location, expiresAt: now + EDITOR_OPEN_REQUEST_TTL_MS };
    return { requests };
  });
}

export function requestCodeEditorFile(
  threadRef: ScopedThreadRef,
  cwd: string,
  path: string,
  line?: number,
  column?: number,
) {
  if (!isEditorPath(path)) return;
  queueEditorOpenRequest(threadRef, cwd, {
    path,
    ...(line && line > 0 ? { viewport: { line, column: column && column > 0 ? column : 1 } } : {}),
  });
}

export function requestCodeEditorSelection(
  threadRef: ScopedThreadRef,
  cwd: string,
  selection: EditorSelection,
) {
  if (!isEditorPath(selection.path)) return;
  queueEditorOpenRequest(threadRef, cwd, {
    path: selection.path,
    ...(selection.revision ? { revision: selection.revision } : {}),
    viewport: {
      line: selection.end[0],
      column: selection.end[1],
      anchorLine: selection.start[0],
      anchorColumn: selection.start[1],
    },
  });
}

export interface EditorTrail {
  readonly views: Map<string, EditorLocation>;
  readonly back: EditorLocation[];
  readonly forward: EditorLocation[];
}

const trails = new Map<string, EditorTrail>();
export function getEditorTrail(key: string): EditorTrail {
  const existing = trails.get(key);
  if (existing) return existing;
  const trail: EditorTrail = { views: new Map(), back: [], forward: [] };
  trails.set(key, trail);
  if (trails.size > 64) {
    const oldest = trails.keys().next().value;
    if (oldest !== undefined) trails.delete(oldest);
  }
  return trail;
}

export function pushEditorHistory(key: string, source: EditorLocation) {
  const { back, forward } = getEditorTrail(key);
  back.push(source);
  if (back.length > 100) back.shift();
  forward.length = 0;
}

export function moveEditorHistory(
  key: string,
  direction: "back" | "forward",
  origin: EditorLocation | null,
) {
  const trail = getEditorTrail(key);
  const next = trail[direction].pop();
  if (next && origin) trail[direction === "back" ? "forward" : "back"].push(origin);
  return next;
}

export function rememberEditorView(key: string, position: EditorLocation) {
  const { views } = getEditorTrail(key);
  views.set(editorTabKey(position), position);
  if (views.size > 48) {
    const oldest = views.keys().next().value;
    if (oldest !== undefined) views.delete(oldest);
  }
}

export function forgetEditorView(key: string, tab: string) {
  getEditorTrail(key).views.delete(tab);
}

export function reconcileEditorPath<
  T extends { readonly path: string; readonly revision?: string },
>(location: T, source: string, target?: string): T | null {
  if (location.revision || (location.path !== source && !location.path.startsWith(source + "/"))) {
    return location;
  }
  return target ? { ...location, path: target + location.path.slice(source.length) } : null;
}
