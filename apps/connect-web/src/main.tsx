import { getMobileThemeVariables, DEFAULT_MOBILE_THEME_ID } from "@t3tools/shared/mobileTheme";
import { createRoot } from "react-dom/client";
import { RegistryContext } from "@effect/atom-react";
import { GTProvider, initializeGT } from "gt-react";
import { App } from "./App";
import { receiveLogin } from "./auth";
import { registry } from "./runtime";
import "./style.css";
const appearance = matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  document.documentElement.style.colorScheme = appearance.matches ? "dark" : "light";
  const variables = getMobileThemeVariables(
    DEFAULT_MOBILE_THEME_ID,
    appearance.matches ? "dark" : "light",
  );
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", variables["--color-screen"]);
  for (const [key, value] of Object.entries(variables))
    document.documentElement.style.setProperty(key, value);
}
applyTheme();
appearance.addEventListener("change", applyTheme);
import.meta.hot?.dispose(() => appearance.removeEventListener("change", applyTheme));
initializeGT({
  defaultLocale: "en",
  locales: ["zh"],
  loadTranslations: async (locale) =>
    locale === "zh" ? (await import("./i18n/translations/zh.json")).default : {},
});
const startupError = await receiveLogin().then(
  () => "",
  (error) => (error instanceof Error ? error.message : String(error)),
);
const defaultService = await fetch("/config.json", {
  cache: "no-store",
  signal: AbortSignal.timeout(5000),
})
  .then(async (response) => {
    if (!response.ok) return "";
    const config: unknown = await response.json();
    return config &&
      typeof config === "object" &&
      "defaultService" in config &&
      typeof config.defaultService === "string"
      ? config.defaultService
      : "";
  })
  .catch(() => "");
createRoot(document.getElementById("root")!).render(
  <RegistryContext value={registry}>
    <GTProvider locale={navigator.language.startsWith("zh") ? "zh" : "en"}>
      <App startupError={startupError} defaultService={defaultService} />
    </GTProvider>
  </RegistryContext>,
);
