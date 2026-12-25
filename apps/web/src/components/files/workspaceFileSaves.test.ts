import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import {
  createWorkspaceFileSaves,
  workspaceFileSaveKey,
  type WorkspaceFileDraft,
  type FileSaveTarget,
  type WorkspaceFileVersion,
} from "./workspaceFileSaves";

const target = {
  environmentId: EnvironmentId.make("local"),
  cwd: "/project",
  relativePath: "file.txt",
};
const key = workspaceFileSaveKey(target);
const baseline = { revision: "base", contents: "initial" };
const edited = "my edits";
const ignoreWritable = () => () => {};

function fakeTime(): Disposable {
  vi.useFakeTimers();
  return {
    [Symbol.dispose]: () => {
      vi.useRealTimers();
    },
  };
}

function setup(onDraftChange?: (target: FileSaveTarget, draft: WorkspaceFileDraft | null) => void) {
  let disk = baseline;
  let sequence = 0;
  let writable = true;
  const writableListeners = new Set<() => void>();
  const write = vi.fn(async (_target, contents: string, expected: string) => {
    if (disk.revision !== expected) return "conflict" as const;
    disk = { revision: `saved-${++sequence}`, contents };
    return { revision: disk.revision };
  });
  const saves = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => writable,
    subscribeWritable: (_target, listener) => {
      writableListeners.add(listener);
      return () => writableListeners.delete(listener);
    },
    write,
    read: async () => disk,
    onSaved: () => {},
    ...(onDraftChange ? { onDraftChange } : {}),
  });
  return {
    ...saves,
    write,
    writableListeners,
    setWritable: (value: boolean) => {
      const regained = value && !writable;
      writable = value;
      if (regained) for (const listener of writableListeners) listener();
    },
    replaceDisk: (value: WorkspaceFileVersion) => {
      disk = value;
    },
    disk: () => disk,
    state: () => saves.store.getState().get(key),
  };
}

it("does not close before a confirmed manual save and clears the backup", async () => {
  using _time = fakeTime();
  const backup = vi.fn();
  const saves = setup(backup);
  saves.change(target, baseline, edited, { autoSave: false });
  expect(backup).toHaveBeenLastCalledWith(target, {
    ...target,
    baseRevision: "base",
    contents: edited,
  });
  let finish: ((result: { revision: string }) => void) | undefined;
  saves.write.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const closing = saves.saveForClose(target);
  expect(saves.state()?.status).toBe("saving");
  expect(saves.discardForClose(target)).toBe(false);
  finish!({ revision: "saved" });
  await expect(closing).resolves.toBe(true);
  expect(saves.state()).toBeUndefined();
  expect(backup).toHaveBeenLastCalledWith(target, null);
});

it("keeps a dirty file and its original backup on close when the disk changed", async () => {
  using _time = fakeTime();
  const backup = vi.fn();
  const saves = setup(backup);
  saves.change(target, baseline, edited, { autoSave: false });
  saves.replaceDisk({ revision: "external", contents: "agent edit" });
  await expect(saves.saveForClose(target)).resolves.toBe(false);
  expect(saves.state()).toMatchObject({ status: "conflict", draft: edited, promptOpen: true });
  expect(backup).toHaveBeenLastCalledWith(target, {
    ...target,
    baseRevision: "base",
    contents: edited,
  });
  expect(saves.disk().contents).toBe("agent edit");
});

it("restores a manual draft without writing or rebasing it and discards it without touching disk", async () => {
  using _time = fakeTime();
  const backup = vi.fn();
  const saves = setup(backup);
  saves.restore({ ...target, baseRevision: "base", contents: edited });
  const external = { revision: "external", contents: "agent edit" };
  saves.replaceDisk(external);
  await vi.runAllTimersAsync();
  expect(saves.dirtyTargets()).toEqual([target]);
  expect(saves.state()).toMatchObject({ draft: edited, autoSave: false, status: "pending" });
  expect(saves.write).not.toHaveBeenCalled();
  await expect(saves.saveForClose(target)).resolves.toBe(false);
  expect(saves.write).toHaveBeenCalledExactlyOnceWith(target, edited, "base");
  expect(saves.discardForClose(target)).toBe(true);
  expect(saves.dirtyTargets()).toEqual([]);
  expect(backup).toHaveBeenLastCalledWith(target, null);
  expect(saves.disk()).toEqual(external);
});

