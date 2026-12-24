import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import schemaBundle from "../../../docs/connect/experimental-v1.schema.json" with { type: "json" };
import vectorBundle from "../../../docs/connect/experimental-v1.vectors.json" with { type: "json" };
import * as Contract from "./kodeConnect.ts";

const decodeDiscovery = Schema.decodeUnknownSync(Contract.KodeConnectDiscovery);
const decodeHostCommand = Schema.decodeUnknownSync(Contract.KodeConnectHostCommand);
const decodeHostLinkClaims = Schema.decodeUnknownSync(Contract.KodeConnectHostLinkClaims);
const decodeHostReceipt = Schema.decodeUnknownSync(Contract.KodeConnectHostReceipt);
const decodeHostState = Schema.decodeUnknownSync(Contract.KodeConnectHostState);
const decodeHostTunnelCaUpdate = Schema.decodeSync(Contract.KodeConnectTunnelCaUpdate);
const isEndpoint = Schema.is(Contract.KodeConnectEndpoint);
const isMintGrant = Schema.is(Contract.KodeConnectMintGrant);
const isCaPem = Schema.is(Contract.KodeConnectCaPem);
const TEST_CA_PEM = `-----BEGIN CERTIFICATE-----
TUlJQ2VydGlmaWNhdGVEYXRh
-----END CERTIFICATE-----
`;

const discovery = {
  protocol: "kode-connect",
  serviceId: "https://connect.example.test",
  signingIdentity: vectorBundle.vectors[0]!.identity,
  versions: [
    {
      major: 1,
      apiBaseUrl: "https://connect.example.test/connect-api/v1",
      authentication: {
        profile: Contract.KODE_CONNECT_AUTH_PROFILE,
        issuer: "https://auth.example.test",
        resourceMetadataUrl: "https://connect.example.test/.well-known/oauth-protected-resource",
        clientIds: { cli: "kode-cli" },
      },
      environmentAccessProfile: Contract.KODE_CONNECT_ENVIRONMENT_PROFILE,
      capabilities: ["future.optional-capability"],
    },
  ],
};

