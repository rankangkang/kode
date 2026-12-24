import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as KodeConnectTunnelStatus from "./KodeConnectTunnelStatus.ts";

describe("KodeConnectTunnelStatusStore", () => {
  it.effect("keeps the newest attempt and ignores stale cleanup", () =>
    Effect.gen(function* () {
      const store = yield* KodeConnectTunnelStatus.KodeConnectTunnelStatusStore;
      const first = store.beginAttempt("bnd_1");
      store.markConnected("bnd_1", first);
      expect(store.read("bnd_1")).toMatchObject({
        state: "connected",
        lastConnectedAt: expect.any(String),
      });

      const second = store.beginAttempt("bnd_1");
      expect(store.read("bnd_1")).toMatchObject({
        state: "connecting",
        lastConnectedAt: expect.any(String),
      });
      store.markDisconnected("bnd_1", first, { code: "connection_lost" });
      expect(store.read("bnd_1")?.state).toBe("connecting");

      store.markRejected("bnd_1", second, {
        code: "auth_rejected",
        message: "Upgrade rejected with HTTP 403.",
      });
      expect(store.read("bnd_1")).toMatchObject({
        state: "rejected",
        errorCode: "auth_rejected",
        errorMessage: "Upgrade rejected with HTTP 403.",
      });

      const third = store.beginAttempt("bnd_1");
      store.markDisconnected("bnd_1", second, { code: "connection_lost" });
      expect(store.read("bnd_1")?.state).toBe("connecting");
      store.markConnected("bnd_1", third);
      expect(store.read("bnd_1")?.state).toBe("connected");

      store.clearBinding("bnd_1");
      expect(store.read("bnd_1")).toBeUndefined();
    }).pipe(Effect.provide(KodeConnectTunnelStatus.layer)),
  );

  it.effect("replaces status when another binding starts and ignores old binding updates", () =>
    Effect.gen(function* () {
      const store = yield* KodeConnectTunnelStatus.KodeConnectTunnelStatusStore;
      const first = store.beginAttempt("bnd_1");
      store.markConnected("bnd_1", first);
      store.beginAttempt("bnd_2");
      store.markDisconnected("bnd_1", first, { code: "connection_lost" });
      expect(store.read("bnd_1")).toBeUndefined();
      expect(store.read("bnd_2")).toMatchObject({ state: "connecting" });
    }).pipe(Effect.provide(KodeConnectTunnelStatus.layer)),
  );
});
