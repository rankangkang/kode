import { describe, expect, it } from "vite-plus/test";
import { matchesKodeConnectService, type KodeConnectService } from "./kodeConnect.ts";
import { isConnectRedirectUri, readConnectAuthorizationResponse } from "./oauth.ts";

describe("Connect OAuth callback identity", () => {
  const expected = {
    redirectUri: "https://client.example/connect-callback",
    issuer: "https://issuer.example",
    state: "transaction-a",
  };
  const reply = (fields: Record<string, string>) =>
    expected.redirectUri + "?" + new URLSearchParams(fields);
  const valid = reply({ state: expected.state, iss: expected.issuer, code: "one-time-code" });
  it("accepts only the exact callback, state and response issuer", () => {
    expect(readConnectAuthorizationResponse(valid, expected)).toEqual({
      type: "code",
      code: "one-time-code",
    });
    for (const wrong of [
      valid.replace("client.example", "another.example"),
      valid.replace("connect-callback", "connect-callback/"),
      valid.replace("transaction-a", "transaction-b"),
      valid.replace("issuer.example", "other.example"),
      valid + "&state=transaction-a",
      valid + "&iss=https%3A%2F%2Fissuer.example",
      valid + "&code=another",
      valid + "&error=access_denied",
      valid + "#unexpected",
      reply({ state: expected.state, code: "code" }),
    ])
      expect(readConnectAuthorizationResponse(wrong, expected)).toBeUndefined();
    expect(
      readConnectAuthorizationResponse(
        reply({ state: expected.state, iss: expected.issuer, error: "access_denied" }),
        expected,
      ),
    ).toEqual({ type: "denied" });
  });
  it("keeps registered platform callback boundaries distinct", () => {
    expect(isConnectRedirectUri(expected.redirectUri, "web")).toBe(true);
    expect(isConnectRedirectUri("http://localhost:5173/connect-callback", "web")).toBe(true);
    expect(isConnectRedirectUri("http://company.example/connect-callback", "web")).toBe(false);
    expect(
      isConnectRedirectUri(
        "https://client.example/connect-callback?next=https://elsewhere.example",
        "web",
      ),
    ).toBe(false);
    expect(isConnectRedirectUri("http://127.0.0.1:49153/kode-connect/callback", "desktop")).toBe(
      true,
    );
    expect(isConnectRedirectUri("http://127.0.0.1:49153/kode-connect/callback", "cli")).toBe(true);
    expect(isConnectRedirectUri("http://0.0.0.0:49153/kode-connect/callback", "desktop")).toBe(
      false,
    );
    expect(isConnectRedirectUri(expected.redirectUri, "desktop")).toBe(false);
    expect(isConnectRedirectUri("com.cmkk.kode-connect-dev://oauth/callback", "mobile")).toBe(true);
    expect(isConnectRedirectUri("t3code://oauth/callback", "mobile")).toBe(false);
    expect(isConnectRedirectUri("com.cmkk.kode-connect-dev://other/callback", "mobile")).toBe(
      false,
    );
  });
});

it("pins the current OAuth client across capability and platform changes", () => {
  const serviceId = "https://connect.example";
  const service = (
    desktop: string,
    web?: string,
    options: Partial<Pick<KodeConnectService["version"], "capabilities" | "hostTunnelUrl">> = {},
  ): KodeConnectService => {
    const version = {
      major: 1,
      apiBaseUrl: serviceId + "/v1",
      authentication: {
        profile: "oauth2-pkce-dpop-v1",
        issuer: serviceId,
        resourceMetadataUrl: serviceId + "/.well-known/oauth-protected-resource",
        clientIds: { desktop, ...(web ? { web } : {}) },
      },
      environmentAccessProfile: "kode-environment-dpop-v1",
      capabilities: [],
      ...options,
    };
    return {
      discovery: {
        protocol: "kode-connect",
        serviceId,
        signingIdentity: { keyId: "key", publicKey: "public-key" },
        versions: [version],
      },
      version,
    };
  };
  const saved = service("kode-desktop");
  const upgraded = service("kode-desktop", "kode-web");
  expect(matchesKodeConnectService(saved, upgraded, "desktop")).toBe(true);
  const extended = service("kode-desktop", "kode-web", { capabilities: ["directory-search-v1"] });
  expect(matchesKodeConnectService(upgraded, extended, "desktop")).toBe(true);
  const tunnel = (path: string) =>
    service("kode-desktop", "kode-web", {
      capabilities: ["host-tunnel-v1"],
      hostTunnelUrl: "wss://connect.example/v1/" + path,
    });
  expect(matchesKodeConnectService(tunnel("host"), tunnel("other"), "desktop")).toBe(false);
  const rotated = {
    ...upgraded,
    discovery: { ...upgraded.discovery, signingIdentity: { keyId: "new", publicKey: "new-key" } },
  };
  expect(matchesKodeConnectService(saved, rotated, "desktop")).toBe(false);
  expect(matchesKodeConnectService(saved, service("other"), "desktop")).toBe(false);
  expect(matchesKodeConnectService(upgraded, service("kode-desktop", "other"), "web")).toBe(false);
});
