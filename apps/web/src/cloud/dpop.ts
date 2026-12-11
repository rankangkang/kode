import { createBrowserDpop } from "@t3tools/client-browser/dpop";
import { m } from "../i18n/messages";
export { BrowserDpopError, type BrowserDpopKey } from "@t3tools/client-browser/dpop";
export const { layer, loadOrCreateProofKey, makeConnectProofKeyStore, CONNECT_KEY_DATABASE_NAME } =
  createBrowserDpop({ namespace: "t3code", m, desktopBridge: () => window.desktopBridge });
