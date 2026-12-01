import * as NodeSqlite from "node:sqlite";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { startSecondServer } from "./second-server.ts";
import { run } from "./shell.ts";
import { runPromise, test, WEB } from "./t3.ts";

test(
  "T3 project import registers selected folders only on the chosen remote environment",
  WEB,
  async ({ t3, app, screen }) => {
    await t3.project("primary-existing");
    // Unlike the primary dev home, this home is outside a git worktree and can create No project.
    const secondHome = await runPromise(
      FileSystem.FileSystem.pipe(
        Effect.flatMap((fs) =>
          fs.makeTempDirectory({ prefix: "kode-remote-import-" }).pipe(Effect.flatMap(fs.realPath)),
        ),
      ),
    );
    const server = startSecondServer(app.baseUrl ?? "", secondHome);
    try {
      const { host, token } = await server.ready;
      const { source, workspace, unselected, localDb, remoteDb } = await runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectory({
            directory: secondHome,
            prefix: "import-source-",
          });
          const directory = path.join(root, "userdata");
          const workspace = path.join(root, "remote-import");
          const unselected = path.join(root, "remote-unselected");
          const container = path.join(root, "worktree-container");
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.makeDirectory(workspace);
          yield* fs.makeDirectory(unselected);
          yield* fs.makeDirectory(path.join(root, "scratch"));
          yield* fs.makeDirectory(container);
          const git = (cwd: string, ...args: string[]) =>
            run(
              "git",
              ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args],
              { cwd },
            );
          yield* git(workspace, "init", "-b", "main");
          yield* fs.writeFileString(path.join(workspace, "README.md"), "fixture");
          yield* git(workspace, "add", "README.md");
          yield* git(workspace, "commit", "-m", "fixture");
          yield* git(root, "clone", "--bare", workspace, path.join(container, ".bare"));
          yield* fs.writeFileString(path.join(container, ".git"), "gitdir: ./.bare\n");
          yield* git(container, "worktree", "add", "checkout", "main");
          yield* fs.writeFileString(
            path.join(directory, "client-settings.json"),
            '{"language":"ja"}',
          );
          yield* Effect.sync(() => {
            const db = new NodeSqlite.DatabaseSync(path.join(directory, "statev2.sqlite"));
            try {
              db.exec(`CREATE TABLE projection_projects (
                project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT,
                created_at TEXT, deleted_at TEXT
              )`);
              const insert = db.prepare(
                "INSERT INTO projection_projects VALUES (?, ?, ?, ?, NULL)",
              );
              insert.run("chosen", "Remote import", workspace, "2026-01-01T00:00:00.000Z");
              insert.run("unchosen", "Remote unselected", unselected, "2026-01-01T00:00:00.000Z");
              insert.run(
                "container",
                "Remote worktree container",
                container,
                "2026-01-01T00:00:00.000Z",
              );
              insert.run(
                "missing",
                "Remote missing",
                path.join(root, "missing"),
                "2026-01-01T00:00:00.000Z",
              );
              insert.run(
                "scratch",
                "No project",
                path.join(root, "scratch"),
                "2026-01-01T00:00:00.000Z",
              );
            } finally {
              db.close();
            }
          });
          return {
            source: directory,
            workspace,
            unselected,
            localDb: path.join(T3_HOME, "userdata", "statev2.sqlite"),
            remoteDb: path.join(secondHome, "userdata", "statev2.sqlite"),
          };
        }),
      );

      await t3.open("/settings/connections");
      await screen.getByRole("button", "Add environment").tap();
      const add = screen.getByRole("dialog", "Add Environment");
      await add.getByPlaceholder("backend.example.com").fill(host);
      await add.getByPlaceholder("PAIRCODE").fill(token);
      await add.getByRole("button", "Add environment").tap();
      await expect(add).toBeHidden({ timeout: 60_000 });
      await expect(screen.getByText("Backend added")).toBeVisible();

      await t3.open("/settings/general");
      await screen.getByRole("button", "Import from T3 Code", { exact: true }).tap();
      const dialog = screen.getByRole("region", "Import from T3 Code");
      await dialog.getByRole("combobox", "Environment").tap();
      await screen
        .getByRole("option")
        .filter({ hasText: new URL(host).host })
        .tap();
      await expect(dialog.getByRole("button", "Scan", { exact: true })).toBeEnabled();
      await dialog.getByRole("textbox", "Source directory").fill(source);
      await dialog.getByRole("button", "Scan", { exact: true }).tap();
      await expect(dialog.getByRole("checkbox", "Remote import")).toBeChecked();
      await expect(dialog.getByRole("checkbox", "Remote missing")).toBeDisabled();
      await app.screenshot("remote-project-eligibility");
      await expect(dialog.getByRole("checkbox", "Remote worktree container")).toBeDisabled();
      await expect(dialog.getByRole("checkbox", "No project")).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await expect(dialog.getByRole("checkbox", "No project")).toBeEnabled();
      await expect(dialog.getByRole("checkbox", "Interface and chat preferences")).toBeHidden();
      await dialog.getByRole("checkbox", "Remote unselected").tap();
      await app.screenshot("remote-project-selection");
      await dialog.getByRole("button", "Import selected items").tap();
      await expect(dialog.getByText("1 imported")).toBeVisible();

      const registered = (database: string, directory: string) => {
        const db = new NodeSqlite.DatabaseSync(database, { readOnly: true, timeout: 100 });
        try {
          return db
            .prepare(
              "SELECT project_id FROM projection_projects WHERE workspace_root = ? AND deleted_at IS NULL",
            )
            .all(directory).length;
        } finally {
          db.close();
        }
      };
      expect(registered(remoteDb, workspace)).toBe(1);
      expect(registered(remoteDb, unselected)).toBe(0);
      expect(registered(localDb, workspace)).toBe(0);
      await app.screenshot("remote-project-imported");
      await dialog.getByRole("button", "Scan", { exact: true }).tap();
      await expect(dialog.getByRole("checkbox", "Remote import")).toBeDisabled();
      await expect(dialog.getByText("Already added")).toBeVisible();
      await dialog.getByRole("checkbox", "Remote unselected").tap();
      await dialog.getByRole("checkbox", "No project").tap();
      await dialog.getByRole("button", "Import selected items").tap();
      await expect(dialog.getByText("1 imported")).toBeVisible();
      const remoteScratch = await runPromise(
        Path.Path.pipe(Effect.map((path) => path.join(secondHome, "scratch"))),
      );
      expect(registered(remoteDb, remoteScratch)).toBe(1);
      expect(registered(remoteDb, unselected)).toBe(0);
      await dialog.getByRole("link", "Import agent sessions").tap();
      await expect(screen.getByRole("heading", "Welcome to Kode")).toBeVisible();
    } finally {
      await server.stop();
      await runPromise(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((fs) => fs.remove(secondHome, { recursive: true, force: true })),
        ),
      );
    }
  },
);
