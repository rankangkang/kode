import { expect, it } from "vite-plus/test";
import { selectT3CodeAppearance } from "./DesktopLegacyLocalStorage.ts";

it("selects only compatible appearance preferences from the original profile", () => {
  const values = new Map([
    ["t3code:theme", "custom-theme"],
    ["t3code:theme-follow-system", "true"],
    ["t3code:theme-halves:v1", '{"dark":"custom-theme"}'],
    ["t3code:themes:v1", "[]"],
    ["t3code:composer-drafts:v1", "old drafts"],
    ["t3.backgroundActivity.clientId", "old install"],
    ["unrelated-auth-state", "not part of appearance"],
  ]);
  expect(selectT3CodeAppearance(values)).toEqual({
    theme: "custom-theme",
    appearance: "system",
    halves: '{"dark":"custom-theme"}',
    customThemes: "[]",
  });
  expect(selectT3CodeAppearance(new Map([["t3code:theme", "x".repeat(129)]]))).toBeNull();
});
