import "~/index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./chat/PanelLayoutControls";
import { subscribePreviewAction } from "./preview/previewActionBus";

const navigateHistory = vi.hoisted(() => vi.fn());
const showContextMenu = vi.hoisted(() => vi.fn());
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ contextMenu: { show: showContextMenu } }) as never,
}));

const SIDE_CHAT_TITLE = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
vi.mock(import("../state/threads"), async (original) => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const sideChatShellAtom = EffectAtom.make(() => ({
    title: SIDE_CHAT_TITLE,
    lineage: { sideChat: true },
    runtime: null,
  }));
  const emptyShellAtom = EffectAtom.make(null);
  return {
    ...(await original()),
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { readonly threadId: string }) =>
        ref.threadId === "side-chat-1" ? sideChatShellAtom : emptyShellAtom,
    } as never,
  };
});

const BROWSER_SURFACE: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};
const surfaces: RightPanelSurface[] = Array.from({ length: 16 }, (_, index) => ({
  id: `terminal:${index}`,
  kind: "terminal",
  resourceId: `${index}`,
  terminalIds: [`${index}`],
  activeTerminalId: `${index}`,
}));

const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };

it("keeps tab clicks, close clicks, and sorting after displaced pointer movement", async () => {
  const onActivate = vi.fn();
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    <RightPanelTabs
      {...(panel(BROWSER_SURFACE).props as RightPanelTabsProps)}
      surfaces={[BROWSER_SURFACE, ...surfaces.slice(0, 4), DIFF_SURFACE]}
      onActivate={onActivate}
      onCloseSurface={onCloseSurface}
      onMoveSurfaces={onMoveSurfaces}
    />,
  );
  for (const [label, dx, dy] of [
    ["Diff", -875, 58],
    ["Diff", -875, 0],
    ["Close Diff", -875, 58],
    ["Close Diff", 20, 0],
  ] as const) {
    const button = screen.getByRole("button", { name: label, exact: true }).element();
    const rect = button.getBoundingClientRect();
    const pointer = {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse",
      buttons: 1,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    await act(() => button.dispatchEvent(new PointerEvent("pointerdown", pointer)));
    // Captured on desktop: a click emits a displaced move, then releases at its original position.
    await act(() =>
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          ...pointer,
          clientX: pointer.clientX + dx,
          clientY: pointer.clientY + dy,
        }),
      ),
    );
    await act(() => {
      button.dispatchEvent(new PointerEvent("pointerup", { ...pointer, buttons: 0 }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }
  expect(onActivate).toHaveBeenCalledTimes(2);
  expect(onActivate).toHaveBeenLastCalledWith(DIFF_SURFACE);
  expect(onCloseSurface).toHaveBeenCalledTimes(2);
  expect(onCloseSurface).toHaveBeenLastCalledWith(DIFF_SURFACE);
  expect(onMoveSurfaces).not.toHaveBeenCalled();

  const tab = screen.getByRole("button", { name: "Diff", exact: true }).element();
  const start = tab.getBoundingClientRect();
  const target = screen.getByRole("button", { name: "Browser", exact: true }).element();
  const end = target.getBoundingClientRect();
  const pointer = {
    bubbles: true,
    cancelable: true,
    isPrimary: true,
    pointerId: 1,
    pointerType: "mouse",
    buttons: 1,
    clientX: start.x + start.width / 2,
    clientY: start.y + start.height / 2,
  };
  expect(pointer.clientX - (end.x + end.width / 2)).toBeGreaterThan(150);
  for (const points of [
    [
      { clientX: pointer.clientX - 875, clientY: pointer.clientY + 58 },
      { clientX: pointer.clientX - 20, clientY: pointer.clientY + 15 },
      { clientX: end.x + end.width / 2, clientY: pointer.clientY },
    ],
    [
      { clientX: end.x + end.width / 2 + 10, clientY: pointer.clientY },
      { clientX: end.x + end.width / 2, clientY: pointer.clientY },
    ],
  ]) {
    await act(() => tab.dispatchEvent(new PointerEvent("pointerdown", pointer)));
    for (const point of points) {
      await act(() =>
        document.dispatchEvent(new PointerEvent("pointermove", { ...pointer, ...point })),
      );
    }
    await act(() =>
      document.dispatchEvent(
        new PointerEvent("pointerup", {
          ...pointer,
          buttons: 0,
          clientX: end.x + end.width / 2,
        }),
      ),
    );
  }
  expect(onMoveSurfaces).toHaveBeenCalledTimes(2);
  expect(onMoveSurfaces).toHaveBeenLastCalledWith([DIFF_SURFACE.id], BROWSER_SURFACE.id);
});

function panel(
  activeSurface: RightPanelSurface,
  surfaces: RightPanelSurface[] = [BROWSER_SURFACE, DIFF_SURFACE],
  overrides: Partial<RightPanelTabsProps> = {},
) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces,
    environmentId: EnvironmentId.make("environment-local"),
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: (
      <div data-testid="surface-content">
        {/* Stands in for ServerBrowserSurface, whose page canvas handles thumb buttons itself. */}
        <canvas data-testid="page-canvas" onMouseUp={(event) => event.preventDefault()} />
        <InputGroup>
          <InputGroupInput aria-label="Address" />
          <InputGroupAddon data-testid="address-addon" align="inline-end" />
        </InputGroup>
      </div>
    ),
  };
  return <RightPanelTabs {...props} {...overrides} />;
}

