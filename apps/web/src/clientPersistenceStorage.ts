import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";

import { connectStorageNamespace, isConnectServerBuild } from "./cloud/connectServer";
import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

const CLIENT_SETTINGS_STORAGE_KEY = `${connectStorageNamespace}:client-settings:v1`;

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  const stored = getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
  // The original Connect site followed the browser language without persisting a preference.
  return (
    stored ?? (isConnectServerBuild ? { ...DEFAULT_CLIENT_SETTINGS, language: "system" } : null)
  );
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
