import type { KodeConnectBinding, KodeConnectLinkState } from "@t3tools/contracts/kode-connect";
import { describe, expect, it } from "@effect/vitest";

import { presentKodeConnectTunnelStatus } from "./tunnelStatus.ts";

const binding: KodeConnectBinding = {
  environmentId: "env_test",
  label: "Work Mac",
  hostIdentity: {
    keyId: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    publicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n",
  },
  endpoint: {
    httpBaseUrl: "https://connect.example.test/e/bnd_123",
    wsBaseUrl: "wss://connect.example.test/e/bnd_123",
  },
  bindingId: "bnd_123",
  serviceId: "https://connect.example.test",
  owner: { issuer: "https://connect.example.test", subject: "alice" },
  serviceIdentity: {
    keyId: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    publicKey: "-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----\n",
  },
  hostTunnelUrl: "wss://connect.example.test/v1/host-tunnel",
};

const relayLink: KodeConnectLinkState = {
  binding,
  state: "active",
  revocations: [],
};
const checkedAt = "2026-12-23T00:01:00.000Z";
const { hostTunnelUrl: _hostTunnelUrl, ...directBinding } = binding;

describe("presentKodeConnectTunnelStatus", () => {
  it("never presents tunnel status for direct, pending, or revoked bindings", () => {
    const status = { state: "disconnected" as const, errorCode: "ECONNREFUSED", checkedAt };
    expect(
      presentKodeConnectTunnelStatus(
        {
          binding: directBinding,
          state: "active",
          revocations: [],
        },
        status,
      ),
    ).toBeNull();
    expect(presentKodeConnectTunnelStatus({ ...relayLink, state: "pending" }, status)).toBeNull();
    expect(presentKodeConnectTunnelStatus({ ...relayLink, state: "revoked" }, status)).toBeNull();
    expect(presentKodeConnectTunnelStatus(null, status)).toBeNull();
  });

  it("reports unknown when an older host omits tunnelStatus", () => {
    expect(presentKodeConnectTunnelStatus(relayLink, undefined)).toMatchObject({
      state: "unknown",
      tone: "secondary",
      errorCode: null,
      checkedAt: null,
    });
  });

  it("surfaces connected state and checkedAt", () => {
    expect(
      presentKodeConnectTunnelStatus(relayLink, { state: "connected", checkedAt }),
    ).toMatchObject({
      state: "connected",
      tone: "success",
      guidance: null,
      checkedAt,
    });
  });

  it("maps TLS trust failures to the CLI tunnel certificate refresh guidance", () => {
    for (const errorCode of [
      "tls_untrusted",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "SELF_SIGNED_CERT_IN_CHAIN",
    ]) {
      expect(
        presentKodeConnectTunnelStatus(relayLink, {
          state: "disconnected",
          errorCode,
          errorMessage: "certificate verify failed",
          checkedAt,
        }),
      ).toMatchObject({
        state: "disconnected",
        tone: "error",
        errorCode,
        checkedAt,
      });
      expect(
        presentKodeConnectTunnelStatus(relayLink, {
          state: "disconnected",
          errorCode,
          checkedAt,
        }),
      ).toMatchObject({
        guidance:
          "Run kode connect refresh-tunnel-ca-v1 on the host to refresh its tunnel certificate.",
        cliCommand: "kode connect refresh-tunnel-ca-v1",
      });
    }
  });

  it("maps auth rejection and generic disconnects to different guidance", () => {
    const rejected = presentKodeConnectTunnelStatus(relayLink, {
      state: "rejected",
      errorCode: "auth_rejected",
      checkedAt,
    });
    expect(rejected?.tone).toBe("error");
    expect(rejected?.errorCode).toBe("auth_rejected");
    expect(rejected?.guidance).toContain("binding is active");

    const disconnected = presentKodeConnectTunnelStatus(relayLink, {
      state: "disconnected",
      errorCode: "ECONNREFUSED",
      checkedAt,
    });
    expect(disconnected?.errorCode).toBe("ECONNREFUSED");
    expect(disconnected?.guidance).toContain("retry automatically");
  });
});
