import type { ComponentProps } from "react";
import type { ResizableWidthHandlers } from "~/hooks/useResizableWidth";
import { cn } from "~/lib/utils";

interface Props extends Pick<
  ComponentProps<"div">,
  "tabIndex" | "onKeyDown" | "aria-valuenow" | "aria-valuemin" | "aria-valuemax"
> {
  handlers: ResizableWidthHandlers;
  className?: string;
  label?: string;
  edge?: "left" | "top" | "bottom";
}

export function RightPanelResizeHandle({
  handlers,
  className,
  label,
  edge = "left",
  ...separatorProps
}: Props) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={edge === "left" ? "vertical" : "horizontal"}
      {...separatorProps}
      className={cn(
        "group absolute z-40 touch-none select-none outline-none [-webkit-app-region:no-drag]",
        edge === "left"
          ? "inset-y-0 left-0 w-1 cursor-col-resize any-pointer-coarse:w-2"
          : "inset-x-0 h-1 cursor-row-resize any-pointer-coarse:h-2",
        edge === "top" && "top-0",
        edge === "bottom" && "bottom-0",
        className,
      )}
      {...handlers}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute bg-transparent transition-colors duration-150 group-hover:bg-border group-focus-visible:bg-primary/60 group-active:bg-primary/60",
          edge === "left" ? "inset-y-0 left-0 w-px -translate-x-1/2" : "inset-x-0 h-px",
          edge === "top" && "top-0 -translate-y-1/2",
          edge === "bottom" && "bottom-0 translate-y-1/2",
        )}
      />
    </div>
  );
}
