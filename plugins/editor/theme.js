import * as monaco from "./editor.js";
import { Color } from "monaco-editor/base/common/color.js";

export const editorPresentation = {
  fontSize: 13,
  lineHeight: 21,
  padding: { top: 10, bottom: 16 },
  lineNumbersMinChars: 4,
  lineDecorationsWidth: 14,
  renderLineHighlight: "line",
  renderLineHighlightOnlyWhenFocus: true,
  overviewRulerBorder: false,
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    verticalSliderSize: 5,
    horizontalSliderSize: 5,
    useShadows: false,
  },
};

function contrastRatio(a, b) {
  const first = Color.fromHex(a).getRelativeLuminance() + 0.05;
  const second = Color.fromHex(b).getRelativeLuminance() + 0.05;
  return Math.max(first, second) / Math.min(first, second);
}

function syntaxRules(colors, editorForeground) {
  const background = Color.fromHex(colors.background);
  const foreground = Color.fromHex(editorForeground);
  const dark = background.getRelativeLuminance() < 0.18;
  const luminance = background.getRelativeLuminance() + 0.05;
  const readable = (hex) => {
    const color = Color.fromHex(hex);
    for (const amount of [0, 0.25, 0.5, 0.75]) {
      const candidate = color.mix(foreground, amount);
      const light = candidate.getRelativeLuminance() + 0.05;
      if (Math.max(light, luminance) / Math.min(light, luminance) >= 4.5)
        return candidate.toString().slice(1);
    }
    return editorForeground.slice(1);
  };
  const groups = [
    [editorForeground, ["identifier", "variable", "parameter"]],
    [colors["muted-foreground"], ["delimiter", "operator", "metatag"]],
    [dark ? "#C695E8" : "#9A3F8E", ["keyword", "storage", "tag", "meta.tag"]],
    [dark ? "#A3D19B" : "#2E7D47", ["string", "attribute.value", "regexp"]],
    [
      dark ? "#E3A978" : "#B45A1C",
      ["number", "constant", "string.escape", "attribute.value.number", "attribute.value.unit"],
    ],
    [dark ? "#82B8E8" : "#25649B", ["type", "class", "enum", "interface", "typeParameter"]],
    [dark ? "#E5C787" : "#8C5A1E", ["function", "method", "annotation", "predefined"]],
    [dark ? "#7CC8BE" : "#1F7570", ["namespace"]],
    [
      dark ? "#9EC5E6" : "#355C84",
      ["property", "enumMember", "key", "string.key", "attribute.name", "tag.id", "tag.class"],
    ],
    [colors["destructive-foreground"], ["invalid"]],
  ];
  return [
    ...groups.flatMap(([color, tokens]) =>
      tokens.map((token) => ({ token, foreground: readable(color) })),
    ),
    { token: "comment", foreground: readable(colors["muted-foreground"]), fontStyle: "italic" },
    { token: "emphasis", fontStyle: "italic" },
    { token: "strong", fontStyle: "bold" },
  ];
}

