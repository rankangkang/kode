import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EditorOpenRequest } from "@t3tools/contracts/editorWorkspace";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { type ThreadPopout, useThreadPopoutStore } from "~/threadPopoutStore";
import { openEditorRequest } from "./editorOpenRequests";
import {
  editorWorkspaceKey,
  requestCodeEditorFile,
  requestCodeEditorSelection,
  useEditorOpenRequest,
} from "./editorWorkspace";

const environmentId = EnvironmentId.make("local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-1"));
const otherThreadRef = scopeThreadRef(environmentId, ThreadId.make("thread-2"));

const makeRequest = (overrides: {
  readonly requestId?: string;
  readonly threadId?: ThreadId;
  readonly workspaceRoot?: string;
  readonly path?: string;
  readonly line?: number;
  readonly column?: number;
  readonly workspaceMatches?: ReadonlyArray<{
    readonly workspaceRoot: string;
    readonly path: string;
  }>;
}): EditorOpenRequest => ({
  requestId: overrides.requestId ?? "editor-open-1",
  ...(overrides.threadId === undefined ? {} : { threadId: overrides.threadId }),
  workspaceRoot: overrides.workspaceRoot ?? "/repo",
  path: overrides.path ?? "src/App.tsx",
  ...(overrides.line === undefined ? {} : { line: overrides.line }),
  ...(overrides.column === undefined ? {} : { column: overrides.column }),
  ...(overrides.workspaceMatches === undefined
    ? {}
    : { workspaceMatches: overrides.workspaceMatches }),
});

const pendingRequest = (ref: ScopedThreadRef, cwd: string) =>
  useEditorOpenRequest.getState().requests[editorWorkspaceKey(ref, cwd)];

