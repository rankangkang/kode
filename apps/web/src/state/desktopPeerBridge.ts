import {
  REVERSE_PEER_PATH,
  type DesktopPeerBridgeState,
  type EnvironmentId,
} from "@t3tools/contracts";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { PREVIEW_STREAM_BASE_PATH } from "@t3tools/client-runtime/preview/server-browser-stream";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { peerLinkEnvironment } from "./peerLinks";
import * as Result from "effect/Result";
import { useEffect, useEffectEvent, useRef } from "react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironments } from "./environments";
import { readPreviewStreamAccess } from "./previewStream";
import { serverEnvironment } from "./server";

const BASE_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;
const MISSING_LINK_GRACE_MS = 10_000;

interface PreparingBridge {
  readonly localEnvironmentId: EnvironmentId;
  readonly existedBefore: boolean;
}

const preparing = new Map<EnvironmentId, PreparingBridge>();
async function connect(
  grant: Pick<DesktopPeerBridgeState, "remoteEnvironmentId" | "localEnvironmentId">,
) {
  const bridge = window.desktopBridge?.peerBridge;
  if (!bridge) throw new Error("Desktop channel unavailable");
  const access = await readPreviewStreamAccess(grant.remoteEnvironmentId, true);
  if (!access) throw new Error("Desktop channel unavailable");
  const url = new URL(access.wsBase);
  url.pathname = url.pathname.slice(0, -PREVIEW_STREAM_BASE_PATH.length) + REVERSE_PEER_PATH;
  for (const [name, value] of Object.entries(access.query)) url.searchParams.set(name, value);
  url.searchParams.set("peerEnvironmentId", grant.localEnvironmentId);
  await bridge.update({
    type: "connect",
    remoteEnvironmentId: grant.remoteEnvironmentId,
    url: url.href,
  });
}

export async function prepareDesktopPeerBridge(
  remoteEnvironmentId: EnvironmentId,
  localEnvironmentId: EnvironmentId,
): Promise<Result.Result<void, unknown>> {
  const bridge = window.desktopBridge?.peerBridge;
  if (!bridge) return Result.fail(new Error("Desktop channel unavailable"));
  const existingGrants = await bridge.list().catch(() => []);
  const existedBefore = existingGrants.some(
    (grant) =>
      grant.remoteEnvironmentId === remoteEnvironmentId &&
      grant.localEnvironmentId === localEnvironmentId,
  );
  preparing.set(remoteEnvironmentId, { localEnvironmentId, existedBefore });
  try {
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(localEnvironmentId));
    if (!config?.settings.linkedEnvironmentsEnabled) {
      const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
        environmentId: localEnvironmentId,
        input: { patch: { linkedEnvironmentsEnabled: true } },
      });
      if (result._tag === "Failure") {
        preparing.delete(remoteEnvironmentId);
        return Result.fail(squashAtomCommandFailure(result));
      }
    }
    await bridge.update({
      type: "allow",
      remoteEnvironmentId,
      localEnvironmentId,
      label:
        appAtomRegistry.get(serverEnvironment.configValueAtom(remoteEnvironmentId))?.environment
          .label ?? remoteEnvironmentId,
    });
    await connect({ remoteEnvironmentId, localEnvironmentId });
    return Result.succeed(undefined);
  } catch {
    preparing.delete(remoteEnvironmentId);
    if (!existedBefore) {
      await bridge
        .update({ type: "disable", remoteEnvironmentId, localEnvironmentId })
        .catch(() => undefined);
    }
    return Result.fail(new Error("Desktop channel unavailable"));
  }
}

export function finishDesktopPeerBridge(
  environmentId: EnvironmentId,
  options?: { readonly succeeded?: boolean },
) {
  const pending = preparing.get(environmentId);
  preparing.delete(environmentId);
  if (options?.succeeded === false && pending !== undefined && !pending.existedBefore) {
    void window.desktopBridge?.peerBridge
      ?.update({
        type: "disable",
        remoteEnvironmentId: environmentId,
        localEnvironmentId: pending.localEnvironmentId,
      })
      .catch(() => undefined);
  }
}

