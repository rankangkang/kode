import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = {
    localStorage,
  } as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it("offers legacy text only to the same Connect account, host and thread without consuming the original", async () => {
    const storage = createLocalStorageStub();
    const { readLegacyConnectDraft } = await import("./cloud/connectServer");
    const scope = JSON.stringify(["instance", "prior-generation", "alice", "host"]);
    const key = "kode-connect-web:draft:" + JSON.stringify([scope, "thread"]);
    const value = JSON.stringify({ text: "unfinished", runtimeMode: "full-access" });
    storage.setItem("kode-connect-web:draft:invalid", "{");
    storage.setItem(key, value);
    const read = () => readLegacyConnectDraft(storage, "instance", "alice", "host", "thread");
    expect(readLegacyConnectDraft(storage, "other", "alice", "host", "thread")).toBeNull();
    expect(readLegacyConnectDraft(storage, "instance", "bob", "host", "thread")).toBeNull();
    expect(readLegacyConnectDraft(storage, "instance", "alice", "other", "thread")).toBeNull();
    expect(readLegacyConnectDraft(storage, "instance", "alice", "host", "other")).toBeNull();
    const draft = read();
    expect(draft).toEqual({ text: "unfinished", marker: expect.any(String) });
    storage.setItem(draft!.marker, "1");
    expect(read()).toBeNull();
    expect(storage.getItem(key)).toBe(value);
  });

  it("keeps the ordinary Web preferences intact when Connect is hosted at the same origin", async () => {
    const { localStorage } = getTestWindow();
    vi.stubEnv("MODE", "connect-server");
    localStorage.setItem("t3code:client-settings:v1", "unrelated");
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    expect(readBrowserClientSettings()?.language).toBe("system");
    writeBrowserClientSettings(DEFAULT_CLIENT_SETTINGS);
    expect(readBrowserClientSettings()?.language).toBe(DEFAULT_CLIENT_SETTINGS.language);
    expect(localStorage.getItem("t3code:client-settings:v1")).toBe("unrelated");
  });

  it.each(['{"wordWrap":"invalid"}'])(
    "does not treat invalid saved settings as absent: %s",
    async (value) => {
      const testWindow = getTestWindow();
      testWindow.localStorage.setItem("t3code:client-settings:v1", value);
      const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

      expect(() => readBrowserClientSettings()).toThrow(
        expect.objectContaining({
          _tag: "LocalStorageOperationError",
          operation: "decode",
          storageKey: "t3code:client-settings:v1",
        }),
      );
      expect(testWindow.localStorage.getItem("t3code:client-settings:v1")).toBe(value);
    },
  );
});
