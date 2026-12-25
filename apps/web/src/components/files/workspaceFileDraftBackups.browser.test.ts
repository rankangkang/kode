import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { createWorkspaceFileDraftBackups } from "./workspaceFileDraftBackups";

it("recovers the latest dirty contents after a new client opens the database", async () => {
  const name = "test-workspace-drafts";
  const backups = createWorkspaceFileDraftBackups(name);
  const target = {
    environmentId: EnvironmentId.make("env"),
    cwd: "/project",
    relativePath: "file.txt",
  };
  const first = { ...target, baseRevision: "original", contents: "first draft" };
  const latest = { ...first, contents: "latest draft" };
  const other = { ...first, cwd: "/other-worktree" };
  backups.set(target, first);
  backups.set(other, other);
  backups.set(target, latest);
  expect(await backups.flush()).toBe(true);
  expect(backups.hasPendingChanges()).toBe(false);

  const reopened = createWorkspaceFileDraftBackups(name);
  expect(await reopened.load()).toEqual(expect.arrayContaining([latest, other]));
  reopened.set(target, null);
  expect(await reopened.flush()).toBe(true);
  expect(await createWorkspaceFileDraftBackups(name).load()).toEqual([other]);
  reopened.set(other, null);
  expect(await reopened.flush()).toBe(true);
});