/** Mounted by the app shell: main owns the sockets, the renderer only renews connection tickets. */
export function useDesktopPeerBridges() {
  const { environments } = useEnvironments();
  const retryStateRef = useRef(new Map<EnvironmentId, { attempts: number; nextAt: number }>());
  const missingSinceRef = useRef(new Map<EnvironmentId, number>());
  const lastPhaseRef = useRef(new Map<EnvironmentId, string>());
  const restore = useEffectEvent(async () => {
    const bridge = window.desktopBridge?.peerBridge;
    if (!bridge) return;
    const retryState = retryStateRef.current;
    const missingSince = missingSinceRef.current;
    const lastPhase = lastPhaseRef.current;
    const now = Date.now();
    const grants = await bridge.list();
    const activeIds = new Set(grants.map((grant) => grant.remoteEnvironmentId));
    for (const id of retryState.keys()) if (!activeIds.has(id)) retryState.delete(id);
    for (const id of missingSince.keys()) if (!activeIds.has(id)) missingSince.delete(id);
    for (const grant of grants) {
      const remote = environments.find(
        (entry) => entry.environmentId === grant.remoteEnvironmentId,
      );
      const phase = remote?.connection.phase ?? "disconnected";
      const prevPhase = lastPhase.get(grant.remoteEnvironmentId);
      lastPhase.set(grant.remoteEnvironmentId, phase);
      if (
        grant.connected ||
        (prevPhase !== undefined && prevPhase !== "connected" && phase === "connected")
      ) {
        retryState.delete(grant.remoteEnvironmentId);
        missingSince.delete(grant.remoteEnvironmentId);
      }
    }
    await Promise.allSettled(
      grants
        .filter(
          (grant) =>
            !grant.connected &&
            !grant.connecting &&
            !preparing.has(grant.remoteEnvironmentId) &&
            (retryState.get(grant.remoteEnvironmentId)?.nextAt ?? 0) <= now,
        )
        .map(async (grant) => {
          const remote = environments.find(
            (entry) => entry.environmentId === grant.remoteEnvironmentId,
          );
          if (
            remote?.connection.phase !== "connected" ||
            remote.serverConfig?.environment.capabilities.reversePeerLink !== true ||
            !remote.serverConfig.settings.linkedEnvironmentsEnabled
          )
            return;
          try {
            const list = peerLinkEnvironment.list({
              environmentId: grant.remoteEnvironmentId,
              input: {},
            });
            appAtomRegistry.refresh(list);
            const stored = await Effect.runPromise(
              AtomRegistry.getResult(appAtomRegistry, list, { suspendOnWaiting: true }).pipe(
                Effect.timeout("15 seconds"),
              ),
            );
            if (preparing.has(grant.remoteEnvironmentId)) return;
            if (
              !stored.links.some(
                (link) => link.environmentId === grant.localEnvironmentId && link.viaReverseTunnel,
              )
            ) {
              // Require two spaced observations so another window's in-flight link is not pruned.
              const firstMissing = missingSince.get(grant.remoteEnvironmentId);
              if (firstMissing === undefined) {
                missingSince.set(grant.remoteEnvironmentId, Date.now());
                return;
              }
              if (Date.now() - firstMissing < MISSING_LINK_GRACE_MS) return;
              missingSince.delete(grant.remoteEnvironmentId);
              await bridge.update({
                type: "disable",
                remoteEnvironmentId: grant.remoteEnvironmentId,
                localEnvironmentId: grant.localEnvironmentId,
              });
              return;
            }
            missingSince.delete(grant.remoteEnvironmentId);
            await connect(grant);
            retryState.delete(grant.remoteEnvironmentId);
          } catch {
            const previous = retryState.get(grant.remoteEnvironmentId)?.attempts ?? 0;
            const attempts = previous + 1;
            const delay = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** (attempts - 1));
            retryState.set(grant.remoteEnvironmentId, { attempts, nextAt: Date.now() + delay });
          }
        }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes short-lived tickets after socket loss without tying main-owned grants to a window
  useEffect(() => {
    if (!window.desktopBridge?.peerBridge) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      await restore().catch(() => undefined);
      if (!stopped)
        timer = setTimeout(() => {
          void tick();
        }, BASE_RETRY_MS);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
}
