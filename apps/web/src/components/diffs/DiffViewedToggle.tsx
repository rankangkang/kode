import { useEffect, useRef } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useGT } from "gt-react";
import { Checkbox } from "../ui/checkbox";
import { resolveStorage } from "~/lib/storage";

export const useViewedFiles = create<{
  files: Record<string, string>;
  set: (key: string, fingerprint: string | null) => void;
}>()(
  persist(
    (set) => ({
      files: {},
      set: (key, fingerprint) =>
        set((state) => {
          const files = { ...state.files };
          delete files[key];
          if (fingerprint !== null) files[key] = fingerprint;
          return { files: Object.fromEntries(Object.entries(files).slice(-2000)) };
        }),
    }),
    {
      name: "t3code:diff-viewed:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);

export function DiffViewedToggle({
  identity,
  fingerprint,
  threadKey,
  onViewedChange,
}: {
  identity: string;
  fingerprint: string | undefined;
  threadKey?: string | undefined;
  onViewedChange?: ((viewed: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const previous = useViewedFiles((state) => state.files[identity]);
  const labelRef = useRef<HTMLLabelElement>(null);
  const isViewed = fingerprint !== undefined && previous === fingerprint;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the visible file header to the diff keyboard action
  useEffect(() => {
    const toggle = (event: Event) => {
      if (
        event.defaultPrevented ||
        !fingerprint ||
        (event as CustomEvent<string>).detail !== threadKey
      )
        return;
      const label = labelRef.current;
      if (!label || !label.checkVisibility()) return;
      const rect = label.getBoundingClientRect();
      if (rect.top < 48 || rect.top >= window.innerHeight) return;
      event.preventDefault();
      const nextViewed = previous !== fingerprint;
      useViewedFiles.getState().set(identity, nextViewed ? fingerprint : null);
      onViewedChange?.(nextViewed);
    };
    window.addEventListener("t3:diff-toggle-viewed", toggle);
    return () => window.removeEventListener("t3:diff-toggle-viewed", toggle);
  }, [identity, fingerprint, previous, threadKey, onViewedChange]);
  return (
    <label
      ref={labelRef}
      data-local-viewed
      className="flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-2xs text-muted-foreground hover:text-foreground"
      onClick={(event) => event.stopPropagation()}
    >
      <Checkbox
        disabled={!fingerprint}
        checked={isViewed}
        aria-label={gt`Mark as viewed`}
        onCheckedChange={(checked) => {
          const nextViewed = Boolean(checked) && fingerprint !== undefined;
          useViewedFiles.getState().set(identity, nextViewed && fingerprint ? fingerprint : null);
          onViewedChange?.(nextViewed);
        }}
      />
      <span className="@max-[30rem]/diff-files:hidden">
        {previous && previous !== fingerprint ? gt`Changed` : gt`Viewed`}
      </span>
    </label>
  );
}
