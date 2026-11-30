import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { readBrowserClientSettings } from "~/clientPersistenceStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("docks the chat panel above or below the conversation on a portrait viewport", async () => {
  await page.viewport(900, 1280);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const thread = threadWithHistory("thread-panel-position", 1);
  using _environment = installFakeEnvironment([thread]);
  const threadKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const heightKey = `t3code:preview-panel-height:${threadKey}`;
  const settingsKey = "t3code:client-settings:v1";
  const previous = [heightKey, settingsKey].map((key) => [key, localStorage.getItem(key)] as const);
  localStorage.removeItem(heightKey);
  using _storage = {
    [Symbol.dispose]: () => {
      for (const [key, value] of previous) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Toggle right panel", exact: true }).click();
  await page.getByRole("button", { name: /^Files/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();

  const choosePosition = async (name: string) => {
    await page.getByRole("button", { name: "Chat panel position", exact: true }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  const panel = () => document.querySelector<HTMLElement>('[data-preview-panel-mode="inline"]')!;
  const chat = () => document.querySelector<HTMLElement>("[data-chat-column]")!;
  const assertStacked = async (position: "top" | "bottom") => {
    await vi.waitFor(() => {
      expect(panel()?.dataset.previewPanelPosition).toBe(position);
      const panelRect = panel().getBoundingClientRect();
      const chatRect = chat().getBoundingClientRect();
      expect(panelRect.width).toBeCloseTo(chatRect.width, 0);
      expect(panelRect.height).toBeGreaterThan(240);
      expect(chatRect.height).toBeGreaterThan(320);
      expect(position === "bottom" ? panelRect.top : panelRect.bottom).toBeCloseTo(
        position === "bottom" ? chatRect.bottom : chatRect.top,
        0,
      );
    });
    await expect
      .element(page.getByRole("button", { name: "Files", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  };

  await choosePosition("Bottom");
  await assertStacked("bottom");
  const initialHeight = panel().getBoundingClientRect().height;
  const divider = page.getByRole("separator", { name: "Resize workspace panel" });
  await expect.element(divider).toHaveAttribute("aria-orientation", "horizontal");
  await act(() => divider.element().focus());
  await userEvent.keyboard("{ArrowUp}");
  const resizedHeight = initialHeight + 16;
  await vi.waitFor(() =>
    expect(panel().getBoundingClientRect().height).toBeCloseTo(resizedHeight, 0),
  );
  expect(localStorage.getItem(heightKey)).toBe(String(resizedHeight));

  await choosePosition("Top");
  await assertStacked("top");
  expect(panel().getBoundingClientRect().height).toBeCloseTo(resizedHeight, 0);
  await vi.waitFor(() => expect(readBrowserClientSettings()?.chatPanelPosition).toBe("top"));

  await page.getByRole("button", { name: "Maximize panel" }).click();
  await vi.waitFor(() => {
    expect(chat().getBoundingClientRect().height).toBe(0);
    expect(panel().getBoundingClientRect().height).toBeCloseTo(
      panel().parentElement!.clientHeight,
      0,
    );
  });
  await page.getByRole("button", { name: "Restore panel size" }).click();
  await assertStacked("top");

  const toggle = page.getByRole("button", { name: "Toggle workspace panel", exact: true });
  await toggle.click();
  await vi.waitFor(() => expect(panel()).toBeNull());
  await toggle.click();
  await assertStacked("top");
  expect(panel().getBoundingClientRect().height).toBeCloseTo(resizedHeight, 0);

  await page.viewport(900, 600);
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  await page.viewport(900, 1280);
  await assertStacked("top");
  expect(panel().getBoundingClientRect().height).toBeCloseTo(resizedHeight, 0);

  await choosePosition("Right");
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.chatPanelPosition).toBe("right"));
});

it("can keep the thread sidebar beside chat while the stacked panel uses the whole window", async () => {
  await page.viewport(1080, 1600);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const thread = threadWithHistory("thread-scoped-sidebar", 1);
  using _environment = installFakeEnvironment([thread]);
  const openKey = "chat_thread_sidebar_open";
  const widthKey = "chat_thread_sidebar_width";
  const settingsKey = "t3code:client-settings:v1";
  const previous = [openKey, widthKey, settingsKey].map(
    (key) => [key, localStorage.getItem(key)] as const,
  );
  localStorage.setItem(openKey, "true");
  localStorage.setItem(widthKey, "256");
  using _storage = {
    [Symbol.dispose]: () => {
      for (const [key, value] of previous) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    },
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    chatPanelPosition: "bottom",
    panelAnimationDurationMs: 150,
  });
  useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "files");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const workspace = () => document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
  const sidebar = () => document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
  const chat = () => document.querySelector<HTMLElement>("[data-chat-column]")!;
  const panel = () => document.querySelector<HTMLElement>('[data-preview-panel-mode="inline"]')!;
  const rect = (element: HTMLElement) => element.getBoundingClientRect();
  const choosePosition = async (name: string) => {
    await page.getByRole("button", { name: "Chat panel position", exact: true }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  const toggleScope = async () => {
    await page.getByRole("button", { name: "Chat panel position", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Thread sidebar in chat only" }).click();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  const assertScoped = async (position: "bottom" | "top") => {
    await vi.waitFor(() => {
      expect(panel()?.dataset.previewPanelPosition).toBe(position);
      const windowRect = rect(workspace());
      const panelRect = rect(panel());
      const sidebarRect = rect(sidebar());
      const chatRect = rect(chat());
      expect(panelRect.width).toBeCloseTo(windowRect.width, 0);
      expect(panelRect.height).toBeGreaterThanOrEqual(240);
      expect(chatRect.height).toBeGreaterThan(0);
      expect(sidebarRect.width).toBeGreaterThan(0);
      expect(chatRect.left).toBeCloseTo(sidebarRect.right, 0);
      expect(sidebarRect.top).toBeCloseTo(chatRect.top, 0);
      expect(sidebarRect.height).toBeCloseTo(chatRect.height, 0);
      expect(position === "bottom" ? panelRect.top : panelRect.bottom).toBeCloseTo(
        position === "bottom" ? chatRect.bottom : chatRect.top,
        0,
      );
      expect(
        document.querySelector("[data-sidebar-control]")!.getBoundingClientRect().top,
      ).toBeCloseTo(chatRect.top, 0);
    });
  };

  await expect.element(page.getByRole("button", { name: "Files", exact: true })).toBeVisible();
  expect(rect(panel()).width).toBeCloseTo(rect(chat()).width, 0);
  expect(rect(sidebar()).height).toBeCloseTo(rect(workspace()).height, 0);
  await toggleScope();
  await assertScoped("bottom");

  const rail = document.querySelector<HTMLElement>('[data-sidebar="rail"]')!;
  const railX = rect(rail).left + 4;
  const initialWidth = rect(sidebar()).width;
  const pointer = {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
  };
  using _capture = vi.spyOn(rail, "setPointerCapture").mockImplementation(() => {});
  await act(() => {
    rail.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: railX }));
    rail.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: railX + 40 }));
  });
  await vi.waitFor(() => expect(rect(sidebar()).width).toBeCloseTo(initialWidth + 40, 0));
  await assertScoped("bottom");
  await act(() =>
    rail.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: railX + 40 })),
  );

  const initialHeight = rect(panel()).height;
  const divider = page.getByRole("separator", { name: "Resize workspace panel" });
  await act(() => divider.element().focus());
  await userEvent.keyboard("{ArrowUp}");
  await vi.waitFor(() => expect(rect(panel()).height).toBeCloseTo(initialHeight + 16, 0));
  await assertScoped("bottom");

  await choosePosition("Top");
  await assertScoped("top");
  const trigger = page.getByRole("button", { name: "Toggle main sidebar", exact: true });
  await trigger.click();
  await vi.waitFor(() => expect(rect(chat()).width).toBeCloseTo(rect(workspace()).width, 0));
  await trigger.click();
  await assertScoped("top");

  await page.getByRole("button", { name: "Maximize panel" }).click();
  await vi.waitFor(() => {
    expect(rect(chat()).height).toBe(0);
    expect(rect(panel()).width).toBeCloseTo(rect(workspace()).width, 0);
    expect(rect(panel()).height).toBeCloseTo(rect(workspace()).height, 0);
    expect(getComputedStyle(sidebar()).visibility).toBe("hidden");
  });
  await page.getByRole("button", { name: "Restore panel size" }).click();
  await assertScoped("top");

  const panelToggle = page.getByRole("button", { name: "Toggle workspace panel", exact: true });
  await panelToggle.click();
  await vi.waitFor(() => {
    expect(panel()).toBeNull();
    expect(rect(sidebar()).height).toBeCloseTo(rect(workspace()).height, 0);
  });
  await panelToggle.click();
  await assertScoped("top");

  await page.viewport(1080, 600);
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  expect(getComputedStyle(workspace()).display).toBe("flex");
  await page.viewport(1080, 1600);
  await assertScoped("top");

  await choosePosition("Right");
  await vi.waitFor(() => {
    expect(panel()?.dataset.previewPanelPosition).toBe("right");
    expect(rect(panel()).left).toBeCloseTo(rect(chat()).right, 0);
    expect(rect(sidebar()).height).toBeCloseTo(rect(workspace()).height, 0);
  });
  await choosePosition("Top");
  await assertScoped("top");
  await toggleScope();
  await vi.waitFor(() => {
    expect(rect(panel()).width).toBeCloseTo(rect(chat()).width, 0);
    expect(rect(sidebar()).height).toBeCloseTo(rect(workspace()).height, 0);
  });
});
