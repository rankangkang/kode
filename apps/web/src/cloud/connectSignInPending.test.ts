import { describe, expect, it, vi } from "vite-plus/test";

import { shareConnectSignIn } from "./connectSignInPending";

describe("shareConnectSignIn", () => {
  it("shares one pending sign-in per service and clears it after settling", async () => {
    let finishFirst!: () => void;
    let finishOther!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const otherGate = new Promise<void>((resolve) => {
      finishOther = resolve;
    });
    const startFirst = vi.fn(() => firstGate);
    const startOther = vi.fn(() => otherGate);

    const first = shareConnectSignIn("service-a", startFirst);
    const duplicate = shareConnectSignIn("service-a", startFirst);
    const other = shareConnectSignIn("service-b", startOther);
    expect(duplicate).toBe(first);
    expect(other).not.toBe(first);
    await Promise.resolve();
    expect(startFirst).toHaveBeenCalledTimes(1);
    expect(startOther).toHaveBeenCalledTimes(1);

    finishFirst();
    finishOther();
    await Promise.all([first, other]);
    const next = shareConnectSignIn("service-a", async () => undefined);
    expect(next).not.toBe(first);
    await next;
  });

  it("clears a failed attempt so the user can retry", async () => {
    const failed = shareConnectSignIn("service", async () => {
      throw new Error("cancelled");
    });
    await expect(failed).rejects.toThrow("cancelled");

    const retry = shareConnectSignIn("service", async () => undefined);
    expect(retry).not.toBe(failed);
    await retry;
  });
});