it("marks an undo to the original contents clean without a write", async () => {
  using _time = fakeTime();
  const backup = vi.fn();
  const saves = setup(backup);
  saves.change(target, baseline, edited, { autoSave: false });
  saves.change(target, baseline, baseline.contents, { autoSave: false });
  await vi.runAllTimersAsync();
  expect(saves.state()).toBeUndefined();
  expect(saves.write).not.toHaveBeenCalled();
  expect(backup).toHaveBeenLastCalledWith(target, null);
});

it("does not close a draft if writing fails or permission is missing", async () => {
  using _time = fakeTime();
  const saves = setup();
  saves.change(target, baseline, edited, { autoSave: false });
  saves.setWritable(false);
  await expect(saves.saveForClose(target)).resolves.toBe(false);
  expect(saves.write).not.toHaveBeenCalled();
  saves.setWritable(true);
  saves.write.mockRejectedValueOnce(new Error("offline"));
  await expect(saves.saveForClose(target)).resolves.toBe(false);
  expect(saves.state()).toMatchObject({ draft: edited, status: "error" });
});

it("keeps the original save baseline after a disk refresh and adopts the reviewed version", async () => {
  using _time = fakeTime();
  const editor = setup();
  const external = { revision: "external", contents: "agent edit" };
  const latestDraft = "my edits after the refresh";
  editor.change(target, baseline, edited);
  editor.replaceDisk(external);
  editor.change(target, external, latestDraft);
  await vi.runAllTimersAsync();

  expect(editor.disk()).toEqual(external);
  expect(editor.write).toHaveBeenCalledWith(target, latestDraft, baseline.revision);
  expect(editor.state()).toMatchObject({
    draft: latestDraft,
    status: "conflict",
    promptOpen: true,
    reviewed: external,
  });
  editor.flush(target);
  expect(editor.write).toHaveBeenCalledTimes(1);
  await vi.runAllTimersAsync();

  editor.adoptDisk(target, external.revision);
  expect(editor.state()).toBeUndefined();
  await vi.runAllTimersAsync();
  expect(editor.disk()).toEqual(external);
  expect(editor.state()).toBeUndefined();
  expect(editor.write).toHaveBeenCalledTimes(1);
});

it("keeps drafts when auto-save is off but still allows an explicit flush", async () => {
  using _time = fakeTime();
  const editor = setup();
  editor.change(target, baseline, edited, { autoSave: false });
  await vi.advanceTimersByTimeAsync(500);

  expect(editor.write).not.toHaveBeenCalled();
  expect(editor.state()).toMatchObject({ draft: edited, status: "pending", autoSave: false });

  editor.flush(target);
  await vi.runAllTimersAsync();
  expect(editor.write).toHaveBeenCalledOnce();
  expect(editor.state()).toBeUndefined();
});

it("shares one draft and one versioned write when another file surface edits it", async () => {
  using _time = fakeTime();
  const saves = setup();
  saves.change(target, baseline, "draft from Editor", { autoSave: false });
  await vi.advanceTimersByTimeAsync(500);
  expect(saves.write).not.toHaveBeenCalled();

  const filesTarget = { ...target };
  expect(saves.store.getState().get(workspaceFileSaveKey(filesTarget))?.draft).toBe(
    "draft from Editor",
  );
  saves.change(filesTarget, baseline, "draft updated in Files");
  await vi.runAllTimersAsync();

  expect(saves.write).toHaveBeenCalledExactlyOnceWith(
    filesTarget,
    "draft updated in Files",
    "base",
  );
  expect(saves.disk().contents).toBe("draft updated in Files");
  expect(saves.state()).toBeUndefined();
});

it("formats Editor drafts on save without formatting later Files edits", async () => {
  using _time = fakeTime();
  const saves = setup();
  const format = vi.fn(async (_path: string, contents: string) => `formatted ${contents}`);
  saves.change(target, baseline, "editor draft", { autoSave: false, format });
  await vi.runAllTimersAsync();
  expect(saves.write).not.toHaveBeenCalled();
  saves.flush(target);
  await vi.runAllTimersAsync();
  expect(saves.disk().contents).toBe("formatted editor draft");
  expect(format).toHaveBeenCalledOnce();

  saves.change(target, saves.disk(), "second editor draft", { autoSave: false, format });
  saves.change(target, saves.disk(), "unformatted Files edit");
  await vi.runAllTimersAsync();
  expect(saves.disk().contents).toBe("unformatted Files edit");
  expect(format).toHaveBeenCalledOnce();
});