it("keeps overflowed chat panel tabs clear of the native window controls and layout toolbar", async () => {
  await page.viewport(1080, 960);
  const container = document.createElement("div");
  container.className = "wco flex";
  container.style.cssText =
    "width:100vw;height:960px;--workspace-native-controls-inset:132px;--workspace-controls-right:132px";
  const noop = () => {};
  await using screen = await render(
    <>
      <WorkspaceTitlebarControls
        showMaximizeControl
        rightPanelOpen
        animationsActive={false}
        maximized={false}
        maximizeShortcutLabel={null}
        onToggleMaximized={noop}
      >
        <PanelLayoutControls
          showThreadPanelControl={false}
          terminalAvailable
          terminalOpen={false}
          terminalShortcutLabel={null}
          threadPanelOpen={false}
          threadPanelPresentation="inline"
          threadPanelShortcutLabel={null}
          rightPanelAvailable
          rightPanelOpen
          rightPanelShortcutLabel={null}
          chatPanelPosition="top"
          onToggleTerminal={noop}
          onToggleThreadPanel={noop}
          onToggleRightPanel={noop}
        />
      </WorkspaceTitlebarControls>
      <RightPanelTabs
        {...(panel(surfaces[0]!).props as RightPanelTabsProps)}
        position="top"
        surfaces={surfaces}
        terminalLabelsById={
          new Map(surfaces.map((_, index) => [String(index), "Terminal with a long title"]))
        }
      />
    </>,
    { container },
  );
  await expect.element(screen.getByRole("group", { name: "Scroll panel tabs" })).toBeVisible();
  const toolbar = container.querySelector<HTMLElement>("[data-workspace-titlebar-controls]")!;
  const scrollControls = screen.getByRole("group", { name: "Scroll panel tabs" }).element();
  expect(scrollControls.getBoundingClientRect().right).toBeLessThanOrEqual(
    toolbar.getBoundingClientRect().left,
  );
});

// Chromium focuses on an uncancelled mousedown and runs history back/forward on an
// uncancelled button 3/4 mouseup.
function releaseThumbButton(
  target: Element,
  button: 3 | 4,
): { focusMoved: boolean; routerMoved: boolean } {
  const focused = document.activeElement;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(down);
  target.dispatchEvent(up);
  return {
    focusMoved: !down.defaultPrevented || document.activeElement !== focused,
    routerMoved: !up.defaultPrevented,
  };
}

const STAYS_PUT = { focusMoved: false, routerMoved: false };

describe("right panel thumb buttons", () => {
  it("go back and forward in the active browser tab instead of the app router", async () => {
    const actions: string[] = [];
    using _subscription = { [Symbol.dispose]: subscribePreviewAction((a) => actions.push(a)) };
    await using screen = await render(panel(BROWSER_SURFACE));
    const tabStrip = screen.container.querySelector("[data-right-panel-tabbar]")!;
    const content = screen.getByTestId("surface-content").element();

    expect(releaseThumbButton(tabStrip, 3)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(content, 4)).toEqual(STAYS_PUT);
    // The address addon focuses its input on press; a thumb press must leave focus alone.
    expect(releaseThumbButton(screen.getByTestId("address-addon").element(), 3)).toEqual(STAYS_PUT);
    expect(actions).toEqual(["back", "forward", "back"]);

    // The page canvas already went back in the tab; the panel must not go back a second time.
    releaseThumbButton(screen.getByTestId("page-canvas").element(), 3);
    expect(actions).toEqual(["back", "forward", "back"]);
  });
});

