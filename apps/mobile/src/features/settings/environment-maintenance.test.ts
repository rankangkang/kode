import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  canMaintainEnvironment,
  findEnvironmentUpdate,
  supportsEnvironmentUpdate,
} from "./environment-maintenance";

afterEach(() => vi.unstubAllGlobals());

describe("environment maintenance access", () => {
  it("requires a connected authenticated session with operate permission", () => {
    const session = {
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: [AuthOrchestrationOperateScope],
    };
    expect(canMaintainEnvironment(session, true)).toBe(true);
    expect(canMaintainEnvironment(session, false)).toBe(false);
    expect(canMaintainEnvironment({ ...session, authenticated: false }, true)).toBe(false);
    expect(canMaintainEnvironment({ ...session, scopes: [] }, true)).toBe(false);
    const { scopes: _, ...legacy } = session;
    expect(canMaintainEnvironment(legacy, true)).toBe(false);
    expect(canMaintainEnvironment(null, true)).toBe(false);
  });

  it.each([
    { permissions: ["environment:maintain"], expected: true },
    { permissions: ["providers:manage"], expected: false },
  ] as const)(
    "honors exact permissions over legacy scopes: $permissions",
    ({ permissions, expected }) => {
      expect(
        canMaintainEnvironment(
          {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "session",
              serverUpdateScope: "environment:maintain",
            },
            scopes: ["orchestration:operate"],
            permissions,
          },
          true,
        ),
      ).toBe(expected);
    },
  );
});

describe("environment release checks", () => {
  const signal = new AbortController().signal;
  it("does not look up or offer a Kode update for an unidentified or original T3 host", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const host = {
      serverVersion: "1.0.0",
      capabilities: { repositoryIdentity: true, serverSelfUpdate: "boot-service" as const },
    };
    expect(supportsEnvironmentUpdate(host)).toBe(false);
    expect(supportsEnvironmentUpdate({ ...host, product: "t3" })).toBe(false);
    expect(supportsEnvironmentUpdate({ ...host, product: "kode" })).toBe(true);
    expect(
      supportsEnvironmentUpdate({ ...host, product: "kode", serverVersion: "1.0.0-kode.1" }),
    ).toBe(false);
    await expect(findEnvironmentUpdate(host, signal)).rejects.toThrow(
      "does not identify itself as Kode",
    );
    await expect(findEnvironmentUpdate({ ...host, product: "t3" }, signal)).rejects.toThrow(
      "does not identify itself as Kode",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  const feed = (...tags: ReadonlyArray<string>) =>
    new Response(
      `<feed><id>tag:github.com,2008:https://github.com/rankangkang/kode/releases</id>${tags
        .map((tag) => `<entry><id>tag:github.com,2008:Repository/1/${tag}</id></entry>`)
        .join("")}</feed>`,
    );

  it("keeps nightly and preview hosts on their channel without using the anonymous API quota", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "https://github.com/rankangkang/kode/releases.atom"
          ? feed(
              "desktop-preview",
              "v1.0.0-preview.20260924.3",
              "v1.0.0-nightly.20260924.2",
              "v1.0.0",
              "v1.0.0-nightly.20260923.1",
            )
          : new Response(null, { status: 403 }),
      ),
    );
    expect(
      await findEnvironmentUpdate(
        { product: "kode", serverVersion: "1.0.0-nightly.20260923.1" },
        signal,
      ),
    ).toBe("1.0.0-nightly.20260924.2");
    expect(
      await findEnvironmentUpdate(
        { product: "kode", serverVersion: "1.0.0-nightly.20260924.2" },
        signal,
      ),
    ).toBeNull();
    expect(
      await findEnvironmentUpdate(
        { product: "kode", serverVersion: "1.0.0-preview.20260923.1" },
        signal,
      ),
    ).toBe("1.0.0-preview.20260924.3");
    expect(
      await findEnvironmentUpdate(
        { product: "kode", serverVersion: "1.0.0-preview.20260925.1" },
        signal,
      ),
    ).toBeNull();
  });
});
