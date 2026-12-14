// oxlint-disable effecttsgo/global-fetch -- exercise the actual HTTP callback boundary.
import { describe, expect, it } from "vite-plus/test";
import { reserveConnectLoopback } from "./connectLoopback.ts";

const issuer = "https://issuer.example";
const authorization = (redirectUri: string, state: string) =>
  issuer + "/auth?" + new URLSearchParams({ redirect_uri: redirectUri, state });
const callback = (redirectUri: string, state: string) =>
  redirectUri + "?" + new URLSearchParams({ state, iss: issuer, code: "test-code" });

describe("Connect loopback listener", () => {
  it("uses independent bound loopback ports and receives exactly the reserved response", async () => {
    const [a, b] = await Promise.all([reserveConnectLoopback(), reserveConnectLoopback()]);
    try {
      expect(a.redirectUri).not.toBe(b.redirectUri);
      let openedA = false;
      const receiveA = a.receive(authorization(a.redirectUri, "a"), issuer, async () => {
        openedA = true;
        return true;
      });
      const receiveB = b.receive(authorization(b.redirectUri, "b"), issuer, async () => true);
      expect(openedA).toBe(true);
      expect((await fetch(callback(a.redirectUri, "b"))).status).toBe(400);
      expect((await fetch(callback(b.redirectUri, "a"))).status).toBe(400);
      expect((await fetch(callback(a.redirectUri, "a") + "&code=duplicate")).status).toBe(400);
      expect(
        (
          await fetch(
            callback(a.redirectUri, "a").replace(
              encodeURIComponent(issuer),
              "https%3A%2F%2Fother.example",
            ),
          )
        ).status,
      ).toBe(400);
      expect((await fetch(callback(b.redirectUri, "b"))).status).toBe(200);
      expect(await receiveB).toBe(callback(b.redirectUri, "b"));
      expect((await fetch(callback(a.redirectUri, "a"))).status).toBe(200);
      expect(await receiveA).toBe(callback(a.redirectUri, "a"));
    } finally {
      a.cancel();
      b.cancel();
    }
  });
  it("cancels a listener and rejects unconfirmed authorization URLs", async () => {
    const listener = await reserveConnectLoopback();
    let opened = false;
    try {
      await expect(
        listener.receive(
          authorization(listener.redirectUri, "a").replace(issuer, "https://other.example"),
          issuer,
          async () => {
            opened = true;
            return true;
          },
        ),
      ).rejects.toThrow("Invalid Connect authorization request");
      expect(opened).toBe(false);
    } finally {
      listener.cancel();
    }
    const active = await reserveConnectLoopback();
    const result = active.receive(authorization(active.redirectUri, "b"), issuer, async () => true);
    await expect(
      active.receive(authorization(active.redirectUri, "c"), issuer, async () => true),
    ).rejects.toThrow("Invalid Connect authorization request");
    expect((await fetch(callback(active.redirectUri, "b"))).status).toBe(200);
    expect(await result).toBe(callback(active.redirectUri, "b"));

    const cancelled = await reserveConnectLoopback();
    const cancelledResult = cancelled.receive(
      authorization(cancelled.redirectUri, "d"),
      issuer,
      async () => true,
    );
    cancelled.cancel();
    await expect(cancelledResult).rejects.toThrow("cancelled or expired");
  });
});
