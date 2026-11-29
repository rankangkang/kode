import type { FileSaveTarget } from "~/components/files/fileSaveSessions";
import { FileSaveCoordinator } from "~/components/files/fileSaveCoordinator";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { createStore } from "zustand/vanilla";

export interface EditorDiskVersion {
  readonly revision: string;
  readonly contents: string;
}

export interface EditorSaveState {
  readonly draft: string | null;
  readonly saved: EditorDiskVersion | null;
  readonly reviewed: EditorDiskVersion | null;
  readonly autoSave: boolean;
  readonly promptOpen: boolean;
  readonly status: "clean" | "pending" | "saving" | "conflict" | "error";
  readonly checking: boolean;
}

type WriteResult = { readonly revision: string; readonly contents?: string } | "conflict" | "error";
interface EditorSaveOptions {
  readonly debounceMs: number;
  readonly canSave: (target: FileSaveTarget) => boolean;
  readonly write: (
    target: FileSaveTarget,
    contents: string,
    expectedRevision: string,
  ) => Promise<WriteResult>;
  readonly read: (target: FileSaveTarget) => Promise<EditorDiskVersion | null | undefined>;
  readonly onSaved: (target: FileSaveTarget) => void;
}

export function editorSaveKey(target: FileSaveTarget): string {
  return JSON.stringify([target.environmentId, target.cwd, target.relativePath]);
}

const clean: EditorSaveState = {
  draft: null,
  saved: null,
  reviewed: null,
  autoSave: true,
  promptOpen: false,
  status: "clean",
  checking: false,
};

interface SaveSession {
  readonly coordinator: FileSaveCoordinator;
  baseline: EditorDiskVersion;
  state: EditorSaveState;
  checkGeneration: number;
  mutationGeneration: number;
  autoSave: boolean;
  forceFlush: boolean;
}

