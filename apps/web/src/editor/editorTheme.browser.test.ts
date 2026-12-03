import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { syncEditorAppearance } from "./editorTheme";

it("updates the retained editor for palette, typography and diff colors independently of the document", async () => {
  const root = document.documentElement;
  const oldClass = root.getAttribute("class");
  const oldStyle = root.getAttribute("style");
  const channel = new MessageChannel();
  const received = vi.fn();
  channel.port2.onmessage = ({ data }) => received(data);
  root.classList.remove("dark");
  root.style.setProperty("--code-background", "#f0ede7");
  root.style.setProperty("--code-foreground", "#23272b");
  root.style.setProperty("--font-size-code", "13px");
  root.style.setProperty("--glass-opacity", "80%");
  const stop = syncEditorAppearance(channel.port1);
  try {
    await vi.waitFor(() =>
      expect(received).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "palette",
          appearance: "light",
          colors: expect.objectContaining({
            "code-background": "#f0ede7",
            "code-foreground": "#23272b",
          }),
          typography: expect.objectContaining({ codeSize: 13 }),
          glass: expect.objectContaining({ opacity: "80%" }),
        }),
      ),
    );
    root.style.setProperty("--code-background", "#eef5fa");
    root.style.setProperty("--font-size-code", "16px");
    root.style.setProperty("--glass-opacity", "100%");
    root.style.setProperty("--glass-blur", "0px");
    await vi.waitFor(() =>
      expect(received).toHaveBeenLastCalledWith(
        expect.objectContaining({
          appearance: "light",
          colors: expect.objectContaining({ "code-background": "#eef5fa" }),
          typography: expect.objectContaining({ codeSize: 16 }),
          glass: expect.objectContaining({ opacity: "100%", blur: "0px" }),
        }),
      ),
    );
    root.classList.add("dark");
    root.style.setProperty("--code-background", "#18202c");
    root.style.setProperty("--diff-addition", "light-dark(#314159, #91b8dd)");
    root.style.setProperty("--app-scrollbar-thumb", "rgb(255 255 255 / 36%)");
    await vi.waitFor(() =>
      expect(received).toHaveBeenLastCalledWith(
        expect.objectContaining({
          appearance: "dark",
          colors: expect.objectContaining({
            "code-background": "#18202c",
            "diff-addition": "#91b8dd",
            scrollbar: "#ffffff5c",
          }),
          typography: expect.objectContaining({ codeSize: 16 }),
        }),
      ),
    );
  } finally {
    stop();
    channel.port1.close();
    channel.port2.close();
    if (oldClass === null) root.removeAttribute("class");
    else root.setAttribute("class", oldClass);
    if (oldStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", oldStyle);
  }
});
