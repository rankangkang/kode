import type { ConnectInstanceView, ConnectPendingSelection } from "@t3tools/client-runtime/connect";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export function hasConnectRecoveryTargets(instances: ReadonlyArray<ConnectInstanceView>): boolean {
  return instances.some(
    (instance) =>
      instance.enabled &&
      (instance.reauthRequired === true ||
        (instance.pendingSelections?.some((selection) => selection.enabled) ?? false) ||
        (instance.account !== undefined && instance.environments.length > 0)),
  );
}

export function findPendingConnectReauth(
  instances: ReadonlyArray<ConnectInstanceView>,
  environmentId: EnvironmentId,
): { readonly instance: ConnectInstanceView; readonly selection: ConnectPendingSelection } | null {
  for (const instance of instances) {
    if (instance.reauthRequired !== true) continue;
    const selection = instance.pendingSelections?.find(
      (candidate) => candidate.environmentId === environmentId,
    );
    if (selection) return { instance, selection };
  }
  return null;
}