export function createEditorSaves(options: EditorSaveOptions) {
  const store = createStore<ReadonlyMap<string, EditorSaveState>>(() => new Map());
  const sessions = new Map<string, SaveSession>();
  const autoSavePreferences = new Map<string, boolean>();
  const patch = (key: string, session: SaveSession, update: Partial<EditorSaveState>) => {
    if (sessions.get(key) !== session) return;
    session.state = { ...session.state, ...update };
    store.setState(new Map(store.getState()).set(key, session.state), true);
  };

  const prune = (key: string, session: SaveSession) => {
    const { status, saved } = session.state;
    if (sessions.get(key) !== session || status !== "clean" || saved !== null) return;
    sessions.delete(key);
    const entries = new Map(store.getState());
    entries.delete(key);
    store.setState(entries, true);
  };

  const refreshSaved = async (
    target: FileSaveTarget,
    key: string,
    session: SaveSession,
    saved: EditorDiskVersion,
  ) => {
    const read = await options.read(target);
    if (read === undefined || session.state.saved !== saved) return;
    patch(key, session, { saved: null });
    prune(key, session);
  };

  const check = async (target: FileSaveTarget, key: string, session: SaveSession) => {
    if (session.state.status !== "conflict" || session.state.checking) return;
    const checkGeneration = ++session.checkGeneration;
    patch(key, session, { checking: true });
    const reviewed = await options.read(target);
    if (session.checkGeneration !== checkGeneration) return;
    patch(key, session, { reviewed: reviewed ?? null, checking: false });
  };

  const create = (target: FileSaveTarget, key: string, baseline: EditorDiskVersion) => {
    const coordinator = new FileSaveCoordinator({
      debounceMs: options.debounceMs,
      canPersist: () =>
        options.canSave(target) &&
        sessions.get(key) === session &&
        session.state.status === "pending" &&
        (session.autoSave || session.forceFlush),
      onPendingChange: () => {},
      persist: async (contents) => {
        session.mutationGeneration += 1;
        session.forceFlush = false;
        patch(key, session, { status: "saving" });
        const result = await options.write(target, contents, session.baseline.revision);
        if (typeof result === "string") {
          patch(key, session, {
            status: result,
            promptOpen: result === "conflict",
            reviewed: null,
          });
          if (result === "conflict") void check(target, key, session);
          return AsyncResult.failure(Cause.fail(result));
        }
        const saved = { contents: result.contents ?? contents, revision: result.revision };
        session.baseline = saved;
        patch(key, session, {
          saved,
          promptOpen: false,
        });
        options.onSaved(target);
        void refreshSaved(target, key, session, saved);
        return AsyncResult.success(result);
      },
      onConfirmed: (contents) => {
        const latest = session.state.draft === contents;
        patch(
          key,
          session,
          latest
            ? { draft: null, status: "clean", promptOpen: false }
            : { status: "pending", promptOpen: false },
        );
        prune(key, session);
        return latest;
      },
    });
    const session: SaveSession = {
      coordinator,
      baseline,
      state: { ...clean, autoSave: autoSavePreferences.get(key) ?? true },
      checkGeneration: 0,
      mutationGeneration: 0,
      autoSave: autoSavePreferences.get(key) ?? true,
      forceFlush: false,
    };
    sessions.set(key, session);
    return session;
  };

  const discardDraft = (target: FileSaveTarget) => {
    const key = editorSaveKey(target);
    const session = sessions.get(key);
    if (!session || session.state.status === "saving") return false;
    session.checkGeneration += 1;
    // Remove the session before disposing: FileSaveCoordinator.dispose() flushes by default,
    // while canPersist is deliberately false once the session is gone.
    sessions.delete(key);
    const entries = new Map(store.getState());
    entries.delete(key);
    store.setState(entries, true);
    session.coordinator.dispose();
    return true;
  };

  return {
    store,
    change(target: FileSaveTarget, baseline: EditorDiskVersion | null, contents: string) {
      const key = editorSaveKey(target);
      const session = sessions.get(key) ?? (baseline ? create(target, key, baseline) : null);
      if (!session) return;
      if (session.state.status === "clean" && baseline) session.baseline = baseline;
      session.mutationGeneration += 1;
      const { status } = session.state;
      patch(key, session, {
        draft: contents,
        status: status === "conflict" || status === "saving" ? status : "pending",
      });
      session.coordinator.change(contents);
    },
    flush(target: FileSaveTarget) {
      const key = editorSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.draft === null) return;
      if (session.state.status === "conflict") {
        patch(key, session, { promptOpen: true });
        void check(target, key, session);
        return;
      }
      if (session.state.status !== "saving") patch(key, session, { status: "pending" });
      session.forceFlush = session.coordinator.unconfirmedContents !== null;
      session.coordinator.flush();
    },
    setAutoSave(target: FileSaveTarget, enabled: boolean) {
      const key = editorSaveKey(target);
      autoSavePreferences.set(key, enabled);
      const session = sessions.get(key);
      if (!session) return;
      session.autoSave = enabled;
      patch(key, session, { autoSave: enabled });
      if (enabled && session.state.status === "pending" && session.state.draft !== null) {
        session.coordinator.change(session.state.draft);
      }
    },
    autoSave(target: FileSaveTarget) {
      return autoSavePreferences.get(editorSaveKey(target)) ?? true;
    },
    cancelConflict(target: FileSaveTarget) {
      const key = editorSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.status !== "conflict") return false;
      session.checkGeneration += 1;
      patch(key, session, { checking: false, promptOpen: false });
      return true;
    },
    adoptDisk(target: FileSaveTarget, revision?: string) {
      const key = editorSaveKey(target);
      const session = sessions.get(key);
      const reviewed = session?.state.reviewed ?? null;
      if (
        !session ||
        session.state.status !== "conflict" ||
        session.state.checking ||
        reviewed?.revision !== revision
      )
        return false;
      if (reviewed === null) return discardDraft(target);
      const replacement = create(target, key, reviewed);
      patch(key, replacement, { saved: reviewed, promptOpen: false });
      void refreshSaved(target, key, replacement, reviewed);
      return true;
    },
    async discardChanges(target: FileSaveTarget) {
      const key = editorSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.draft === null || session.state.status === "saving")
        return false;
      const draft = session.state.draft;
      const mutationGeneration = session.mutationGeneration;
      await options.read(target).catch(() => undefined);
      if (
        sessions.get(key) !== session ||
        session.mutationGeneration !== mutationGeneration ||
        session.state.draft !== draft
      )
        return false;
      return discardDraft(target);
    },
    keepDraft(target: FileSaveTarget, revision: string) {
      const key = editorSaveKey(target);
      const session = sessions.get(key);
      const reviewed = session?.state.reviewed;
      if (
        !session ||
        !options.canSave(target) ||
        session.state.status !== "conflict" ||
        session.state.checking ||
        reviewed?.revision !== revision ||
        session.state.draft === null
      )
        return;
      session.baseline = reviewed;
      patch(key, session, { status: "pending", promptOpen: false });
      session.forceFlush = session.coordinator.unconfirmedContents !== null;
      session.coordinator.flush();
    },
  };
}
