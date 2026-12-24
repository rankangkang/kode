import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_IOS_PERSONAL_TEAM: process.env.T3CODE_IOS_PERSONAL_TEAM ?? "",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: process.env.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID ?? "",
    KODE_AUTH_HOST: process.env.KODE_AUTH_HOST ?? "",
    KODE_HOSTED_APP_HOST: process.env.KODE_HOSTED_APP_HOST ?? "",
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.cmkk.kode"],
  ["production", "com.cmkk.kode"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toEqual([]);
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
  expect(config.extra?.eas?.observe?.endpointUrl).toBe("https://observe.invalid");
  expect(appleAppSiteAssociation.applinks.details).toEqual([]);
  expect(assetLinks).toEqual([]);
});

it("keeps associated domains for non-Personal Team builds", async () => {
  vi.stubEnv("KODE_AUTH_HOST", "auth.example.com");
  vi.stubEnv("KODE_HOSTED_APP_HOST", "app.example.com");

  const config = await loadConfig("production");
  expect(config.ios?.associatedDomains).toEqual([
    "applinks:auth.example.com",
    "webcredentials:auth.example.com",
    "applinks:app.example.com",
  ]);
});

it("keeps Personal Team builds free of unsupported iOS entitlements and extensions", async () => {
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "1");
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID", "com.example.kode");
  vi.stubEnv("KODE_AUTH_HOST", "auth.example.com");
  vi.stubEnv("KODE_HOSTED_APP_HOST", "app.example.com");

  const config = await loadConfig("production");
  expect(config.ios?.bundleIdentifier).toBe("com.example.kode");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.ios?.entitlements).toEqual({
    "keychain-access-groups": ["$(AppIdentifierPrefix)com.example.kode"],
  });
  expect(config.extra?.iosPersonalTeamBuild).toBe(true);
  const notifications = config.plugins?.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "expo-notifications",
  );
  expect(notifications?.[1]).toMatchObject({ enableRemoteNotifications: false });
  expect(JSON.stringify(config.plugins)).not.toContain("expo-widgets");
});

it("gives expo-observe a project ID while leaving OTA and dispatch unconfigured", async () => {
  const config = await loadConfig("production");
  expect(config.extra?.eas?.projectId).toBe("00000000-0000-0000-0000-000000000000");
  expect(config.updates?.enabled).toBe(false);
  expect(config.updates?.url).toBeUndefined();
  expect(config.extra?.eas?.observe?.endpointUrl).toBe("https://observe.invalid");
});
