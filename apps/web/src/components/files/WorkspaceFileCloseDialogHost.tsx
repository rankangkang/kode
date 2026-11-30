import { T, useGT } from "gt-react";
import { useEffect } from "react";
import { useStore } from "zustand";
import { Button } from "~/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import {
  completeWorkspaceFileCloseDialog,
  prepareWorkspaceWindowClose,
  respondToWorkspaceFileClose,
  workspaceFileCloseRequest,
} from "./workspaceFileClose";

export function WorkspaceFileCloseDialogHost() {
  const gt = useGT();
  const request = useStore(workspaceFileCloseRequest);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the renderer's close handler while the root dialog host is mounted
  useEffect(() => {
    const unsubscribe = window.desktopBridge?.onPrepareWorkspaceClose?.(
      prepareWorkspaceWindowClose,
    );
    return () => {
      unsubscribe?.();
      respondToWorkspaceFileClose("cancel");
      completeWorkspaceFileCloseDialog();
    };
  }, []);
  const targets = request?.targets ?? [];
  return (
    <AlertDialog
      open={request !== null && !request.choice}
      onOpenChange={(open) => {
        if (!open) respondToWorkspaceFileClose("cancel");
      }}
      onOpenChangeComplete={(open) => {
        if (!open) completeWorkspaceFileCloseDialog();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {targets.length === 1
              ? gt("Save changes to {file}?", { file: targets[0]!.relativePath })
              : gt("Save changes to the following files?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {targets.length > 1 && (
              <span className="block whitespace-pre-line">
                {targets.map((target) => target.relativePath).join("\n")}
              </span>
            )}
            <T>Your changes will be lost if you don't save them.</T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" onClick={() => respondToWorkspaceFileClose("discard")}>
            <T>Don't Save</T>
          </Button>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <AlertDialogAction onClick={() => respondToWorkspaceFileClose("save")}>
            <T>Save</T>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
