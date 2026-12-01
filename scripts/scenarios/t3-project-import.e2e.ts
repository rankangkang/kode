import * as NodeSqlite from "node:sqlite";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

test(
  "Import from T3 Code adds the saved projects to Kode",
  WEB,
  async ({ t3, app, screen, browser }) => {
    await t3.project("existing-project");
    const { source, workspace, targetDb } = await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectory({ directory: T3_HOME, prefix: "import-source-" });
        const directory = path.join(root, "userdata");
        const workspace = path.join(root, "imported-project");
        const unselected = path.join(root, "unselected-project");
        const scratch = path.join(root, "scratch");
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.makeDirectory(workspace);
        yield* fs.makeDirectory(unselected);
        yield* fs.makeDirectory(scratch);
        yield* Effect.sync(() => {
          const db = new NodeSqlite.DatabaseSync(path.join(directory, "statev2.sqlite"));
          try {
            db.exec(`CREATE TABLE projection_projects (
          project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT,
          created_at TEXT, deleted_at TEXT
        )`);
            const insert = db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, NULL)");
            insert.run("source-project", "imported-project", workspace, "2026-01-01T00:00:00.000Z");
            insert.run("unselected", "unselected-project", unselected, "2026-01-01T00:00:00.000Z");
            insert.run("scratch", "No project", scratch, "2026-01-01T00:00:00.000Z");
          } finally {
            db.close();
          }
        });
        return {
          source: directory,
          workspace,
          targetDb: path.join(T3_HOME, "userdata", "statev2.sqlite"),
        };
      }),
    );

    await t3.open("/settings/general");
    const search = screen.getByRole("combobox", "Search settings");
    await search.fill("Import from T3 Code");
    await search.press("Enter");
    await expect(browser.locator("#import-t3-code-settings")).toBeFocused();
    const dialog = screen.getByRole("region", "Import from T3 Code");
    await dialog.getByRole("textbox", "Source directory").fill(source);
    await dialog.getByRole("button", "Scan", { exact: true }).tap();
    const projects = dialog.getByRole("checkbox", "Projects");
    const scratch = dialog.getByRole("checkbox", "No project");
    // The scenario's primary data directory is inside the source checkout, where scratch is unavailable.
    await expect(scratch).toBeDisabled();
    await expect(projects).toBeChecked();
    await dialog.getByRole("checkbox", "unselected-project").tap();
    await expect(projects).toHaveAttribute("aria-checked", "mixed");
    await projects.tap();
    await expect(projects).toBeChecked();
    await expect(scratch).toBeDisabled();
    await projects.tap();
    await expect(dialog.getByRole("button", "Import selected items")).toBeDisabled();
    await dialog.getByRole("checkbox", "imported-project").tap();
    await app.screenshot("projects-found");
    await dialog.getByRole("button", "Import selected items").tap();
    await expect(dialog.getByText("1 imported")).toBeVisible();
    const db = new NodeSqlite.DatabaseSync(targetDb, { readOnly: true, timeout: 100 });
    try {
      const project = db
        .prepare(
          "SELECT project_id FROM projection_projects WHERE workspace_root = ? AND deleted_at IS NULL",
        )
        .get(workspace);
      if (typeof project?.project_id === "string") t3.trackProject(project.project_id);
    } finally {
      db.close();
    }
    await app.screenshot("projects-imported");
    await expect(dialog.getByRole("link", "Import agent sessions")).toBeVisible();
    await screen.getByRole("button", "Browser", { exact: true }).tap();
    await screen.getByRole("button", "Project scope: All projects").tap();
    await expect(
      screen.getByRole("menuitemradio").filter({ hasText: "imported-project" }),
    ).toBeVisible();
    await expect(
      screen.getByRole("menuitemradio").filter({ hasText: "unselected-project" }),
    ).not.toBeVisible();
  },
);
