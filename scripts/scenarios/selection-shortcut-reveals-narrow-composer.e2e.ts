import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Selection shortcuts reveal the collapsed composer on a narrow screen",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await browser.setViewport({ width: 375, height: 700 });
    const project = await t3.project("demo");
    await t3.open();
    await expect
      .poll(
        () =>
          browser.evaluate(
            () =>
              (
                window as Window & { t3dev?: { replayScenarios: () => string[] } }
              ).t3dev?.replayScenarios() ?? [],
          ),
        { timeout: 30_000 },
      )
      .toContain("multi-turn");
    const thread = await t3.thread({ project, title: "Selection review", messages: ["Start"] });
    await t3.open(thread);
    const composer = browser.locator("[data-chat-composer-mobile-collapsed]");
    const editor = screen.getByTestId("composer-editor");
    await expect(composer).toHaveAttribute("data-chat-composer-mobile-collapsed", "true");
    await screen.getByText("first fixture turn complete", { exact: true }).tap();

    await browser.keyboard.press("Alt+Shift+l");
    await app.screenshot("focus-composer");
    await expect(composer).toHaveAttribute("data-chat-composer-mobile-collapsed", "false");
    await expect(editor).toBeFocused();

    await screen.getByRole("button", "Toggle terminal drawer").tap();
    const terminal = browser.locator('[aria-label="Terminal input"][data-workspace-focus-default]');
    await terminal.waitFor();
    await terminal.focus();
    await expect(composer).toHaveAttribute("data-chat-composer-mobile-collapsed", "true");
    const mac = await browser.evaluate(() => navigator.platform.startsWith("Mac"));
    const selectAll = mac ? "Meta+a" : "Control+Shift+a";
    const copy = mac ? "Meta+Shift+c" : "Control+Shift+c";
    await browser.evaluate(() => {
      window.addEventListener("copy", (event) => {
        document.body.dataset.terminalCopy = event.clipboardData?.getData("text/plain") ?? "";
      });
      return null;
    });
    const readTerminalText = async () => {
      await browser.evaluate(() => {
        delete document.body.dataset.terminalCopy;
        return null;
      });
      await terminal.focus();
      await browser.keyboard.press(selectAll);
      await browser.keyboard.press(copy);
      return browser.evaluate(() => document.body.dataset.terminalCopy?.trim() ?? "");
    };
    // The surface mounts before its PTY has any output. Wait for actual text.
    await expect.poll(readTerminalText, { timeout: 15_000 }).not.toBe("");
    // Use a deterministic screen instead of capturing the local shell's prompt.
    await browser.keyboard.type("sh -c 'printf \"\\033cSelected output\\n\"; read -r line'\n");
    await expect
      .poll(readTerminalText, { timeout: 15_000 })
      .toMatch(/(?:^|\n)Selected output(?:\n|$)/);
    await browser.keyboard.press(selectAll);
    await browser.keyboard.press("Alt+Shift+l");
    await app.screenshot("terminal-quote");
    await expect(composer).toHaveAttribute("data-chat-composer-mobile-collapsed", "false");
    await expect(editor).toBeFocused();
    await expect(editor).toContainText(/lines? \d/);
  },
);
