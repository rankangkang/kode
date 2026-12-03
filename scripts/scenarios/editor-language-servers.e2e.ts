import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Editor opens its settings and shares editing preferences with the toolbar",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("Language tools", {
      "entry.ts": "export const value = 42;",
    });
    const thread = await t3.thread({ project, title: "Language tools", messages: ["Start"] });
    await t3.open(thread);
    await screen.getByText("fixture turn complete", { exact: false }).waitFor();
    await browser.keyboard.press("ControlOrMeta+k");
    const palette = screen.getByRole("dialog", "Command palette");
    await palette.getByRole("combobox").fill("> Open Editor");
    await palette.getByText("Open Editor", { exact: true }).tap();
    await screen.getByRole("button", "Editor actions and preferences").tap();
    await screen.getByText("Language servers…", { exact: true }).tap();
    const inventory = browser.locator("#language-servers");
    await expect(browser.locator("#editor-editing")).toBeVisible();
    await expect(inventory.getByText("TypeScript / JavaScript · TypeScript-Go")).toBeVisible();
    await expect(inventory.getByText("Bundled", { exact: true })).toBeVisible();
    await expect(inventory.getByText("Python · Pyright")).toBeVisible();
    await app.screenshot("language-servers");
    const wordWrap = screen.getByRole("switch", "Word wrap");
    await expect(wordWrap).toHaveAttribute("aria-checked", "false");
    await wordWrap.tap();
    await browser.keyboard.press("Escape");
    await screen.getByRole("button", "Editor actions and preferences").tap();
    await expect(screen.getByRole("menuitemcheckbox", "Word wrap")).toHaveAttribute(
      "aria-checked",
      "true",
    );
  },
);