describe("experimental Connect v1 contract", () => {
  it("reads public service addresses and host references without accepting credentials or routes", () => {
    const origin = "https://connect.example.test";
    expect(Contract.parseKodeConnectReference(`  ${origin}/  `)).toEqual({
      kind: "address",
      origin,
    });
    expect(Contract.parseKodeConnectReference(`${origin}/#kode-connect-service`)).toEqual({
      kind: "service",
      origin,
    });
    const reference = Contract.kodeConnectHostReference(origin, "environment-1");
    expect(Contract.parseKodeConnectReference(reference!)).toEqual({
      kind: "host",
      origin,
      environmentId: "environment-1",
    });
    for (const invalid of [
      "http://connect.example.test",
      "https://user:password@connect.example.test",
      `${origin}/oauth/authorize`,
      `${origin}/hidden/..`,
      `${origin}/?token=secret`,
      `${origin}/#token=secret`,
      `${origin}/#kode-connect-environment=environment-1&token=secret`,
      `${origin}/#kode-connect-environment=`,
      `${origin}/#kode-connect-environment=%2Ffoo`,
      `${origin}\\foo`,
    ]) {
      expect(Contract.parseKodeConnectReference(invalid), invalid).toBeNull();
    }
    expect(Contract.kodeConnectHostReference(origin, "../host")).toBeNull();
  });

  it("keeps the public JSON Schema in sync with the executable schemas", () => {
    const entries = Object.entries(Contract).flatMap(([name, schema]) => {
      if (!Schema.isSchema(schema)) return [];
      const doc = Schema.toJsonSchemaDocument(schema);
      expect(doc.definitions).toEqual({});
      return [[name, doc.schema] as const];
    });
    expect(schemaBundle.$defs).toEqual(Object.fromEntries(entries));
  });

  it("negotiates only the confirmed origin and supported profile, even with future fields", () => {
    const version = discovery.versions[0]!;
    const select = (versions: unknown) =>
      Contract.selectKodeConnectVersion(
        decodeDiscovery({
          ...discovery,
          versions,
          futureField: true,
        }),
        discovery.serviceId,
        "cli",
      );
    expect(
      select([
        { ...version, major: 2 },
        { ...version, futureField: true },
      ]),
    ).toEqual(version);
    for (const versions of [
      [{ ...version, major: 2 }],
      [version, version],
      [{ ...version, apiBaseUrl: "https://different.example.test/v1" }],
      [{ ...version, apiBaseUrl: "https://connect.example.test/no-major" }],
      [{ ...version, environmentAccessProfile: "other" }],
      [{ ...version, authentication: { ...version.authentication, profile: "bearer" } }],
      [
        {
          ...version,
          authentication: { ...version.authentication, clientIds: { web: "kode-web" } },
        },
      ],
      [
        {
          ...version,
          authentication: {
            ...version.authentication,
            resourceMetadataUrl:
              "https://different.example.test/.well-known/oauth-protected-resource",
          },
        },
      ],
    ]) {
      expect(select(versions)).toBeUndefined();
    }
  });

  it("admits canonical HTTPS/WSS pairs including path-scoped relay endpoints and preserves exact time values", () => {
    expect(
      isEndpoint({
        httpBaseUrl: "https://host.example.test:8443",
        wsBaseUrl: "wss://host.example.test:8443",
      }),
    ).toBe(true);
    expect(
      isEndpoint({
        httpBaseUrl: "https://connect.example.test/e/bnd_123",
        wsBaseUrl: "wss://connect.example.test/e/bnd_123",
      }),
    ).toBe(true);
    for (const httpBaseUrl of [
      "http://host.example.test",
      "https://user@host.example.test",
      "https://host.example.test/",
      "https://host.example.test:443",
      "https://host.example.test/path/",
      "https://host.example.test/a//b",
      "https://host.example.test/a/../b",
      "https://host.example.test?x=1",
    ]) {
      expect(isEndpoint({ httpBaseUrl, wsBaseUrl: httpBaseUrl.replace(/^https:/, "wss:") })).toBe(
        false,
      );
    }
    expect(
      isEndpoint({
        httpBaseUrl: "https://host.example.test",
        wsBaseUrl: "wss://other.example.test",
      }),
    ).toBe(false);
    expect(
      isEndpoint({
        httpBaseUrl: "https://connect.example.test/e/bnd_1",
        wsBaseUrl: "wss://connect.example.test/e/bnd_2",
      }),
    ).toBe(false);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://connect.example.test/e/bnd_1/oauth/token",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(true);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://connect.example.test/e/bnd_10/oauth/token",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(false);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://connect.example.test/e/bnd_1//../bnd_2/oauth/token",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(false);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://connect.example.test/e/bnd_1/..%2fbnd_2/oauth/token",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(false);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://@connect.example.test/e/bnd_1/oauth/token",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(false);
    expect(
      Contract.matchesKodeConnectBaseUrl(
        "https://connect.example.test/e/bnd_1/oauth/token#frag",
        "https://connect.example.test/e/bnd_1",
      ),
    ).toBe(false);
    expect(() =>
      decodeDiscovery({
        ...discovery,
        versions: [{ ...discovery.versions[0]!, apiBaseUrl: "https://connect.example.test/v1?" }],
      }),
    ).toThrow();
    expect(() =>
      decodeDiscovery({
        ...discovery,
        versions: [{ ...discovery.versions[0]!, apiBaseUrl: "https://connect.example.test/v1#" }],
      }),
    ).toThrow();
    expect(() =>
      decodeDiscovery({
        ...discovery,
        versions: [{ ...discovery.versions[0]!, apiBaseUrl: "https://connect.example.test//v1" }],
      }),
    ).toThrow();
    expect(
      isEndpoint({
        httpBaseUrl: "https://connect.example.test/e/bnd_1%2fbnd_2",
        wsBaseUrl: "wss://connect.example.test/e/bnd_1%2fbnd_2",
      }),
    ).toBe(false);
    const grant = vectorBundle.vectors.find(({ name }) => name === "mintReceipt")!.payload;
    expect(isMintGrant(grant)).toBe(true);
    expect(isMintGrant({ ...grant, grantNotAfter: "2026-02-30T00:00:00Z" })).toBe(false);
  });

  it("validates host-tunnel-v1 capability and same-origin hostTunnelUrl", () => {
    const version = discovery.versions[0]!;
    const select = (override: Record<string, unknown>) =>
      Contract.selectKodeConnectVersion(
        decodeDiscovery({
          ...discovery,
          versions: [{ ...version, ...override }],
        }),
        discovery.serviceId,
        "cli",
      );
    expect(
      select({
        capabilities: [Contract.KODE_CONNECT_CAPABILITIES.hostTunnel],
        hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
      })?.hostTunnelUrl,
    ).toBe("wss://connect.example.test/v1/host-tunnel");
    expect(
      select({
        capabilities: [],
        hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
      }),
    ).toBeUndefined();
    expect(
      select({
        capabilities: [Contract.KODE_CONNECT_CAPABILITIES.hostTunnel],
        hostTunnelUrl: "wss://other.example.test/v1/host-tunnel",
      }),
    ).toBeUndefined();
  });

  it("requires a live, bounded proof with only the permitted clock skew", () => {
    const now = vectorBundle.nowSeconds;
    expect(Contract.kodeConnectProofLifetimeIsValid({ iat: now, exp: now + 30 }, now)).toBe(true);
    expect(Contract.kodeConnectProofLifetimeIsValid({ iat: now, exp: now }, now)).toBe(false);
    expect(Contract.kodeConnectProofLifetimeIsValid({ iat: now, exp: now + 31 }, now)).toBe(false);
    expect(Contract.kodeConnectProofLifetimeIsValid({ iat: now + 6, exp: now + 36 }, now)).toBe(
      false,
    );
  });

  it("validates normalized public CA bundles on host link challenges", () => {
    expect(isCaPem(TEST_CA_PEM)).toBe(true);
    expect(isCaPem(TEST_CA_PEM + TEST_CA_PEM)).toBe(true);
    for (const invalid of [
      "",
      TEST_CA_PEM.replace(/\n/gu, "\r\n"),
      TEST_CA_PEM.replace("\n", "\n\n"),
      `${TEST_CA_PEM}\r${TEST_CA_PEM}`,
      TEST_CA_PEM.slice(0, -1),
      TEST_CA_PEM + "\n",
      `${TEST_CA_PEM}stray\n`,
      "-----BEGIN PRIVATE KEY-----\nTUlJQ2VydGlmaWNhdGVEYXRh\n-----END PRIVATE KEY-----\n",
      TEST_CA_PEM.repeat(9),
      " ".repeat(8192) + TEST_CA_PEM,
    ]) {
      expect(isCaPem(invalid), JSON.stringify(invalid.slice(0, 40))).toBe(false);
    }
    expect(Contract.KodeConnectLinkChallenge.fields.hostTunnelCaPem).toBeDefined();
    expect(Contract.KodeConnectLinkChallengeClaims.fields.hostTunnelCaPem).toBeDefined();
    expect(
      (Contract.KodeConnectBinding.fields as Record<string, unknown>).hostTunnelCaPem,
    ).toBeUndefined();
  });

  it("carries tunnel status, CA refresh ordering, and host CA capability claims", () => {
    const binding = vectorBundle.vectors.find(({ name }) => name === "linkChallenge")!.payload
      .binding!;
    const baseClaims = {
      iss: "https://connect.example.test",
      aud: "urn:kode-connect:environment:employee-a-host",
      jti: "jti-1",
      iat: 1796083200,
      exp: 1796083230,
      binding,
    };
    const sha256 = "a".repeat(64);
    expect(
      decodeHostState({
        environmentId: "employee-a-host",
        hostIdentity: binding.hostIdentity,
        link: null,
        tunnelStatus: {
          state: "rejected",
          errorCode: "auth_rejected",
          errorMessage: "Upgrade rejected with HTTP 403.",
          lastConnectedAt: "2026-12-23T00:00:00Z",
          lastAttemptAt: "2026-12-23T00:01:00Z",
          checkedAt: "2026-12-23T00:01:00Z",
        },
      }).tunnelStatus?.errorCode,
    ).toBe("auth_rejected");
    expect(
      decodeHostCommand({
        ...baseClaims,
        operation: "update-tunnel-ca",
        hostTunnelCaPem: TEST_CA_PEM,
        previousCaSha256: sha256,
        caVersion: 2,
      }).operation,
    ).toBe("update-tunnel-ca");
    expect(() =>
      decodeHostCommand({
        ...baseClaims,
        operation: "update-tunnel-ca",
        hostTunnelCaPem: TEST_CA_PEM,
        previousCaSha256: "not-a-hash",
        caVersion: 2,
      }),
    ).toThrow();
    expect(() =>
      decodeHostCommand({
        ...baseClaims,
        operation: "update-tunnel-ca",
        hostTunnelCaPem: TEST_CA_PEM,
        caVersion: 0,
      }),
    ).toThrow();
    expect(
      decodeHostReceipt({
        ...baseClaims,
        requestId: "jti-1",
        operation: "update-tunnel-ca",
        hostTunnelCaSha256: sha256,
        caVersion: 2,
      }).operation,
    ).toBe("update-tunnel-ca");
    expect(
      decodeHostTunnelCaUpdate({
        proof: "aaaa.bbbb.cccc",
        hostTunnelCaSha256: sha256,
        caVersion: 2,
      }).caVersion,
    ).toBe(2);
    expect(() =>
      decodeHostTunnelCaUpdate({
        proof: "aaaa.bbbb.cccc",
        hostTunnelCaSha256: sha256,
        caVersion: 0,
      }),
    ).toThrow();
    expect(
      decodeHostLinkClaims({
        ...baseClaims,
        challengeId: "challenge-1",
        hostTunnelCaSha256: sha256,
        supportsHostTunnelCa: true,
      }).hostTunnelCaSha256,
    ).toBe(sha256);
  });
});
