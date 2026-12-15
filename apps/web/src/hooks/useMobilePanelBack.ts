import { useRouter, type RouterHistory } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";
import { isElectron } from "../env";

type MobilePanel = "sidebar" | "terminal" | "details" | "workspace";

declare module "@tanstack/react-router" {
  interface HistoryState {
    mobilePanels?: readonly MobilePanel[];
  }
}

// Selecting a destination consumes the sidebar's entry, leaving the previous thread one Back away.
export function replaceMobileSidebar(history: RouterHistory) {
  return history.location.state.mobilePanels?.at(-1) === "sidebar";
}

export function useMobilePanelBack(
  enabled: boolean,
  panel: MobilePanel,
  open: boolean,
  onOpenChange: (open: boolean) => void,
) {
  const { history } = useRouter();
  const change = useEffectEvent(onOpenChange);
  const status = useRef<"inactive" | "closed" | "open">("inactive");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Back leaves the current sheet, Forward reopens it without repeating the action that launched it
  useEffect(() => {
    if (!enabled || isElectron) return;
    let previous = history.location;
    return history.subscribe(({ action, location }) => {
      const from = previous;
      previous = location;
      if (from.href !== location.href || action.type === "PUSH" || action.type === "REPLACE")
        return;
      const wasOpen = from.state.mobilePanels?.includes(panel) ?? false;
      const nowOpen = location.state.mobilePanels?.includes(panel) ?? false;
      if (wasOpen !== nowOpen) change(nowOpen);
    });
  }, [enabled, history, panel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each open sheet owns one same-URL history entry, including panels already open when the window narrows
  useEffect(() => {
    if (!enabled || isElectron) return;
    status.current = open ? "open" : "closed";
    if (!open) return;
    const { href, state } = history.location;
    const panels = state.mobilePanels ?? [];
    if (!panels.includes(panel)) {
      // Opening the workspace from details dismisses details in the same commit.
      const replace = panel === "workspace" && panels.at(-1) === "details";
      const mobilePanels = [...(replace ? panels.slice(0, -1) : panels), panel];
      const write = replace ? history.replace : history.push;
      write(href, { ...state, mobilePanels }, { ignoreBlocker: true });
      // TanStack otherwise batches simultaneous pushes into one browser entry.
      history.flush();
    }
    return () => {
      status.current = "inactive";
      // Let a route change, a replacement sheet or a Strict Mode remount claim the entry first.
      queueMicrotask(() => {
        const current = history.location;
        if (
          status.current === "open" ||
          current.href !== href ||
          current.state.mobilePanels?.at(-1) !== panel
        )
          return;
        if (status.current === "inactive") {
          history.go(-current.state.mobilePanels.length);
        } else {
          history.back({ ignoreBlocker: true });
        }
      });
    };
  }, [enabled, history, open, panel]);
}