it("publishes a confirmed version without retaining a stale saved overlay in the queue", async () => {
  using _time = fakeTime();
  const onSaved = vi.fn();
  const saves = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => true,
    subscribeWritable: ignoreWritable,
    write: async () => ({ revision: "saved" }),
    read: async () => undefined,
    onSaved,
  });
  saves.change(target, baseline, edited);
  await vi.runAllTimersAsync();
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(target, {
    revision: "saved",
    contents: edited,
  });
  expect(saves.store.getState().get(key)).toBeUndefined();
});

it("releases a closed frame's formatter and uses the new frame on an explicit save", async () => {
  using _time = fakeTime();
  const saves = setup();
  const oldFormat = vi.fn(async (_path: string, contents: string) => `old ${contents}`);
  saves.change(target, baseline, edited, { autoSave: false, format: oldFormat });
  saves.releaseFormatter(oldFormat);
  saves.flush(target);
  await vi.runAllTimersAsync();
  expect(oldFormat).not.toHaveBeenCalled();
  expect(saves.disk().contents).toBe(edited);

  saves.change(target, saves.disk(), "reopened draft", { autoSave: false });
  const newFormat = vi.fn(async (_path: string, contents: string) => `new ${contents}`);
  saves.flush(target, newFormat);
  await vi.runAllTimersAsync();
  expect(saves.disk().contents).toBe("new reopened draft");
});

it("resumes auto-saving a guarded draft when write access returns and releases its listener", async () => {
  using _time = fakeTime();
  const saves = setup();
  saves.setWritable(false);
  saves.change(target, baseline, edited);
  await vi.runAllTimersAsync();
  expect(saves.write).not.toHaveBeenCalled();
  expect(saves.state()?.draft).toBe(edited);

  saves.setWritable(true);
  await vi.runAllTimersAsync();
  expect(saves.write).toHaveBeenCalledExactlyOnceWith(target, edited, baseline.revision);
  expect(saves.state()).toBeUndefined();
  expect(saves.writableListeners.size).toBe(0);
});

it("does not save a manual draft just because write access returns", async () => {
  using _time = fakeTime();
  const saves = setup();
  saves.setWritable(false);
  saves.change(target, baseline, edited, { autoSave: false });
  await vi.runAllTimersAsync();
  saves.setWritable(true);
  await vi.runAllTimersAsync();
  expect(saves.write).not.toHaveBeenCalled();
  expect(saves.state()?.draft).toBe(edited);
  expect(await saves.discardChanges(target)).toBe(true);
  expect(saves.writableListeners.size).toBe(0);
});

it("reschedules a pending draft when auto-save is turned back on", async () => {
  using _time = fakeTime();
  const editor = setup();
  editor.change(target, baseline, edited);
  editor.setAutoSave(target, false);
  await vi.advanceTimersByTimeAsync(500);
  expect(editor.write).not.toHaveBeenCalled();

  editor.setAutoSave(target, true);
  await vi.advanceTimersByTimeAsync(500);
  expect(editor.write).toHaveBeenCalledOnce();
});

it("forces guarded overwrite from a conflict when auto-save is off", async () => {
  using _time = fakeTime();
  const editor = setup();
  const external = { revision: "external", contents: "agent edit" };
  editor.change(target, baseline, edited, { autoSave: false });
  editor.replaceDisk(external);
  editor.flush(target);
  await vi.runAllTimersAsync();

  expect(editor.state()).toMatchObject({ status: "conflict", reviewed: external });
  editor.keepDraft(target, external.revision);
  await vi.runAllTimersAsync();
  expect(editor.write.mock.calls.map((call) => call[2])).toEqual(["base", "external"]);
  expect(editor.disk().contents).toBe(edited);
});

it("discards a dirty draft only after the fresh read survives intervening edits", async () => {
  using _time = fakeTime();
  const read = Promise.withResolvers<WorkspaceFileVersion | null>();
  const editor = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => true,
    subscribeWritable: ignoreWritable,
    write: vi.fn(async () => ({ revision: "saved" })),
    read: async () => read.promise,
    onSaved: () => {},
  });
  editor.change(target, baseline, edited);
  const discard = editor.discardChanges(target);
  editor.change(target, baseline, "later edits");
  read.resolve({ revision: "disk", contents: "external" });

  expect(await discard).toBe(false);
  expect(editor.store.getState().get(key)).toMatchObject({
    draft: "later edits",
    status: "pending",
  });
});

