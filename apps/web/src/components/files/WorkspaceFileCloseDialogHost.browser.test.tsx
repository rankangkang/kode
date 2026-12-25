import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";

vi.mock("./workspaceFileDisk", async () => {
  const { createWorkspaceFileSaves } = await import("./workspaceFileSaves");
  return {
    workspaceFileDraftBackups: { flush: async () => true },
    workspaceFileSaves: createWorkspaceFileSaves({
      debounceMs: 500,
      canSave: () => true,
      subscribeWritable: () => () => {},
      write: async () => ({ revision: "saved" }),
      read: async () => undefined,
      onSaved: () => {},
    }),
  };
});

import { workspaceFileSaves } from "./workspaceFileDisk";
import { workspaceFileSaveKey } from "./workspaceFileSaves";
import { confirmWorkspaceFileClose, prepareWorkspaceWindowClose } from "./workspaceFileClose";
import { WorkspaceFileCloseDialogHost } from "./WorkspaceFileCloseDialogHost";

it.each(["Cancel", "Don't Save", "Save"] as const)(
  "handles %s when closing a dirty file",
  async (choice) => {
    const target = {
      environmentId: EnvironmentId.make("test"),
      cwd: "/project",
      relativePath: `${choice}.txt`,
    };
    workspaceFileSaves.change(target, { revision: "base", contents: "original" }, "unsaved", {
      autoSave: false,
    });
    await using _screen = await render(<WorkspaceFileCloseDialogHost />);
    let close: Promise<boolean> | undefined;
    await act(() => {
      close = confirmWorkspaceFileClose([target]);
    });
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole("heading"))
      .toHaveTextContent(`Save changes to ${target.relativePath}?`);
    await dialog.getByRole("button", { name: choice, exact: true }).click();
    await expect(close).resolves.toBe(choice !== "Cancel");
    expect(
      workspaceFileSaves.store.getState().get(workspaceFileSaveKey(target))?.draft ?? null,
    ).toBe(choice === "Cancel" ? "unsaved" : null);
    workspaceFileSaves.discardForClose(target);
  },
);

it("backs up dirty files on quit without asking to write them", async () => {
  const target = {
    environmentId: EnvironmentId.make("test"),
    cwd: "/project",
    relativePath: "quit.txt",
  };
  workspaceFileSaves.change(target, { revision: "base", contents: "original" }, "unsaved", {
    autoSave: false,
  });
  await using _screen = await render(<WorkspaceFileCloseDialogHost />);
  await expect(prepareWorkspaceWindowClose("quit")).resolves.toBe(true);
  expect(workspaceFileSaves.store.getState().get(workspaceFileSaveKey(target))?.draft).toBe(
    "unsaved",
  );
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  workspaceFileSaves.discardForClose(target);
});
