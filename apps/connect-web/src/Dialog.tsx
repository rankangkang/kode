import { useEffect, useRef, useState, type ReactNode } from "react";
import { useGT } from "gt-react";
import { X } from "lucide-react";
import { Button } from "@t3tools/client-ui/button";
import { cn } from "@t3tools/client-ui/cn";
import { PortalContainerContext } from "@t3tools/client-ui/portal-container";

export function Dialog({
  children,
  close,
  label,
  className,
  actions,
  fullScreen = false,
  panels = false,
}: {
  children: ReactNode;
  close: () => void;
  label: string;
  className?: string;
  actions?: ReactNode;
  fullScreen?: boolean;
  panels?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const gt = useGT();
  // Synchronize the native top-layer dialog with the mounted route.
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      className={cn(
        "fixed inset-0 m-auto max-h-[min(90dvh,var(--app-height,90dvh))] w-[calc(100%-32px)] max-w-lg overflow-visible rounded-(--mobile-group-radius) border border-border bg-sheet-solid p-0 text-foreground shadow-xl backdrop:bg-backdrop max-md:top-auto max-md:bottom-[var(--keyboard-inset,0px)] max-md:mb-0 max-md:w-full max-md:max-w-none max-md:rounded-b-none",
        fullScreen &&
          "h-[var(--app-height,100dvh)] max-h-dvh w-full max-w-none rounded-none border-0 md:h-[90dvh] md:max-w-5xl md:rounded-2xl",
        className,
      )}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          close();
      }}
    >
      <div
        ref={setContainer}
        className={fullScreen || panels ? "relative flex h-full flex-col" : "relative"}
      >
        <PortalContainerContext value={container ?? undefined}>
          <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-border md:hidden" />
          <header className="flex min-h-16 shrink-0 items-center gap-3 px-5 pt-[env(safe-area-inset-top)]">
            {actions && (
              <Button variant="ghost" size="icon-xl" aria-label={gt`Cancel`} onClick={close}>
                <X />
              </Button>
            )}
            <h2
              className={
                actions
                  ? "min-w-0 flex-1 truncate text-center text-headline font-semibold"
                  : "min-w-0 flex-1 truncate text-headline font-semibold"
              }
            >
              {label}
            </h2>
            {actions ?? (
              <Button variant="ghost" size="icon-xl" aria-label={gt`Close`} onClick={close}>
                <X />
              </Button>
            )}
          </header>
          <div
            className={
              panels
                ? "flex min-h-0 flex-1 flex-col"
                : fullScreen
                  ? "min-h-0 flex-1 overflow-auto px-5 pb-[max(24px,env(safe-area-inset-bottom))]"
                  : "max-h-[calc(min(90dvh,var(--app-height,90dvh))-76px)] overflow-y-auto px-5 pb-[max(24px,env(safe-area-inset-bottom))]"
            }
          >
            {children}
          </div>
        </PortalContainerContext>
      </div>
    </dialog>
  );
}
