import type { ConnectInstanceView } from "@t3tools/client-runtime/connect";
import type { ModelSelection, RuntimeMode, UploadChatAttachment } from "@t3tools/contracts";
import {
  ModelSelection as ModelSelectionSchema,
  RuntimeMode as RuntimeModeSchema,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export type ComposerDraft = {
  readonly text: string;
  readonly revision: number;
  readonly attachments: ReadonlyArray<{
    id: string;
    attachment:
      | UploadChatAttachment
      | { type: "file"; file: File; name: string; mimeType: string; sizeBytes: number };
  }>;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly saveFailed?: boolean;
};
const isModelSelection = Schema.is(ModelSelectionSchema);
const isRuntimeMode = Schema.is(RuntimeModeSchema);
const EMPTY: ComposerDraft = { text: "", revision: 0, attachments: [] };
const prefix = "kode-connect-web:draft:";
const drafts = new Map<string, ComposerDraft>();
const listeners = new Map<string, Set<() => void>>();

export function draftScope(
  instance: Pick<ConnectInstanceView, "id" | "generation" | "account">,
  host: string,
) {
  return JSON.stringify([instance.id, instance.generation, instance.account?.subject, host]);
}

function key(scope: string, thread: string) {
  return prefix + JSON.stringify([scope, thread]);
}
export function readDraft(scope: string, thread: string): ComposerDraft {
  const id = key(scope, thread);
  const cached = drafts.get(id);
  if (cached) return cached;
  let value = EMPTY;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(id) ?? "null");
    if (
      stored &&
      typeof stored === "object" &&
      "text" in stored &&
      typeof stored.text === "string"
    ) {
      value = {
        ...EMPTY,
        text: stored.text,
        ...("modelSelection" in stored && isModelSelection(stored.modelSelection)
          ? { modelSelection: stored.modelSelection }
          : {}),
        ...("runtimeMode" in stored && isRuntimeMode(stored.runtimeMode)
          ? { runtimeMode: stored.runtimeMode }
          : {}),
      };
    }
  } catch {
    /* Storage can be disabled; the current tab still keeps its draft. */
  }
  drafts.set(id, value);
  return value;
}
export function updateDraft(
  scope: string,
  thread: string,
  change: (draft: ComposerDraft) => ComposerDraft,
) {
  const id = key(scope, thread);
  let next = change(readDraft(scope, thread));
  try {
    sessionStorage.setItem(
      id,
      JSON.stringify({
        text: next.text,
        modelSelection: next.modelSelection,
        runtimeMode: next.runtimeMode,
      }),
    );
    next = { ...next, saveFailed: false };
  } catch {
    next = { ...next, saveFailed: true };
  }
  drafts.set(id, next);
  listeners.get(id)?.forEach((changed) => changed());
}
export function subscribeDraft(scope: string, thread: string, changed: () => void) {
  const id = key(scope, thread);
  const set = listeners.get(id) ?? new Set<() => void>();
  listeners.set(id, set);
  set.add(changed);
  return () => {
    set.delete(changed);
    if (set.size === 0) listeners.delete(id);
  };
}
export function finishDraftSend(current: ComposerDraft, sent: ComposerDraft): ComposerDraft {
  const sentAttachments = new Set(sent.attachments.map((image) => image.id));
  return {
    ...current,
    text: current.revision === sent.revision ? "" : current.text,
    attachments: current.attachments.filter((image) => !sentAttachments.has(image.id)),
  };
}
export function retainDraftScopes(scopes: ReadonlySet<string>) {
  const ids = new Set(drafts.keys());
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const id = sessionStorage.key(index);
      if (id?.startsWith(prefix)) ids.add(id);
    }
  } catch {
    /* The in-memory drafts still follow account changes. */
  }
  for (const id of ids) {
    let keep = false;
    try {
      keep = scopes.has(
        JSON.stringify([...JSON.parse(JSON.parse(id.slice(prefix.length))[0]).slice(0, 3), ""]),
      );
    } catch {
      /* Discard an invalid key. */
    }
    if (keep) continue;
    drafts.delete(id);
    try {
      sessionStorage.removeItem(id);
    } catch {
      /* Storage may have been disabled. */
    }
    listeners.get(id)?.forEach((changed) => changed());
  }
}