beforeEach(() => {
  useEditorOpenRequest.setState({ requests: {} });
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  useThreadPopoutStore.setState({ popouts: [], citations: {}, workingKey: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openEditorRequest", () => {
  it("queues and navigates for an explicit thread", () => {
    const navigate = vi.fn();
    const revealWindow = vi.fn();
    const revealPopout = vi.fn(() => false);
    const request = makeRequest({
      threadId: threadRef.threadId,
      line: 12,
      column: 4,
    });

    expect(
      openEditorRequest(environmentId, request, {
        navigate,
        revealPopout,
        revealWindow,
      }),
    ).toBe(true);
    expect(revealPopout).toHaveBeenCalledWith(threadRef);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(threadRef);
    expect(revealWindow).toHaveBeenCalledOnce();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "code-editor",
      surfaces: [{ id: "code-editor", kind: "code-editor" }],
    });
    expect(pendingRequest(threadRef, "/repo")?.location).toEqual({
      path: "src/App.tsx",
      viewport: { line: 12, column: 4 },
    });

    useEditorOpenRequest.setState({ requests: {} });
    const popoutNavigate = vi.fn();
    const popoutRevealWindow = vi.fn();
    expect(
      openEditorRequest(environmentId, request, {
        navigate: popoutNavigate,
        revealPopout: () => true,
        revealWindow: popoutRevealWindow,
      }),
    ).toBe(true);
    expect(popoutNavigate).not.toHaveBeenCalled();
    expect(popoutRevealWindow).not.toHaveBeenCalled();
  });

  it("opens in the currently routed thread without switching threads", () => {
    const navigate = vi.fn();
    const revealWindow = vi.fn();
    const revealPopout = vi.fn(() => false);

    expect(
      openEditorRequest(environmentId, makeRequest({}), {
        routeThreadRef: threadRef,
        readWorkspaceRoot: () => "/repo/",
        navigate,
        revealPopout,
        revealWindow,
      }),
    ).toBe(true);
    expect(revealPopout).toHaveBeenCalledWith(threadRef);
    expect(navigate).not.toHaveBeenCalled();
    expect(revealWindow).toHaveBeenCalledOnce();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen,
    ).toBe(true);
    expect(pendingRequest(threadRef, "/repo/")?.location).toEqual({ path: "src/App.tsx" });
  });

  it("prefers the working popout thread when resolving the current thread", () => {
    const popoutRef = otherThreadRef;
    const popout = {
      key: scopedThreadKey(popoutRef),
      threadRef: popoutRef,
    } as ThreadPopout;
    useThreadPopoutStore.setState({ popouts: [popout], workingKey: popout.key });
    const navigate = vi.fn();
    const revealWindow = vi.fn();
    const revealPopout = vi.fn((ref: ScopedThreadRef) => ref === popoutRef);

    expect(
      openEditorRequest(environmentId, makeRequest({ workspaceRoot: "/popout" }), {
        routeThreadRef: threadRef,
        readWorkspaceRoot: (ref) => (ref === popoutRef ? "/popout" : "/route"),
        navigate,
        revealPopout,
        revealWindow,
      }),
    ).toBe(true);
    expect(revealPopout).toHaveBeenCalledWith(popoutRef);
    expect(navigate).not.toHaveBeenCalled();
    expect(revealWindow).not.toHaveBeenCalled();
    expect(pendingRequest(popoutRef, "/popout")?.location).toEqual({ path: "src/App.tsx" });
  });

  it("ignores a request when the current thread workspace does not match", () => {
    const navigate = vi.fn();
    const revealWindow = vi.fn();
    const revealPopout = vi.fn(() => false);

    expect(
      openEditorRequest(environmentId, makeRequest({ workspaceRoot: "/repo" }), {
        routeThreadRef: threadRef,
        readWorkspaceRoot: () => "/other",
        navigate,
        revealPopout,
        revealWindow,
      }),
    ).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(revealPopout).not.toHaveBeenCalled();
    expect(revealWindow).not.toHaveBeenCalled();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen,
    ).toBe(false);
    expect(useEditorOpenRequest.getState().requests).toEqual({});
  });

  it("selects the nested workspace match for the current thread", () => {
    const navigate = vi.fn();
    const revealWindow = vi.fn();

    expect(
      openEditorRequest(
        environmentId,
        makeRequest({
          workspaceRoot: "/repo",
          path: "examples/site/src/Page.tsx",
          workspaceMatches: [
            { workspaceRoot: "/repo", path: "examples/site/src/Page.tsx" },
            { workspaceRoot: "/repo/examples/site", path: "src/Page.tsx" },
          ],
        }),
        {
          routeThreadRef: threadRef,
          readWorkspaceRoot: () => "/repo/examples/site",
          navigate,
          revealPopout: () => false,
          revealWindow,
        },
      ),
    ).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(revealWindow).toHaveBeenCalledOnce();
    expect(pendingRequest(threadRef, "/repo/examples/site")?.location).toEqual({
      path: "src/Page.tsx",
    });
    expect(pendingRequest(threadRef, "/repo")).toBeUndefined();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).isOpen,
    ).toBe(true);
  });
});

describe("editor open request queue", () => {
  it("keeps pending requests per workspace and prunes expired entries", () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const refA = scopeThreadRef(environmentId, ThreadId.make("a"));
    const refB = scopeThreadRef(environmentId, ThreadId.make("b"));
    const refC = scopeThreadRef(environmentId, ThreadId.make("c"));

    requestCodeEditorFile(refA, "/a", "src/a.ts", 4, 2);
    now.mockReturnValue(5_000);
    requestCodeEditorSelection(refB, "/b", {
      path: "src/b.ts",
      start: [3, 2],
      end: [5, 7],
    });

    expect(pendingRequest(refA, "/a")).toEqual({
      location: { path: "src/a.ts", viewport: { line: 4, column: 2 } },
      expiresAt: 31_000,
    });
    expect(pendingRequest(refB, "/b")).toEqual({
      location: {
        path: "src/b.ts",
        viewport: { line: 5, column: 7, anchorLine: 3, anchorColumn: 2 },
      },
      expiresAt: 35_000,
    });

    now.mockReturnValue(31_001);
    requestCodeEditorFile(refC, "/c", "src/c.ts");
    expect(pendingRequest(refA, "/a")).toBeUndefined();
    expect(pendingRequest(refB, "/b")).toBeDefined();
    expect(pendingRequest(refC, "/c")?.expiresAt).toBe(61_001);

    now.mockReturnValue(35_001);
    requestCodeEditorFile(refC, "/c", "src/c-next.ts");
    expect(pendingRequest(refB, "/b")).toBeUndefined();
    expect(pendingRequest(refC, "/c")?.location).toEqual({ path: "src/c-next.ts" });
  });
});
