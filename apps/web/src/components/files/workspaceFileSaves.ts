import type { EnvironmentId } from "@t3tools/contracts";
import { FileSaveCoordinator } from "./fileSaveCoordinator";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { createStore } from "zustand/vanilla";

export interface FileSaveTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

export interface WorkspaceFileVersion {
  readonly revision: string;
  readonly contents: string;
}

export interface WorkspaceFileSaveState {
  readonly draft: string | null;
  readonly reviewed: WorkspaceFileVersion | null;
  readonly autoSave: boolean;
  readonly promptOpen: boolean;
  readonly status: "clean" | "pending" | "saving" | "conflict" | "error";
  readonly checking: boolean;
}

type WriteResult = { readonly revision: string } | "conflict" | "error";
type FormatDocument = (path: string, contents: string) => Promise<string>;
interface WorkspaceFileEditOptions {
  readonly autoSave: boolean;
  readonly format?: FormatDocument;
}
interface WorkspaceFileSaveOptions {
  readonly debounceMs: number;
  readonly canSave: (target: FileSaveTarget) => boolean;
  readonly subscribeWritable: (target: FileSaveTarget, onWritable: () => void) => () => void;
  readonly write: (
    target: FileSaveTarget,
    contents: string,
    expectedRevision: string,
  ) => Promise<WriteResult>;
  readonly read: (target: FileSaveTarget) => Promise<WorkspaceFileVersion | null | undefined>;
  readonly onSaved: (target: FileSaveTarget, version: WorkspaceFileVersion) => void;
}

export function workspaceFileSaveKey(target: FileSaveTarget): string {
  return JSON.stringify([target.environmentId, target.cwd, target.relativePath]);
}

const clean: WorkspaceFileSaveState = {
  draft: null,
  reviewed: null,
  autoSave: true,
  promptOpen: false,
  status: "clean",
  checking: false,
};

interface SaveSession {
  readonly coordinator: FileSaveCoordinator;
  readonly unsubscribeWritable: () => void;
  baseline: WorkspaceFileVersion;
  state: WorkspaceFileSaveState;
  checkGeneration: number;
  mutationGeneration: number;
  format: FormatDocument | undefined;
  forceFlush: boolean;
}

