import { describe, expect, it } from "@effect/vitest";
import { editorRuleContents, editorRulePath, editorRuleStem } from "./editorRule";

describe("editor rules", () => {
  it("derive a readable rule name from the source file", () => {
    expect(
      editorRuleStem("src/components/OverlayViewClass.ts", "function createOverlayViewClass()"),
    ).toBe("createOverlayViewClass-rule");
    expect(editorRuleStem("src/components/OverlayViewClass.ts")).toBe("OverlayViewClass-rule");
    expect(editorRuleStem(".env")).toBe("env-rule");
  });

  it("adds a suffix instead of overwriting an existing rule", () => {
    expect(
      editorRulePath("OverlayViewClass-rule", new Set([".cursor/rules/OverlayViewClass-rule.mdc"])),
    ).toBe(".cursor/rules/OverlayViewClass-rule-2.mdc");
  });

  it("keeps the selected source in a manual mdc rule", () => {
    expect(editorRuleContents("return value;")).toBe(
      "---\n" +
        "description:\n" +
        "globs:\n" +
        "alwaysApply: false\n" +
        "---\n\n" +
        "return value;\n",
    );
  });
});
