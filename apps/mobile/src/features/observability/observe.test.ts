import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { configure, dispatchEvents, loadPreferences } = vi.hoisted(() => ({
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => {}),
  loadPreferences: vi.fn<
    () => Promise<{
      readonly crashReportsEnabled?: boolean;
      readonly connectionTracesEnabled?: boolean;
    }>
  >(),
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        appVariant: "production",
        relay: { url: "https://relay.example.test" },
      },
    },
  },
}));

vi.mock("expo-observe", () => ({
  Observe: {
    configure,
    dispatchEvents,
    reportError: vi.fn(),
  },
}));

vi.mock("../../persistence/imperative", () => ({
  loadPreferences,
}));

const settleDynamicImports = async () => {
  await vi.dynamicImportSettled();
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("mobile observability defaults", () => {
  it("disables native Observe dispatching immediately on boot and keeps it off when unset", async () => {
    vi.stubGlobal("__DEV__", true);
    loadPreferences.mockResolvedValue({});

    await import("./observe");
    expect(configure).toHaveBeenCalledTimes(1);
    expect(configure).toHaveBeenCalledWith({
      dispatchingEnabled: false,
      environment: "production",
    });

    await settleDynamicImports();
    expect(configure).toHaveBeenCalledTimes(1);
    expect(dispatchEvents).not.toHaveBeenCalled();
  });

  it("enables crash reporting only when crashReportsEnabled is explicitly true", async () => {
    vi.stubGlobal("__DEV__", true);
    loadPreferences.mockResolvedValue({ crashReportsEnabled: true });

    await import("./observe");
    expect(configure).toHaveBeenNthCalledWith(1, {
      dispatchingEnabled: false,
      environment: "production",
    });

    await settleDynamicImports();
    expect(configure).toHaveBeenNthCalledWith(2, {
      dispatchingEnabled: true,
      environment: "production",
    });
    expect(dispatchEvents).not.toHaveBeenCalled();
  });

  it("keeps crash reporting off when preferences fail to load", async () => {
    vi.stubGlobal("__DEV__", true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    loadPreferences.mockRejectedValue(new Error("storage unavailable"));

    try {
      await import("./observe");
      await settleDynamicImports();
      expect(configure).toHaveBeenCalledTimes(1);
      expect(configure).toHaveBeenCalledWith({
        dispatchingEnabled: false,
        environment: "production",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps connection traces off by default and enables them only when explicitly true", async () => {
    loadPreferences.mockResolvedValue({});
    const unsetModule = await import("./diagnosticsSetting");
    await settleDynamicImports();
    expect(unsetModule.connectionTracesEnabled()).toBe(false);

    vi.resetModules();
    loadPreferences.mockResolvedValue({ connectionTracesEnabled: true });
    const enabledModule = await import("./diagnosticsSetting");
    await settleDynamicImports();
    expect(enabledModule.connectionTracesEnabled()).toBe(true);
  });
});
