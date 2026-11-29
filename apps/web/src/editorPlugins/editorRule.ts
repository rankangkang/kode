const RULE_DIRECTORY = ".cursor/rules";
const MAX_RULE_STEM_LENGTH = 64;

export const editorRuleDirectory = RULE_DIRECTORY;

function fileStem(path: string): string {
  const fileName = path.split("/").at(-1) ?? "selection";
  const withoutExtension =
    fileName.startsWith(".") && fileName.indexOf(".", 1) < 0
      ? fileName.slice(1)
      : fileName.replace(/\.[^./]+$/, "");
  const normalized = withoutExtension
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_RULE_STEM_LENGTH);
  return normalized || "selection";
}

export function editorRuleStem(path: string, selection = ""): string {
  const declaration = selection.match(
    /\b(?:function|class|interface|type|const|let|var)\s+([a-zA-Z0-9_-]+)/,
  )?.[1];
  const firstLine = selection.split(/\r?\n/, 1)[0]?.trim();
  const selectedStem = declaration ?? firstLine?.replace(/^[^a-zA-Z0-9]+/, "");
  const normalized = selectedStem
    ?.replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_RULE_STEM_LENGTH);
  return `${normalized || fileStem(path)}-rule`;
}

export function editorRulePath(stem: string, existingPaths: ReadonlySet<string>): string {
  const base = `${RULE_DIRECTORY}/${stem}`;
  const first = `${base}.mdc`;
  if (!existingPaths.has(first)) return first;
  for (let index = 2; index <= 100; index++) {
    const candidate = `${base}-${index}.mdc`;
    if (!existingPaths.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}.mdc`;
}

export function editorRuleContents(selection: string): string {
  return `---
description:
globs:
alwaysApply: false
---

${selection.trimEnd()}
`;
}
