import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EditorOpenRequest } from "@t3tools/contracts/editorWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { readProject, readThreadShell } from "~/state/entities";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { revealThreadPopout, useThreadPopoutStore } from "~/threadPopoutStore";
import { requestCodeEditorFile } from "./editorWorkspace";

interface OpenEditorRequestOptions {
  readonly routeThreadRef?: ScopedThreadRef | null;
  readonly navigate?: (threadRef: ScopedThreadRef) => void;
  readonly revealPopout?: (threadRef: ScopedThreadRef) => boolean;
  readonly revealWindow?: () => void;
  readonly readWorkspaceRoot?: (threadRef: ScopedThreadRef) => string | null;
}

const normalizeWorkspaceRoot = (root: string) => {
  const trimmed = root.replace(/[\\/]+$/, "");
  return trimmed.length === 0 ? (root[0] ?? "") : trimmed;
};

const workspaceRootsMatch = (left: string, right: string) =>
  left === right || normalizeWorkspaceRoot(left) === normalizeWorkspaceRoot(right);

function readThreadWorkspaceRoot(threadRef: ScopedThreadRef): string | null {
  const thread = readThreadShell(threadRef);
  if (thread === null) return null;
  const project = readProject(scopeProjectRef(threadRef.environmentId, thread.projectId));
  return thread.worktreePath ?? project?.workspaceRoot ?? null;
}

function currentThreadRef(
  environmentId: EnvironmentId,
  routeThreadRef: ScopedThreadRef | null | undefined,
): ScopedThreadRef | null {
  const { workingKey, popouts } = useThreadPopoutStore.getState();
  const workingPopout =
    workingKey === null ? undefined : popouts.find((popout) => popout.key === workingKey);
  if (workingPopout !== undefined && workingPopout.threadRef.environmentId === environmentId) {
    return workingPopout.threadRef;
  }
  if (routeThreadRef?.environmentId === environmentId) {
    return routeThreadRef;
  }
  return null;
}

function revealMainWindow() {
  if (typeof window === "undefined") return;
  void window.desktopBridge?.revealWindow().catch(() => undefined);
}

function queueEditorOpenRequest(
  threadRef: ScopedThreadRef,
  workspaceRoot: string,
  request: EditorOpenRequest,
  path: string,
): ScopedThreadRef {
  const panelRef = rightPanelHostRef(threadRef);
  requestCodeEditorFile(panelRef, workspaceRoot, path, request.line, request.column);
  useRightPanelStore.getState().open(panelRef, "code-editor");
  return panelRef;
}

/** Queues the location first, so the editor panel consumes it as soon as the target thread mounts. */
export function openEditorRequest(
  environmentId: EnvironmentId,
  request: EditorOpenRequest,
  options: OpenEditorRequestOptions = {},
): boolean {
  const revealPopout = options.revealPopout ?? revealThreadPopout;
  const revealWindow = options.revealWindow ?? revealMainWindow;

  if (request.threadId !== undefined) {
    const threadRef = scopeThreadRef(environmentId, request.threadId);
    const panelRef = queueEditorOpenRequest(
      threadRef,
      request.workspaceRoot,
      request,
      request.path,
    );
    if (revealPopout(panelRef)) return true;
    options.navigate?.(panelRef);
    revealWindow();
    return true;
  }

  const threadRef = currentThreadRef(environmentId, options.routeThreadRef);
  if (threadRef === null) return false;
  const currentWorkspaceRoot = (options.readWorkspaceRoot ?? readThreadWorkspaceRoot)(threadRef);
  if (currentWorkspaceRoot === null) return false;
  const targets = request.workspaceMatches ?? [
    { workspaceRoot: request.workspaceRoot, path: request.path },
  ];
  const target = targets.find((candidate) =>
    workspaceRootsMatch(candidate.workspaceRoot, currentWorkspaceRoot),
  );
  if (target === undefined) return false;

  const panelRef = queueEditorOpenRequest(threadRef, currentWorkspaceRoot, request, target.path);
  if (revealPopout(panelRef)) return true;
  revealWindow();
  return true;
}
