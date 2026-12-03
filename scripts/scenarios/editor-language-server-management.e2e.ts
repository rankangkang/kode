import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Editor manages a custom language server without restarting the environment",
  WEB,
  async ({ t3, app, screen }) => {
    await t3.open("/settings/editor");
    await screen.getByText("PHP · Intelephense", { exact: true }).waitFor();
    await screen.getByText("Java · Eclipse JDT LS", { exact: true }).waitFor();
    await screen.getByRole("button", "Add custom server").tap();
    const add = screen.getByRole("dialog", "Add language server");
    await add.getByRole("textbox", "Display name").fill("Demo LSP");
    await add.getByRole("textbox", "Language ID").fill("demo");
    await add.getByRole("textbox", "File extensions").fill(".demo");
    await add.getByRole("textbox", "Executable path").fill(process.execPath);
    await add.getByRole("textbox", "Arguments (optional)").fill("--stdio");
    await app.screenshot("add-language-server");
    await add.getByRole("button", "Add server").tap();
    await screen.getByText("Demo LSP", { exact: true }).waitFor();
    await screen.getByRole("button", "Manage Demo LSP").tap();
    await screen.getByRole("menuitem", "Edit server").tap();
    const edit = screen.getByRole("dialog", "Edit language server");
    await expect(edit.getByRole("textbox", "Arguments (optional)")).toHaveValue("--stdio");
    await edit.getByRole("textbox", "Display name").fill("Renamed LSP");
    await edit.getByRole("button", "Save changes").tap();
    const enabled = screen.getByRole("switch", "Enable Renamed LSP");
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await enabled.tap();
    await expect(enabled).toHaveAttribute("aria-checked", "false");
    await t3.open("/settings/editor");
    await expect(enabled).toHaveAttribute("aria-checked", "false");
    await enabled.tap();
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await screen.getByRole("button", "Manage Renamed LSP").tap();
    await screen.getByRole("menuitem", "Remove server").tap();
    await screen.getByRole("button", "Confirm").tap();
    await expect(screen.getByText("Renamed LSP", { exact: true })).toBeHidden();
  },
);
