import { createBrowserStorage } from "@t3tools/client-browser/storage";
import { m } from "../i18n/messages";
import { projectFaviconCache } from "../assets/projectFaviconCache";
import { browserThreadTriageOutboxStore } from "./threadTriageOutboxStore";
import { connectStorageNamespace } from "../cloud/connectServer";
import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { makeConnectProofKeyStore } from "../cloud/dpop";
export type { CatalogBackend } from "@t3tools/client-browser/storage";
export const {
  layer,
  makeCatalogStore,
  makeBrowserPullRequestRoutingPermissions,
  LEGACY_DATABASE_NAME,
} = createBrowserStorage({
  namespace: connectStorageNamespace,
  m,
  desktopBridge: () => window.desktopBridge,
  relayUrl: () => resolveCloudPublicConfig().relayUrl,
  makeConnectProofKeyStore,
  triage: browserThreadTriageOutboxStore,
  favicons: projectFaviconCache,
});
