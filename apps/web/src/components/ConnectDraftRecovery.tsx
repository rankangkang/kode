import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";

import { readLegacyConnectDraft } from "../cloud/connectServer";
import { composerDraftHasUserContent, useComposerDraftStore } from "../composerDraftStore";
import { useEnvironment } from "../state/environments";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

export function ConnectDraftRecovery({ threadRef }: { threadRef: ScopedThreadRef }) {
  const environment = useEnvironment(threadRef.environmentId);
  const target = environment?.entry.target;
  if (
    environment?.connection.phase !== "connected" ||
    target?._tag !== "KodeConnectConnectionTarget"
  )
    return null;
  const { instanceId, subject } = target.source;
  return (
    <RecoverDraft
      key={JSON.stringify([instanceId, subject, threadRef.environmentId, threadRef.threadId])}
      instanceId={instanceId}
      subject={subject}
      threadRef={threadRef}
    />
  );
}

function RecoverDraft({
  instanceId,
  subject,
  threadRef,
}: {
  instanceId: string;
  subject: string;
  threadRef: ScopedThreadRef;
}) {
  const [draft] = useState(() => {
    try {
      return readLegacyConnectDraft(
        sessionStorage,
        instanceId,
        subject,
        threadRef.environmentId,
        threadRef.threadId,
      );
    } catch {
      return null;
    }
  });
  if (!draft) return null;
  return <DraftDialog draft={draft} threadRef={threadRef} />;
}

function DraftDialog({
  draft,
  threadRef,
}: {
  draft: { text: string; marker: string };
  threadRef: ScopedThreadRef;
}) {
  const m = useMessages();
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const [open, setOpen] = useState(true);
  const occupied = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(threadRef)),
  );

  function dismiss() {
    try {
      sessionStorage.setItem(draft.marker, "1");
    } catch {
      // The original stays available on a later visit.
    }
    setOpen(false);
  }

  function restore() {
    const store = useComposerDraftStore.getState();
    if (composerDraftHasUserContent(store.getComposerDraft(threadRef))) return;
    store.setPrompt(threadRef, draft.text);
    dismiss();
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Unsent draft</T>
          </DialogTitle>
          {occupied ? (
            <DialogDescription>{m(msg("Your new draft was kept."))}</DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <p className="whitespace-pre-wrap wrap-anywhere select-text">{draft.text}</p>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => copyToClipboard(draft.text)}>
            {isCopied ? <T>Copied</T> : <T>Copy</T>}
          </Button>
          <Button variant="outline" onClick={dismiss}>
            <T>Dismiss</T>
          </Button>
          <DialogAction disabled={occupied} onClick={restore}>
            {m(msg("Restore prompt"))}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
