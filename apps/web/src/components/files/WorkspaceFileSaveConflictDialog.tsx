import { T, useGT } from "gt-react";
import { useRef } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";

interface WorkspaceFileSaveConflictDialogProps {
  readonly open: boolean;
  readonly path: string;
  readonly checking: boolean;
  readonly hasDiskVersion: boolean;
  readonly onDiscard: (() => void) | undefined;
  readonly onOverwrite: (() => void) | undefined;
  readonly onCancel: () => void;
  readonly onClosed: () => void;
}

export function WorkspaceFileSaveConflictDialog(props: WorkspaceFileSaveConflictDialogProps) {
  const gt = useGT();
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) props.onClosed();
      }}
    >
      <AlertDialogPopup initialFocus={cancelRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt("Could not save {file}", { file: props.path })}</AlertDialogTitle>
          <AlertDialogDescription>
            {props.checking
              ? gt("Checking the current version on disk…")
              : props.hasDiskVersion
                ? gt(
                    "The file has a newer version on disk. Overwriting replaces it with your edits.",
                  )
                : gt(
                    "The current disk version is unavailable. Your edits are still in the editor.",
                  )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" disabled={!props.onDiscard} onClick={props.onDiscard}>
            <T>Discard changes</T>
          </Button>
          <AlertDialogClose ref={cancelRef} render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" disabled={!props.onOverwrite} onClick={props.onOverwrite}>
            <T>Overwrite</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
