import { createSoftwareKeyboardStore } from "@t3tools/client-browser/software-keyboard";
import { MOBILE_SHAPE, MOBILE_TYPOGRAPHY } from "@t3tools/shared/mobileDesignTokens";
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
  document.documentElement.classList.toggle("dark", appearance.matches);
  document.documentElement.style.colorScheme = appearance.matches ? "dark" : "light";
  const variables = getMobileThemeVariables(
    DEFAULT_MOBILE_THEME_ID,
    appearance.matches ? "dark" : "light",
  );
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", variables["--color-screen"]);
  for (const [key, value] of Object.entries(variables))
    document.documentElement.style.setProperty(key.replace("--color-", "--mobile-"), value);
}
document.documentElement.style.setProperty("--mobile-group-radius", `${MOBILE_SHAPE.group.ios}px`);
for (const [role, value] of Object.entries(MOBILE_TYPOGRAPHY)) {
  document.documentElement.style.setProperty(`--mobile-${role}-size`, `${value.fontSize}px`);
  document.documentElement.style.setProperty(`--mobile-${role}-height`, `${value.lineHeight}px`);
}
applyTheme();
appearance.addEventListener("change", applyTheme);
import.meta.hot?.dispose(() => appearance.removeEventListener("change", applyTheme));
const keyboard = createSoftwareKeyboardStore(window, false);
const viewport = window.visualViewport;
function fitKeyboardViewport() {
  const open = keyboard.getSnapshot() && viewport?.scale === 1;
  const style = document.documentElement.style;
  if (open && viewport) {
    style.setProperty("--app-height", `${viewport.height}px`);
    style.setProperty("--app-top", `${viewport.offsetTop}px`);
    style.setProperty(
      "--keyboard-inset",
      `${Math.max(0, innerHeight - viewport.height - viewport.offsetTop)}px`,
    );
  } else {
    for (const key of ["--app-height", "--app-top", "--keyboard-inset"]) style.removeProperty(key);
  }
}
const stopKeyboard = keyboard.subscribe(fitKeyboardViewport);
viewport?.addEventListener("scroll", fitKeyboardViewport);
fitKeyboardViewport();
import.meta.hot?.dispose(() => {
  stopKeyboard();
  viewport?.removeEventListener("scroll", fitKeyboardViewport);
});
initializeGT({
  defaultLocale: "en",
  locales: ["zh"],
  loadTranslations: async (locale) =>
    locale === "zh" ? (await import("./i18n/translations/zh.json")).default : {},
});
if (location.hash === "#install") location.replace("/onboarding#install");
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