async function pressModT() {
  const event = new KeyboardEvent("keydown", {
    key: "t",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    document.body.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("add surface launcher", () => {
  it("keeps menu focus and surface shortcuts working when Mod+T is pressed again while the Add menu is open", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const onAddFiles = vi.fn();
    await using _screen = await render(
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        surfaces={[]}
        activeSurfaceId={null}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onAddFiles={onAddFiles}
      >
        {null}
      </RightPanelTabs>,
    );

    expect(await pressModT()).toBe(true);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    expect(await pressModT()).toBe(true);
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    await userEvent.keyboard("f");
    await vi.waitFor(() => {
      expect(onAddFiles).toHaveBeenCalledTimes(1);
    });
    await expect.element(menu).not.toBeInTheDocument();
  });
});

describe("preview file tab context menu", () => {
  it("offers Keep open on preview file tabs and omits it on kept file tabs", async () => {
    showContextMenu.mockReset();
    const previewFile: RightPanelSurface = {
      id: "file:src/preview.ts",
      kind: "file",
      relativePath: "src/preview.ts",
      revealLine: null,
      revealRequestId: 1,
      tabMode: "preview",
    };
    const keptFile: RightPanelSurface = {
      id: "file:src/kept.ts",
      kind: "file",
      relativePath: "src/kept.ts",
      revealLine: null,
      revealRequestId: 2,
    };
    const onKeepFile = vi.fn();
    await using screen = await render(
      <RightPanelTabs
        {...(panel(previewFile).props as RightPanelTabsProps)}
        surfaces={[previewFile, keptFile]}
        activeSurfaceId={previewFile.id}
        onKeepFile={onKeepFile}
      >
        {null}
      </RightPanelTabs>,
    );

    showContextMenu.mockResolvedValueOnce("keep-open");
    await act(async () => {
      screen
        .getByRole("button", { name: "preview.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(onKeepFile).toHaveBeenCalledWith("src/preview.ts");
    });
    const previewItems = showContextMenu.mock.calls[0]?.[0] as Array<{ id: string; label: string }>;
    expect(previewItems).toContainEqual({ id: "keep-open", label: "Keep open" });

    showContextMenu.mockResolvedValueOnce(null);
    await act(async () => {
      screen
        .getByRole("button", { name: "kept.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(showContextMenu).toHaveBeenCalledTimes(2);
    });
    const keptItems = showContextMenu.mock.calls[1]?.[0] as Array<{ id: string; label: string }>;
    expect(keptItems.some((item) => item.id === "keep-open")).toBe(false);
  });
});

describe("side chat tab", () => {
  it("lays a right-to-left title out right to left in its tooltip", async () => {
    const sideChat: RightPanelSurface = {
      id: "thread:side-chat-1",
      kind: "thread",
      threadId: ThreadId.make("side-chat-1"),
    };
    await using screen = await render(panel(sideChat, [sideChat, DIFF_SURFACE]));
    await screen.getByText(SIDE_CHAT_TITLE, { exact: true }).hover();
    await vi.waitFor(() => {
      expect(page.getByText(SIDE_CHAT_TITLE, { exact: true }).all()).toHaveLength(2);
    });
    const tooltipTitle = page.getByText(SIDE_CHAT_TITLE, { exact: true }).last();
    await expect.element(tooltipTitle).toBeVisible();
    expect(tooltipTitle.element().closest("button")).toBeNull();
    expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
  });
});

// regression: #19079
it("closes the tab even when the pointer moves past the drag threshold", async () => {
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onCloseSurface, onMoveSurfaces }),
  );
  const close = screen.getByRole("button", { name: "Close Diff" }).element();
  const pointer = (type: string, clientX: number) =>
    close.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
      }),
    );
  await act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(DIFF_SURFACE);
});
