import { useState } from "react";
import type { ChatPanelPosition } from "@t3tools/contracts/settings";

import { useResizableWidth } from "./useResizableWidth";
import { observeResize } from "../lib/observeResize";

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";
const PREVIEW_PANEL_HEIGHT_STORAGE_KEY = "t3code:preview-panel-height";
const PREVIEW_PANEL_MIN_WIDTH = 360;
const PREVIEW_PANEL_MIN_HEIGHT = 240;
const PREVIEW_PANEL_MAX_FRACTION = 0.7;
/** Below this, the sibling chat column's composer overflows. */
const SIBLING_COLUMN_MIN_WIDTH = 360;
const SIBLING_COLUMN_MIN_HEIGHT = 320;
const PREVIEW_PANEL_DEFAULT_WIDTH = 540;

function measurePanelSizes(
  viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth,
  viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight,
  containerWidth?: number,
  containerHeight?: number,
) {
  return {
    maxWidth: getMaxSize(
      viewportWidth,
      containerWidth,
      PREVIEW_PANEL_MIN_WIDTH,
      SIBLING_COLUMN_MIN_WIDTH,
    ),
    maxHeight: getMaxSize(
      viewportHeight,
      containerHeight,
      PREVIEW_PANEL_MIN_HEIGHT,
      SIBLING_COLUMN_MIN_HEIGHT,
    ),
    defaultHeight: Math.floor((containerHeight ?? viewportHeight) / 2),
  };
}

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly position?: ChatPanelPosition | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly heightStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
) {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const position = options.position ?? "right";
  const stacked = position !== "right";
  const edge: "left" | "top" | "bottom" =
    position === "bottom" ? "top" : position === "top" ? "bottom" : "left";
  const [sizes, setSizes] = useState(() => measurePanelSizes());
  const minSize = stacked ? PREVIEW_PANEL_MIN_HEIGHT : PREVIEW_PANEL_MIN_WIDTH;
  const maxSize = stacked ? sizes.maxHeight : sizes.maxWidth;
  const {
    width: size,
    setWidth: setSize,
    handlers,
  } = useResizableWidth({
    storageKey: stacked
      ? (options.heightStorageKey ?? PREVIEW_PANEL_HEIGHT_STORAGE_KEY)
      : (options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY),
    defaultWidth: stacked
      ? sizes.defaultHeight
      : (options.defaultWidth ?? PREVIEW_PANEL_DEFAULT_WIDTH),
    minWidth: minSize,
    maxWidth: maxSize,
    edge,
  });
  const observeContainer = (host: HTMLElement) => {
    const layout = container ?? (enabled ? host.parentElement : null);
    // The panel's own window: a thread pop-out has its own width and height.
    const view = host.ownerDocument.defaultView ?? window;
    let containerWidth: number | undefined;
    let containerHeight: number | undefined;
    // Only derived sizes are stored, so a sidebar drag skips renders once the cap stops changing.
    const measure = () => {
      const next = measurePanelSizes(
        view.innerWidth,
        view.innerHeight,
        containerWidth,
        containerHeight,
      );
      setSizes((current) =>
        (
          stacked
            ? current.maxHeight === next.maxHeight && current.defaultHeight === next.defaultHeight
            : current.maxWidth === next.maxWidth
        )
          ? current
          : next,
      );
    };
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = view.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    view.addEventListener("resize", onResize);
    // The first observation is flushed before paint, so the width is clamped without an
    // over-wide flash and without forcing layout from the ref callback.
    let stopObserving: (() => void) | undefined;
    if (layout) {
      stopObserving = observeResize(layout, (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        containerWidth = entry.contentRect.width;
        containerHeight = entry.contentRect.height;
        measure();
      });
    } else {
      measure();
    }
    return () => {
      view.removeEventListener("resize", onResize);
      if (frame !== 0) view.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { size, setSize, handlers, minSize, maxSize, edge, observeContainer };
}

export type PreviewPanelInlineSize = ReturnType<typeof usePreviewPanelInlineSize>;

function getMaxSize(
  viewportSize: number,
  containerSize: number | undefined,
  min: number,
  siblingMin: number,
): number {
  const fractionCap = Math.floor(viewportSize * PREVIEW_PANEL_MAX_FRACTION);
  const containerCap =
    containerSize === undefined ? Infinity : Math.floor(containerSize) - siblingMin;
  // Keep max >= min; an inverted clamp would overwrite the saved size on drag end.
  return Math.max(min, Math.min(fractionCap, containerCap));
}
