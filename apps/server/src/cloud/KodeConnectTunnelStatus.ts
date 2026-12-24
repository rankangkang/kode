import type { KodeConnectTunnelStatus as KodeConnectTunnelStatusView } from "@t3tools/contracts/kode-connect";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";

export interface KodeConnectTunnelFailure {
  readonly code?: string;
  readonly message?: string;
}

interface StoredTunnelStatus {
  readonly bindingId: string;
  readonly attemptId: number;
  readonly state: KodeConnectTunnelStatusView["state"];
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly lastConnectedAtMs?: number;
  readonly lastAttemptAtMs: number;
  readonly checkedAtMs: number;
}

const formatMs = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const nowMs = () => DateTime.toEpochMillis(DateTime.nowUnsafe());

export class KodeConnectTunnelStatusStore extends Context.Service<
  KodeConnectTunnelStatusStore,
  {
    readonly beginAttempt: (bindingId: string) => number;
    readonly markConnected: (bindingId: string, attemptId: number) => void;
    readonly markDisconnected: (
      bindingId: string,
      attemptId: number,
      failure?: KodeConnectTunnelFailure,
    ) => void;
    readonly markRejected: (
      bindingId: string,
      attemptId: number,
      failure: KodeConnectTunnelFailure,
    ) => void;
    readonly clearBinding: (bindingId: string) => void;
    readonly read: (bindingId: string) => KodeConnectTunnelStatusView | undefined;
  }
>()("t3/cloud/KodeConnectTunnelStatus/KodeConnectTunnelStatusStore") {}

export const layer = Layer.sync(KodeConnectTunnelStatusStore, () => {
  let nextAttemptId = 0;
  let current: StoredTunnelStatus | undefined;

  const update = (
    bindingId: string,
    attemptId: number,
    change: (status: StoredTunnelStatus) => StoredTunnelStatus,
  ) => {
    if (current?.bindingId !== bindingId || current.attemptId !== attemptId) return;
    current = change(current);
  };

  const beginAttempt = (bindingId: string) => {
    const attemptId = ++nextAttemptId;
    const at = nowMs();
    current = {
      bindingId,
      attemptId,
      state: "connecting",
      lastAttemptAtMs: at,
      checkedAtMs: at,
      ...(current?.bindingId === bindingId && current.lastConnectedAtMs !== undefined
        ? { lastConnectedAtMs: current.lastConnectedAtMs }
        : {}),
    };
    return attemptId;
  };

  const markConnected = (bindingId: string, attemptId: number) => {
    update(bindingId, attemptId, (status) => {
      const at = nowMs();
      return {
        bindingId,
        attemptId,
        state: "connected",
        lastAttemptAtMs: status.lastAttemptAtMs,
        lastConnectedAtMs: at,
        checkedAtMs: at,
      };
    });
  };

  const markDisconnected = (
    bindingId: string,
    attemptId: number,
    failure?: KodeConnectTunnelFailure,
  ) => {
    update(bindingId, attemptId, (status) => {
      const at = nowMs();
      return {
        bindingId,
        attemptId,
        state: "disconnected",
        ...(failure?.code ? { errorCode: failure.code } : {}),
        ...(failure?.message ? { errorMessage: failure.message } : {}),
        ...(status.lastConnectedAtMs !== undefined
          ? { lastConnectedAtMs: status.lastConnectedAtMs }
          : {}),
        lastAttemptAtMs: status.lastAttemptAtMs,
        checkedAtMs: at,
      };
    });
  };

  const markRejected = (
    bindingId: string,
    attemptId: number,
    failure: KodeConnectTunnelFailure,
  ) => {
    update(bindingId, attemptId, (status) => {
      const at = nowMs();
      return {
        bindingId,
        attemptId,
        state: "rejected",
        errorCode: failure.code ?? "auth_rejected",
        ...(failure.message ? { errorMessage: failure.message } : {}),
        ...(status.lastConnectedAtMs !== undefined
          ? { lastConnectedAtMs: status.lastConnectedAtMs }
          : {}),
        lastAttemptAtMs: status.lastAttemptAtMs,
        checkedAtMs: at,
      };
    });
  };

  const clearBinding = (bindingId: string) => {
    if (current?.bindingId === bindingId) current = undefined;
  };

  const read = (bindingId: string): KodeConnectTunnelStatusView | undefined => {
    if (current?.bindingId !== bindingId) return undefined;
    return {
      state: current.state,
      ...(current.errorCode ? { errorCode: current.errorCode } : {}),
      ...(current.errorMessage ? { errorMessage: current.errorMessage } : {}),
      ...(current.lastConnectedAtMs !== undefined
        ? { lastConnectedAt: formatMs(current.lastConnectedAtMs) }
        : {}),
      lastAttemptAt: formatMs(current.lastAttemptAtMs),
      checkedAt: formatMs(current.checkedAtMs),
    };
  };

  return KodeConnectTunnelStatusStore.of({
    beginAttempt,
    markConnected,
    markDisconnected,
    markRejected,
    clearBinding,
    read,
  });
});