export function applyEditorPalette({ appearance, colors, typography, glass }) {
  const dark = appearance === "dark";
  const root = document.documentElement;
  root.style.colorScheme = dark ? "dark" : "light";
  root.style.fontSize = typography.interfaceSize + "px";
  root.style.setProperty("-webkit-font-smoothing", typography.smoothing);
  root.style.setProperty("--kode-font-sans", typography.sans);
  root.style.setProperty("--kode-font-mono", typography.mono);
  root.style.setProperty("--kode-ui-size", typography.interfaceSize * 0.875 + "px");
  root.style.setProperty("--kode-radius", typography.radius);
  root.style.setProperty("--kode-glass-opacity", glass.opacity);
  root.style.setProperty("--kode-glass-blur", glass.blur);
  root.style.setProperty("--kode-glass-saturation", glass.saturation);
  for (const [token, color] of Object.entries(colors)) {
    root.style.setProperty("--kode-" + token, color);
  }

  const {
    background,
    foreground,
    "code-background": codeBackground,
    "code-foreground": codeForeground,
    popover,
    "popover-foreground": popoverForeground,
    accent,
    "accent-foreground": accentForeground,
    "muted-foreground": muted,
    border,
    primary,
    ring,
    "diff-addition": addition,
    "diff-deletion": deletion,
    "diff-modified": modified,
  } = colors;
  // The workspace is a continuous canvas; the separate code surface belongs to embedded snippets.
  const editorForeground =
    contrastRatio(codeForeground, background) >= 4.5 ? codeForeground : foreground;
  const focusedRow = Color.fromHex(accent).makeOpaque(Color.fromHex(popover)).toString();
  const lineNumberMuted = Color.fromHex(muted)
    .transparent(dark ? 0.58 : 0.65)
    .makeOpaque(Color.fromHex(background))
    .toString();
  const popupBorder = foreground + "1a";
  const rules = syntaxRules(colors, editorForeground);
  const iconColors = Object.fromEntries(
    [
      ["type", ["class", "interface", "enumerator", "constructor"]],
      ["function", ["function", "method", "event"]],
      ["property", ["field", "enumeratorMember", "property"]],
      ["variable", ["variable"]],
    ].flatMap(([token, icons]) =>
      icons.map((icon) => [
        `symbolIcon.${icon}Foreground`,
        "#" + rules.find((rule) => rule.token === token).foreground,
      ]),
    ),
  );
  const transparent = "#00000000";
  const theme = "kode-" + appearance;
  monaco.editor.defineTheme(theme, {
    base: dark ? "vs-dark" : "vs",
    // Inherited language-specific token rules would otherwise override the Kode syntax palette.
    inherit: false,
    rules,
    colors: {
      foreground,
      descriptionForeground: muted,
      disabledForeground: foreground + "66",
      focusBorder: ring,
      "textLink.foreground": primary,
      "textPreformat.foreground": codeForeground,
      "textPreformat.background": codeBackground,
      "editor.background": background,
      "editor.foreground": editorForeground,
      "editorGutter.background": background,
      "editorLineNumber.foreground": lineNumberMuted,
      "editorLineNumber.activeForeground": editorForeground,
      "editorCursor.foreground": editorForeground,
      "editor.lineHighlightBackground": editorForeground + (dark ? "0a" : "06"),
      "editor.lineHighlightBorder": transparent,
      "editor.selectionBackground": primary + "36",
      "editor.inactiveSelectionBackground": primary + "20",
      "editor.selectionHighlightBackground": primary + "14",
      "editor.wordHighlightBackground": primary + "18",
      "editor.wordHighlightStrongBackground": primary + "28",
      "editor.wordHighlightTextBackground": primary + "18",
      "editor.findMatchBackground": colors["search-active"],
      "editor.findMatchForeground": colors["search-active-foreground"],
      "editor.findMatchHighlightBackground": colors["search-match"] + "99",
      "editorOverviewRuler.findMatchForeground": colors["search-active"],
      "editorIndentGuide.background1": editorForeground + (dark ? "0d" : "0e"),
      "editorIndentGuide.activeBackground1": editorForeground + "2c",
      "editorWhitespace.foreground": editorForeground + "2b",
      "editorBracketMatch.background": primary + "12",
      "editorBracketMatch.border": primary + "70",
      ...Object.fromEntries(
        (dark ? ["#A8B9CF", "#C5A7C4", "#99BDB3"] : ["#526C87", "#8B637E", "#47756A"]).flatMap(
          (color, index) => [
            [`editorBracketHighlight.foreground${index + 1}`, color],
            [`editorBracketHighlight.foreground${index + 4}`, color],
          ],
        ),
      ),
      "editorError.foreground": colors["destructive-foreground"],
      "editorWarning.foreground": colors["warning-foreground"],
      "editorInfo.foreground": colors["info-foreground"],
      "editorUnicodeHighlight.border": colors["warning-foreground"],
      "editorGhostText.foreground": muted,
      "editorStickyScroll.background": background,
      "editorStickyScrollGutter.background": background,
      "editorStickyScrollHover.background": accent,
      "editorStickyScroll.border": border,
      "editorStickyScroll.shadow": transparent,
      "editorOverviewRuler.background": transparent,
      "editorOverviewRuler.border": transparent,
      "scrollbar.shadow": transparent,
      "scrollbarSlider.background": colors.scrollbar,
      "scrollbarSlider.hoverBackground": colors["scrollbar-hover"],
      "scrollbarSlider.activeBackground": colors["scrollbar-hover"],
      "widget.border": popupBorder,
      "widget.shadow": dark ? "#00000066" : "#00000024",
      "editorWidget.background": popover,
      "editorWidget.foreground": popoverForeground,
      "editorWidget.border": popupBorder,
      "editorWidget.resizeBorder": border,
      "editorHoverWidget.background": popover,
      "editorHoverWidget.foreground": popoverForeground,
      "editorHoverWidget.border": popupBorder,
      "editorHoverWidget.statusBarBackground": background,
      "editorSuggestWidget.background": popover,
      "editorSuggestWidget.foreground": popoverForeground,
      "editorSuggestWidget.border": popupBorder,
      "editorSuggestWidget.selectedBackground": focusedRow,
      "editorSuggestWidget.selectedForeground": accentForeground,
      "editorSuggestWidget.highlightForeground": primary,
      "editorSuggestWidget.focusHighlightForeground": primary,
      ...iconColors,
      "menu.background": popover,
      "menu.foreground": popoverForeground,
      "menu.selectionBackground": accent,
      "menu.selectionForeground": accentForeground,
      "menu.separatorBackground": border,
      "menu.border": popupBorder,
      "input.background": background,
      "input.foreground": foreground,
      "input.border": colors.input,
      "input.placeholderForeground": muted,
      "inputOption.activeBackground": primary + "1a",
      "inputOption.activeBorder": ring,
      "inputOption.activeForeground": foreground,
      "button.background": primary,
      "button.foreground": colors["primary-foreground"],
      "button.hoverBackground": primary + "d9",
      "button.secondaryBackground": accent,
      "button.secondaryForeground": accentForeground,
      "toolbar.hoverBackground": accent,
      "list.activeSelectionBackground": accent,
      "list.activeSelectionForeground": accentForeground,
      "list.inactiveSelectionBackground": accent,
      "list.inactiveSelectionForeground": accentForeground,
      "list.focusBackground": accent,
      "list.focusForeground": accentForeground,
      "list.hoverBackground": accent,
      "list.highlightForeground": primary,
      "list.focusHighlightForeground": primary,
      "quickInput.background": popover,
      "quickInput.foreground": popoverForeground,
      "quickInputTitle.background": background,
      "quickInputList.focusBackground": accent,
      "quickInputList.focusForeground": accentForeground,
      "peekView.border": border,
      "peekViewTitle.background": popover,
      "peekViewTitleLabel.foreground": popoverForeground,
      "peekViewTitleDescription.foreground": muted,
      "peekViewResult.background": popover,
      "peekViewResult.fileForeground": popoverForeground,
      "peekViewResult.lineForeground": muted,
      "peekViewResult.selectionBackground": accent,
      "peekViewResult.selectionForeground": accentForeground,
      "peekViewResult.matchHighlightBackground": primary + "30",
      "peekViewEditor.background": background,
      "peekViewEditorGutter.background": background,
      "peekViewEditorStickyScroll.background": background,
      "peekViewEditorStickyScrollGutter.background": background,
      "peekViewEditor.matchHighlightBackground": primary + "30",
      "diffEditor.insertedLineBackground": addition + "16",
      "diffEditor.removedLineBackground": deletion + "16",
      "diffEditor.insertedTextBackground": addition + "38",
      "diffEditor.removedTextBackground": deletion + "38",
      "diffEditor.border": border,
      "diffEditor.diagonalFill": border,
      "diffEditorOverview.insertedForeground": addition,
      "diffEditorOverview.removedForeground": deletion,
      "editorGutter.addedBackground": addition,
      "editorGutter.deletedBackground": deletion,
      "editorGutter.modifiedBackground": modified,
    },
  });
  monaco.editor.setTheme(theme);
  return {
    ...editorPresentation,
    fontFamily: typography.mono,
    fontSize: typography.codeSize,
    lineHeight: Math.round(typography.codeSize * 1.6),
    suggestLineHeight: Math.max(
      Math.round(typography.codeSize * 1.6),
      Math.round(typography.interfaceSize * 1.75),
    ),
  };
}