export function createWorkspaceFileSaves(options: WorkspaceFileSaveOptions) {
  const store = createStore<ReadonlyMap<string, WorkspaceFileSaveState>>(() => new Map());
  const sessions = new Map<string, SaveSession>();
  const patch = (key: string, session: SaveSession, update: Partial<WorkspaceFileSaveState>) => {
    if (sessions.get(key) !== session) return;
    session.state = { ...session.state, ...update };
    store.setState(new Map(store.getState()).set(key, session.state), true);
  };

  const prune = (key: string, session: SaveSession) => {
    if (sessions.get(key) !== session || session.state.status !== "clean") return;
    sessions.delete(key);
    session.unsubscribeWritable();
    const entries = new Map(store.getState());
    entries.delete(key);
    store.setState(entries, true);
  };

  const check = async (target: FileSaveTarget, key: string, session: SaveSession) => {
    if (session.state.status !== "conflict" || session.state.checking) return;
    const checkGeneration = ++session.checkGeneration;
    patch(key, session, { checking: true });
    const reviewed = await options.read(target);
    if (session.checkGeneration !== checkGeneration) return;
    patch(key, session, { reviewed: reviewed ?? null, checking: false });
  };

  const create = (target: FileSaveTarget, key: string, baseline: WorkspaceFileVersion) => {
    const coordinator = new FileSaveCoordinator({
      debounceMs: options.debounceMs,
      canPersist: () =>
        options.canSave(target) &&
        sessions.get(key) === session &&
        session.state.status === "pending" &&
        (session.state.autoSave || session.forceFlush),
      onPendingChange: () => {},
      persist: async (contents) => {
        session.mutationGeneration += 1;
        session.forceFlush = false;
        patch(key, session, { status: "saving" });
        const format = session.format;
        const savedContents = format
          ? await format(target.relativePath, contents).catch(() => contents)
          : contents;
        const result = await options.write(target, savedContents, session.baseline.revision);
        if (typeof result === "string") {
          patch(key, session, {
            status: result,
            promptOpen: result === "conflict",
            reviewed: null,
          });
          if (result === "conflict") void check(target, key, session);
          return AsyncResult.failure(Cause.fail(result));
        }
        const saved = { contents: savedContents, revision: result.revision };
        session.baseline = saved;
        options.onSaved(target, saved);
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
    const unsubscribeWritable = options.subscribeWritable(target, () => {
      if (
        sessions.get(key) === session &&
        options.canSave(target) &&
        (session.state.autoSave || session.forceFlush) &&
        session.state.draft !== null &&
        (session.state.status === "pending" || session.state.status === "error")
      ) {
        patch(key, session, { status: "pending" });
        coordinator.change(session.state.draft);
      }
    });
    const session: SaveSession = {
      coordinator,
      unsubscribeWritable,
      baseline,
      state: clean,
      checkGeneration: 0,
      mutationGeneration: 0,
      format: undefined,
      forceFlush: false,
    };
    sessions.set(key, session);
    return session;
  };

  const discardDraft = (target: FileSaveTarget) => {
    const key = workspaceFileSaveKey(target);
    const session = sessions.get(key);
    if (!session || session.state.status === "saving") return false;
    session.checkGeneration += 1;
    // Remove the session before disposing: FileSaveCoordinator.dispose() flushes by default,
    // while canPersist is deliberately false once the session is gone.
    sessions.delete(key);
    session.unsubscribeWritable();
    const entries = new Map(store.getState());
    entries.delete(key);
    store.setState(entries, true);
    session.coordinator.dispose();
    return true;
  };

  return {
    store,
    change(
      target: FileSaveTarget,
      baseline: WorkspaceFileVersion | null,
      contents: string,
      edit: WorkspaceFileEditOptions = { autoSave: true },
    ) {
      const key = workspaceFileSaveKey(target);
      const session = sessions.get(key) ?? (baseline ? create(target, key, baseline) : null);
      if (!session) return;
      if (session.state.status === "clean" && baseline) session.baseline = baseline;
      session.mutationGeneration += 1;
      session.format = edit.format;
      const { status } = session.state;
      patch(key, session, {
        draft: contents,
        autoSave: edit.autoSave,
        status: status === "conflict" || status === "saving" ? status : "pending",
      });
      session.coordinator.change(contents);
    },
    flush(target: FileSaveTarget, format?: FormatDocument) {
      const key = workspaceFileSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.draft === null) return;
      if (format) session.format = format;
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
      const key = workspaceFileSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.autoSave === enabled) return;
      patch(key, session, { autoSave: enabled });
      if (enabled && session.state.status === "pending" && session.state.draft !== null) {
        session.coordinator.change(session.state.draft);
      }
    },
    releaseFormatter(format: FormatDocument) {
      for (const session of sessions.values()) {
        if (session.format === format) session.format = undefined;
      }
    },
    cancelConflict(target: FileSaveTarget) {
      const key = workspaceFileSaveKey(target);
      const session = sessions.get(key);
      if (!session || session.state.status !== "conflict") return false;
      session.checkGeneration += 1;
      patch(key, session, { checking: false, promptOpen: false });
      return true;
    },
    adoptDisk(target: FileSaveTarget, revision?: string) {
      const key = workspaceFileSaveKey(target);
      const session = sessions.get(key);
      const reviewed = session?.state.reviewed ?? null;
      if (
        !session ||
        session.state.status !== "conflict" ||
        session.state.checking ||
        reviewed?.revision !== revision
      )
        return false;
      return discardDraft(target);
    },
    async discardChanges(target: FileSaveTarget) {
      const key = workspaceFileSaveKey(target);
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
    keepDraft(target: FileSaveTarget, revision: string, format?: FormatDocument) {
      const key = workspaceFileSaveKey(target);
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
      if (format) session.format = format;
      session.baseline = reviewed;
      patch(key, session, { status: "pending", promptOpen: false });
      session.forceFlush = session.coordinator.unconfirmedContents !== null;
      session.coordinator.flush();
    },
  };
}
