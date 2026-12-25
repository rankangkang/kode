import { DEFAULT_CODE_FONT_SIZE, DEFAULT_INTERFACE_FONT_SIZE } from "@t3tools/contracts/settings";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";
import { DEFAULT_CODE_FONT_STACK, DEFAULT_SANS_FONT_STACK } from "~/appearanceFonts";

function readEditorAppearance() {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const appearance = root.classList.contains("dark") ? "dark" : "light";
  const defaults = appearance === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  canvas.style.colorScheme = appearance;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  canvas.style.setProperty("display", "none", "important");
  document.body.append(canvas);
  const painted = getComputedStyle(canvas);

  const value = (token: string) => styles.getPropertyValue("--" + token).trim();
  const color = (token: string, backdrop?: string, fallback = "#00000000") => {
    context.clearRect(0, 0, 1, 1);
    if (backdrop) {
      context.fillStyle = backdrop;
      context.fillRect(0, 0, 1, 1);
    }
    // Canvas cannot resolve light-dark() in custom properties without a styled element.
    canvas.style.setProperty("color", `var(--${token}, ${fallback})`, "important");
    context.fillStyle = painted.color;
    context.fillRect(0, 0, 1, 1);
    const rgba = [...context.getImageData(0, 0, 1, 1).data];
    return (
      "#" +
      rgba
        .slice(0, rgba[3] === 255 ? 3 : 4)
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")
    );
  };
  try {
    const background = color("background", defaults.canvas);
    const codeBackground = color("code-background", background);
    const popover = color("popover", background);
    const primary = color("primary", background);

    return {
      type: "palette",
      appearance,
      glass: {
        opacity: value("glass-opacity") || "80%",
        blur: value("glass-blur") || "12px",
        saturation: value("glass-saturation") || "1.14",
      },
      colors: {
        background,
        foreground: color("contrast-foreground", background),
        "code-background": codeBackground,
        "code-foreground": color("code-foreground", codeBackground),
        popover,
        "popover-foreground": color("contrast-popover-foreground", popover),
        accent: color("accent"),
        "accent-foreground": color("contrast-accent-foreground", popover),
        border: color("contrast-border"),
        input: color("contrast-input"),
        "muted-foreground": color("contrast-muted-foreground", background),
        primary,
        "primary-foreground": color("primary-foreground", primary),
        ring: color("ring", background),
        "info-foreground": color("info-foreground", background),
        "warning-foreground": color("warning-foreground", background),
        "destructive-foreground": color("destructive-foreground", background),
        "diff-addition": color("diff-addition", background),
        "diff-deletion": color("diff-deletion", background),
        "diff-modified": color("diff-modified-icon", background),
        scrollbar: color("app-scrollbar-thumb"),
        "scrollbar-hover": color("app-scrollbar-thumb-hover"),
        "search-match": color(
          "app-theme-search-match-background",
          background,
          defaults.searchMatchBackground,
        ),
        "search-active": color(
          "app-theme-search-match-active-background",
          background,
          defaults.searchMatchActiveBackground,
        ),
        "search-active-foreground": color(
          "app-theme-search-match-active-foreground",
          background,
          defaults.searchMatchActiveForeground,
        ),
      },
      typography: {
        sans: value("font-sans") || DEFAULT_SANS_FONT_STACK,
        mono: value("font-mono") || DEFAULT_CODE_FONT_STACK,
        codeSize: Number.parseFloat(value("font-size-code")) || DEFAULT_CODE_FONT_SIZE,
        interfaceSize: Number.parseFloat(styles.fontSize) || DEFAULT_INTERFACE_FONT_SIZE,
        radius: value("radius") || "8px",
        smoothing: styles.getPropertyValue("-webkit-font-smoothing"),
      },
    };
  } finally {
    canvas.remove();
  }
}

export function syncEditorAppearance(port: MessagePort) {
  let previous = "";
  const update = () => {
    const palette = readEditorAppearance();
    if (!palette) return;
    const signature = JSON.stringify(palette);
    if (signature === previous) return;
    previous = signature;
    port.postMessage(palette);
  };
  // Read the painted variables after theme and typography settings have updated the host document.
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme-id", "data-diff-color-scheme"],
  });
  update();
  return () => observer.disconnect();
}
