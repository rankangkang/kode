import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";

export function PanelBackButton({ onBack }: { onBack: () => void }) {
  const gt = useGT();
  return (
    <Button variant="ghost" size="icon" aria-label={gt`Back`} onClick={onBack}>
      <ArrowLeftIcon />
    </Button>
  );
}

export function MobilePanel({
  title,
  open,
  onBack,
  children,
}: {
  title: string;
  open: boolean;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onBack();
      }}
    >
      <SheetPopup showCloseButton={false} variant="workspace">
        <div className="flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-2">
          <PanelBackButton onBack={onBack} />
          <SheetTitle>{title}</SheetTitle>
        </div>
        {children}
      </SheetPopup>
    </Sheet>
  );
}
