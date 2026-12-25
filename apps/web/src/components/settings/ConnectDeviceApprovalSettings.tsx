import { type AccessPairingLink } from "@t3tools/client-runtime/environment-access";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { AuthConnectDevice } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";
import { BotIcon, MonitorIcon, SmartphoneIcon, TabletIcon, LaptopMinimalIcon } from "lucide-react";

import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { describeConnectDeviceClient } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

function DeviceIcon({ device: { client } }: { device: Pick<AuthConnectDevice, "client"> }) {
  const Icon = {
    desktop: MonitorIcon,
    mobile: SmartphoneIcon,
    tablet: TabletIcon,
    bot: BotIcon,
    unknown: LaptopMinimalIcon,
  }[client?.deviceType ?? "unknown"];
  return <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

function reportFailure(
  title: string,
  result: Parameters<typeof isAtomCommandInterrupted>[0],
  m: M,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : m(msg("An error occurred.")),
    }),
  );
}

export function ConnectDeviceApprovalSettings({
  environmentId,
  requests,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<AccessPairingLink>;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    await action();
    setBusyId(null);
  };

  return (
    <SettingsSection id="connect-devices" title={gt`Connect devices`}>
      {requests.map((request) => {
        const connectRequest = request.connectDeviceRequest;
        if (!connectRequest) return null;
        const busy = busyId === request.id;
        return (
          <div key={request.id} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <DeviceIcon device={connectRequest} />
                <div className="min-w-0 space-y-1 wrap-anywhere">
                  <p className="text-sm font-medium text-foreground">
                    <T>
                      Waiting for approval ·{" "}
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono tabular-nums select-text">
                        <Var>{connectRequest.verificationCode}</Var>
                      </span>
                    </T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      <Var>{describeConnectDeviceClient(connectRequest, resolve)}</Var>. Approve
                      only if the device in front of you shows this code.
                    </T>
                  </p>
                </div>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canWrite || busy}
                  onClick={() =>
                    void run(request.id, async () => {
                      return reportFailure(
                        gt`Could not deny the device`,
                        await deny({ environmentId, input: { id: request.id } }),
                        resolve,
                      );
                    })
                  }
                >
                  <T>Deny</T>
                </Button>
                <Button
                  size="xs"
                  disabled={!canWrite || busy}
                  onClick={() =>
                    void run(request.id, async () => {
                      return reportFailure(
                        gt`Could not approve the device`,
                        await approve({ environmentId, input: { pairingLinkId: request.id } }),
                        resolve,
                      );
                    })
                  }
                >
                  {busy ? gt`Saving…` : gt`Approve`}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}
