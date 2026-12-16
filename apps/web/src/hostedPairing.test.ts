import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "./lib/storage";
import {
  legacyConnectLocation,
  loadDefaultService,
  rememberConnectDestination,
  takeConnectDestination,
} from "./cloud/connectServer";
import {
  buildHostedPairingUrl,
  hasHostedPairingRequest,
  readHostedPairingRequest,
} from "./hostedPairing";

describe("hostedPairing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("only offers direct sign-in for an exact HTTPS origin and never follows config redirects", async () => {
    const origin = "https://connect.example.test";
    const other = "https://other.example.test";
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ defaultService: origin }))
      .mockResolvedValueOnce(Response.json({ defaultService: other }))
      .mockResolvedValueOnce(Response.json({ defaultService: origin + "/oauth" }))
      .mockRejectedValueOnce(new TypeError("redirect"));
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("window", { location: new URL("http://connect.example.test") });
    expect(await loadDefaultService()).toBeNull();
    expect(request).not.toHaveBeenCalled();
    vi.stubGlobal("window", { location: new URL(origin) });
    expect(await loadDefaultService()).toEqual({ origin, sameOrigin: true });
    expect(request).toHaveBeenCalledWith(
      "/config.json",
      expect.objectContaining({
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      }),
    );
    expect(await loadDefaultService()).toEqual({ origin: other, sameOrigin: false });
    expect(await loadDefaultService()).toBeNull();
    expect(await loadDefaultService()).toBeNull();
  });

  it("keeps pairing and shared links on the bundled origin and reuses its device identity", async () => {
    vi.stubEnv("MODE", "connect-server");
    vi.stubGlobal("window", { location: new URL("https://private.example.test") });
    vi.resetModules();
    const pairing = await import("./hostedPairing");
    const { connectStorageNamespace } = await import("./cloud/connectServer");
    expect(pairing.isHostedStaticApp()).toBe(true);
    expect(pairing.configuredHostedAppUrl()).toBe("https://private.example.test");
    expect(connectStorageNamespace).toBe("kode-connect-web");
  });

  it("resolves the old service and host together and preserves encoded project thread ids", () => {
    expect(legacyConnectLocation("service=private&host=mac&thread=thread%3Aproject%3A42")).toEqual({
      service: "private",
      host: "mac",
      thread: "thread:project:42",
    });
    expect(legacyConnectLocation("host=mac&thread=thread%3Aproject%3A42")).toBeNull();
    expect(legacyConnectLocation("service=private&host=mac&thread=..")?.thread).toBeNull();
  });

  it("returns to an old conversation only for the matching service and login in this tab", () => {
    const resumeConnect = { service: "private", host: "mac", thread: "thread:42" };
    vi.stubGlobal("window", { history: { state: { resumeConnect } } });
    vi.stubGlobal("sessionStorage", createMemoryStorage());
    const callback = "https://connect.example.test/connect-callback?state=login&code=unused";
    rememberConnectDestination("other", "login");
    expect(takeConnectDestination(callback)).toBeNull();
    rememberConnectDestination("private", "login");
    expect(takeConnectDestination(callback.replace("login", "other"))).toBeNull();
    expect(takeConnectDestination(callback)).toBe(
      "/app#service=private&host=mac&thread=thread%3A42",
    );
    expect(takeConnectDestination(callback)).toBeNull();
  });

  it("reads hosted pairing host and query token parameters", () => {
    const url = new URL("https://app.t3.codes/pair?host=100.64.1.2:3773&token=ABCD1234");

    expect(readHostedPairingRequest(url)).toEqual({
      host: "100.64.1.2:3773",
      token: "ABCD1234",
      label: "",
    });
    expect(hasHostedPairingRequest(url)).toBe(true);
  });

  it("prefers hash tokens so generated hosted links do not put credentials in search params", () => {
    vi.stubEnv("VITE_HOSTED_APP_URL", "https://preview.t3.codes");

    const url = new URL(
      buildHostedPairingUrl({
        host: "https://backend.example.com:3773",
        token: "pairing-token",
        label: "Workstation",
      }),
    );

    expect(url.origin).toBe("https://preview.t3.codes");
    expect(url.pathname).toBe("/pair");
    expect(url.searchParams.get("host")).toBe("https://backend.example.com:3773");
    expect(url.searchParams.get("label")).toBe("Workstation");
    expect(url.searchParams.has("token")).toBe(false);
    expect(url.hash).toBe("#token=pairing-token");
  });
});
