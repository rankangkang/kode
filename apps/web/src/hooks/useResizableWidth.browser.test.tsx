import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useResizableWidth } from "./useResizableWidth";
import type { ResizeEdge } from "./useResizeDrag";

const STORAGE_KEY = "test:responsive-panel-width";

function Panel({
  defaultWidth,
  edge = "left",
  maxWidth = 560,
}: {
  defaultWidth: number;
  edge?: ResizeEdge;
  maxWidth?: number;
}) {
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: STORAGE_KEY,
    defaultWidth,
    minWidth: 160,
    maxWidth,
    edge,
  });
  return (
    <>
      <button onClick={() => setWidth(350)}>{width}</button>
      <div role="separator" style={{ width: 8, height: 40 }} {...handlers} />
    </>
  );
}

describe("useResizableWidth", () => {
  it("follows a responsive default until the user saves a width", async () => {
    const previous = localStorage.getItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    try {
      // This hook only needs browser storage and React; no navigation is involved.
      await using screen = await render(<Panel defaultWidth={320} />, { router: false });
      expect(screen.container.textContent).toBe("320");
      await screen.rerender(<Panel defaultWidth={200} />);
      expect(screen.container.textContent).toBe("200");

      await act(() => screen.container.querySelector("button")!.click());
      await screen.rerender(<Panel defaultWidth={180} />);
      expect(screen.container.textContent).toBe("350");

      await screen.unmount();
      await using restored = await render(<Panel defaultWidth={200} maxWidth={300} />, {
        router: false,
      });
      expect(restored.container.textContent).toBe("300");
      await restored.rerender(<Panel defaultWidth={200} />);
      expect(restored.container.textContent).toBe("350");
    } finally {
      if (previous === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, previous);
    }
  });

  it.each([
    { edge: "top", releaseY: 450 },
    { edge: "bottom", releaseY: 550 },
  ] as const)(
    "persists the vertical drag distance from the $edge edge",
    async ({ edge, releaseY }) => {
      const previous = localStorage.getItem(STORAGE_KEY);
      localStorage.removeItem(STORAGE_KEY);
      try {
        // This hook only needs browser storage and React; no navigation is involved.
        await using screen = await render(<Panel defaultWidth={280} edge={edge} />, {
          router: false,
        });
        const handle = screen.getByRole("separator").element();
        using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
        const pointer = { bubbles: true, pointerId: 1, button: 0, clientX: 500, clientY: 500 };
        await act(() => {
          handle.dispatchEvent(new PointerEvent("pointerdown", pointer));
          handle.dispatchEvent(
            new PointerEvent("pointerup", { ...pointer, clientX: 530, clientY: releaseY }),
          );
        });
        expect(localStorage.getItem(STORAGE_KEY)).toBe("330");
        expect(screen.container.textContent).toBe("330");
      } finally {
        if (previous === null) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, previous);
      }
    },
  );
});
