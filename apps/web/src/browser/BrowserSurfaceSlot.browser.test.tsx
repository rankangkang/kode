import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import { act, render } from "../../test/render";
import {
  __setClientSettingsForTests,
  updateClientSettings,
  useClientSettings,
} from "../hooks/useSettings";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { BrowserSurfaceSlot } from "./BrowserSurfaceSlot";
import { browserSurfaceElementId, useBrowserSurfaceStore } from "./browserSurfaceStore";

it("presents a webview in the right panel sheet above the sheet, and its overlays above the webview", async () => {
  const onFind = vi.fn();
  const onClose = vi.fn();
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      <BrowserSurfaceSlot tabId="sheet-tab" visible className="h-40 w-40">
        <button type="button" className="pointer-events-auto" onClick={onFind}>
          Find in page
        </button>
      </BrowserSurfaceSlot>
    </RightPanelSheet>,
  );
  const sheet = document.querySelector('[data-slot="sheet-viewport"]');
  const sheetZIndex = Number(getComputedStyle(sheet!).zIndex);
  const webviewZIndex = useBrowserSurfaceStore.getState().byTabId["sheet-tab"]?.zIndex ?? 0;

  expect(sheetZIndex).toBe(46);
  expect(webviewZIndex).toBeGreaterThan(sheetZIndex);
  // The sheet aria-hides the webview's fixed layer, so the slot must own it for screen readers.
  expect(sheet!.querySelector("[data-browser-surface-slot]")?.getAttribute("aria-owns")).toBe(
    browserSurfaceElementId("sheet-tab"),
  );

  const find = page.getByRole("button", { name: "Find in page" });
  await expect.element(find).toBeVisible();
  const layer = find.element().closest<HTMLElement>("[data-browser-surface-overlay]");
  expect(Number(layer && getComputedStyle(layer).zIndex)).toBeGreaterThan(webviewZIndex);

  await find.click();
  expect(onFind).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps overlays in place for an inline slot", async () => {
  await using _screen = await render(
    <div data-testid="panel">
      <BrowserSurfaceSlot tabId="inline-tab" visible className="h-40 w-40">
        <button type="button">Find in page</button>
      </BrowserSurfaceSlot>
    </div>,
  );
  const find = page.getByRole("button", { name: "Find in page" });
  await expect.element(find).toBeVisible();
  expect(find.element().closest('[data-testid="panel"]')).not.toBeNull();
  expect(useBrowserSurfaceStore.getState().byTabId["inline-tab"]?.zIndex).toBe(30);
  expect(document.querySelector("[data-browser-surface-slot]")?.hasAttribute("aria-owns")).toBe(
    false,
  );
});

function StackedWorkspace() {
  const position = useClientSettings((settings) => settings.chatPanelPosition);
  return (
    <div className={position === "top" ? "flex flex-col-reverse" : "flex flex-col"}>
      <div className="h-40">Conversation</div>
      <BrowserSurfaceSlot tabId="stacked-tab" visible className="h-40 w-40" />
    </div>
  );
}

it("repositions a browser surface when its panel moves without resizing", async () => {
  const key = "t3code:client-settings:v1";
  const previous = localStorage.getItem(key);
  using _storage = {
    [Symbol.dispose]: () => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    },
  };
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatPanelPosition: "bottom" });
  await using _screen = await render(<StackedWorkspace />);
  const rect = () => useBrowserSurfaceStore.getState().byTabId["stacked-tab"]?.rect;
  const before = rect()!;
  await act(() => updateClientSettings({ chatPanelPosition: "top" }));
  await vi.waitFor(() => expect(rect()).toEqual({ ...before, y: before.y - 160 }));
});