it("discards a dirty draft after refreshing disk without writing", async () => {
  using _time = fakeTime();
  const read = vi.fn(async () => ({ revision: "disk", contents: "external" }));
  const editor = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => true,
    subscribeWritable: ignoreWritable,
    write: vi.fn(async () => ({ revision: "saved" })),
    read,
    onSaved: () => {},
  });
  editor.change(target, baseline, edited);

  expect(await editor.discardChanges(target)).toBe(true);
  expect(read).toHaveBeenCalledOnce();
  expect(editor.store.getState().get(key)).toBeUndefined();
  await vi.runAllTimersAsync();
});

it("cancels a conflict, reopens it on an explicit save, and can discard without retrying", async () => {
  using _time = fakeTime();
  const editor = setup();
  const external = { revision: "external", contents: "agent edit" };
  editor.change(target, baseline, edited);
  editor.replaceDisk(external);
  await vi.runAllTimersAsync();

  expect(editor.cancelConflict(target)).toBe(true);
  expect(editor.state()).toMatchObject({
    draft: edited,
    status: "conflict",
    promptOpen: false,
    reviewed: external,
  });
  await vi.runAllTimersAsync();
  expect(editor.write).toHaveBeenCalledTimes(1);

  editor.flush(target);
  expect(editor.state()).toMatchObject({ promptOpen: true, status: "conflict" });
  await vi.runAllTimersAsync();
  expect(editor.write).toHaveBeenCalledTimes(1);
});

it("discards a conflict when the current disk version has no revision", async () => {
  using _time = fakeTime();
  const write = vi.fn(async () => "conflict" as const);
  const editor = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => true,
    subscribeWritable: ignoreWritable,
    write,
    read: async () => null,
    onSaved: () => {},
  });
  const state = () => editor.store.getState().get(key);
  editor.change(target, baseline, edited);
  await vi.runAllTimersAsync();

  expect(state()).toMatchObject({
    draft: edited,
    status: "conflict",
    promptOpen: true,
    reviewed: null,
  });
  expect(editor.adoptDisk(target, undefined)).toBe(true);
  expect(state()).toBeUndefined();
  expect(write).toHaveBeenCalledOnce();
});

it("checks the reviewed revision again when replacing disk and retains the external version", async () => {
  using _time = fakeTime();
  const editor = setup();
  const first = { revision: "first", contents: "first external edit" };
  const newer = { revision: "second", contents: "second external edit" };
  editor.replaceDisk(first);
  editor.change(target, baseline, edited);
  await vi.runAllTimersAsync();

  editor.replaceDisk(newer);
  editor.keepDraft(target, first.revision);
  await vi.runAllTimersAsync();
  expect(editor.disk()).toEqual(newer);
  expect(editor.state()).toMatchObject({ status: "conflict", reviewed: newer, draft: edited });

  editor.keepDraft(target, newer.revision);
  await vi.runAllTimersAsync();
  expect(editor.write.mock.calls.map((call) => call[2])).toEqual(["base", "first", "second"]);
  expect(editor.disk().contents).toBe(edited);
  expect(editor.state()).toBeUndefined();
});

it("saves an edit made during the previous write against the returned revision", async () => {
  using _time = fakeTime();
  const first = Promise.withResolvers<{ revision: string }>();
  const write = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ revision: "saved-2" });
  const editor = createWorkspaceFileSaves({
    debounceMs: 500,
    canSave: () => true,
    subscribeWritable: ignoreWritable,
    write,
    read: async () => undefined,
    onSaved: () => {},
  });
  editor.change(target, baseline, edited);
  await vi.advanceTimersByTimeAsync(500);
  editor.change(target, baseline, "later edits");
  editor.flush(target);
  expect(write).toHaveBeenCalledTimes(1);

  first.resolve({ revision: "saved-1" });
  await vi.runAllTimersAsync();
  expect(write).toHaveBeenLastCalledWith(target, "later edits", "saved-1");
  expect(editor.store.getState().get(key)).toBeUndefined();
});
