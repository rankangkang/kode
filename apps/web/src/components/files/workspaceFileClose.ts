import { msg } from "gt-react";
import { createStore } from "zustand/vanilla";
import { m } from "~/i18n/messages";
import { toastManager } from "~/components/ui/toast";
import { workspaceFileDraftBackups, workspaceFileSaves } from "./workspaceFileDisk";
import { workspaceFileSaveKey, type FileSaveTarget } from "./workspaceFileSaves";

type CloseChoice = "save" | "discard" | "cancel";
interface CloseRequest {
  readonly targets: readonly FileSaveTarget[];
  readonly resolve: (choice: CloseChoice) => void;
  readonly choice?: CloseChoice;
}

export const workspaceFileCloseRequest = createStore<CloseRequest | null>(() => null);
const editBarriers = new Set<() => Promise<boolean>>();

export function registerWorkspaceEditBarrier(barrier: () => Promise<boolean>) {
  editBarriers.add(barrier);
  return () => {
    editBarriers.delete(barrier);
  };
}

export function respondToWorkspaceFileClose(choice: CloseChoice) {
  const request = workspaceFileCloseRequest.getState();
  if (!request || request.choice) return;
  workspaceFileCloseRequest.setState({ ...request, choice }, true);
  request.resolve(choice);
}

export function completeWorkspaceFileCloseDialog() {
  if (workspaceFileCloseRequest.getState()?.choice) workspaceFileCloseRequest.setState(null, true);
}

const getState = (target: FileSaveTarget) =>
  workspaceFileSaves.store.getState().get(workspaceFileSaveKey(target));

export async function confirmWorkspaceFileClose(targets: readonly FileSaveTarget[]) {
  await Promise.all(targets.map((target) => workspaceFileSaves.waitForSave(target)));
  for (const target of targets) {
    const state = getState(target);
    if (state?.autoSave && state.status === "pending")
      await workspaceFileSaves.saveForClose(target);
  }
  const dirty = targets.filter((target) => getState(target)?.draft != null);
  if (dirty.length === 0) return true;
  if (workspaceFileCloseRequest.getState()) return false;
  const choice = await new Promise<CloseChoice>((resolve) =>
    workspaceFileCloseRequest.setState({ targets: dirty, resolve }, true),
  );
  if (choice === "cancel") return false;
  for (const target of dirty) {
    if (getState(target)?.draft == null) continue;
    const closed =
      choice === "save"
        ? await workspaceFileSaves.saveForClose(target)
        : workspaceFileSaves.discardForClose(target);
    if (!closed && getState(target)?.draft != null) {
      toastManager.add({
        type: "error",
        title: m(
          msg("Could not close {file}. Your edits are still available.", {
            file: target.relativePath,
          }),
        ),
      });
      return false;
    }
  }
  return true;
}

export async function prepareWorkspaceWindowClose(reason: "window" | "quit") {
  if (!(await Promise.all([...editBarriers].map((barrier) => barrier()))).every(Boolean)) {
    toastManager.add({
      type: "error",
      title: m(msg("The editor is still processing changes. Try closing again.")),
    });
    return false;
  }
  if (
    reason === "window" &&
    !(await confirmWorkspaceFileClose(workspaceFileSaves.dirtyTargets()))
  ) {
    return false;
  }
  if (await workspaceFileDraftBackups.flush()) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Could not back up unsaved files. Save your changes before closing.")),
  });
  return false;
}
