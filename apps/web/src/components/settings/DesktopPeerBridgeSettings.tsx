import { RegistryContext } from "@effect/atom-react";
import type { DesktopPeerBridgeState } from "@t3tools/contracts/reversePeer";
import { T, useGT } from "gt-react";
import { useContext, useEffect, useState } from "react";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function DesktopPeerBridgeNotice({ enabled }: { readonly enabled: boolean }) {
  if (!enabled) return null;
  return (
    <p className="text-xs text-muted-foreground">
      <T>
        This desktop will connect agents to this machine while the app is running. Linked
        environments will be enabled here. You can turn off the desktop channel in Settings →
        Environments.
      </T>
    </p>
  );
}

export function DesktopPeerBridgeSettings() {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const [grants, setGrants] = useState<readonly DesktopPeerBridgeState[]>([]);
  const [error, setError] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the main process's persistent bridge authorizations, including revocation by another window
  useEffect(() => {
    const bridge = window.desktopBridge?.peerBridge;
    if (!bridge) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const next = await bridge.list().catch(() => null);
      if (stopped) return;
      if (next) setGrants(next);
      timer = setTimeout(() => {
        void refresh();
      }, 5_000);
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  if (grants.length === 0) return null;
  return (
    <SettingsSection title={gt`Desktop channels`}>
      {grants.map((grant) => (
        <SettingsRow
          key={grant.remoteEnvironmentId}
          title={gt`Desktop channel · ${{ name: grant.label }}`}
          description={
            grant.connected
              ? gt`Connected. Agents on this environment can reach this machine through your desktop.`
              : gt`Offline. Reconnect this desktop to the remote environment to resume.`
          }
        >
          <Button
            size="xs"
            variant="destructive-outline"
            onClick={() => {
              void window.desktopBridge?.peerBridge
                ?.update({ type: "disable", remoteEnvironmentId: grant.remoteEnvironmentId })
                .then(() => {
                  setGrants((current) =>
                    current.filter(
                      (entry) => entry.remoteEnvironmentId !== grant.remoteEnvironmentId,
                    ),
                  );
                  registry.refresh(
                    peerLinkEnvironment.list({
                      environmentId: grant.remoteEnvironmentId,
                      input: {},
                    }),
                  );
                })
                .catch(() => setError(true));
            }}
          >
            <T>Turn off channel</T>
          </Button>
        </SettingsRow>
      ))}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          <T>Could not turn off the desktop channel. Try again.</T>
        </p>
      ) : null}
    </SettingsSection>
  );
}
