import { useMediaQuery } from "./useMediaQuery";
import { useSyncExternalStore } from "react";

import { isElectron } from "../env";
import { createSoftwareKeyboardStore } from "../lib/softwareKeyboard";

const store = createSoftwareKeyboardStore(
  typeof window === "undefined" ? undefined : window,
  isElectron,
);

function getServerSnapshot() {
  return false;
}

export function useSoftwareKeyboardOpen() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getServerSnapshot);
}

// Safari pans the layout viewport to the editor while the keyboard covers the bottom of 100svh.
export function fitThreadToKeyboard(element: HTMLElement) {
  return fitToKeyboard(element, false);
}

export function fitSheetToKeyboard(element: HTMLElement | null) {
  if (element) return fitToKeyboard(element, true);
}

function fitToKeyboard(element: HTMLElement, fixed: boolean) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const update = () => {
    const fit = store.getSnapshot() && viewport.scale === 1 && viewport.height < window.innerHeight;
    element.style.top = fit ? `${fixed ? viewport.offsetTop : viewport.pageTop}px` : "";
    element.style.height = fit
      ? fixed
        ? `${viewport.height}px`
        : `calc(${viewport.height}px - env(safe-area-inset-top))`
      : "";
  };
  const unsubscribe = store.subscribe(update);
  viewport.addEventListener("scroll", update);
  update();
  return () => {
    unsubscribe();
    viewport.removeEventListener("scroll", update);
    element.style.top = "";
    element.style.height = "";
  };
}

export function useHasSoftwareKeyboard() {
  const isTouchFirst = useMediaQuery({ pointer: "coarse" });
  return isTouchFirst && !isElectron;
}
