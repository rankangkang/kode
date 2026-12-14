import { type KodeConnectBinding, KodeConnectDevicePolicy } from "@t3tools/contracts/kode-connect";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  MonitorCheckIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
  UserRoundCheckIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { cn } from "~/lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SettingsRow } from "./settingsLayout";

export function ConnectDeviceAccessRow({
  binding,
  host,
  current,
  busy,
  locked,
  save,
}: {
  binding: KodeConnectBinding;
  host: string;
  current: KodeConnectDevicePolicy;
  busy: boolean;
  locked: boolean;
  save: (policy: KodeConnectDevicePolicy, close: () => void) => void;
}) {
  const gt = useGT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(current);
  const options = {
    strict: {
      icon: MonitorCheckIcon,
      label: gt`Host approval`,
      description: gt`Approve each new device on this host.`,
    },
    "trusted-devices": {
      icon: SmartphoneIcon,
      label: gt`Trusted devices`,
      description: gt`An approved device can also approve new devices for this host.`,
    },
    account: {
      icon: UserRoundCheckIcon,
      label: gt`Trust account`,
      description: gt`Any device signed in to this account can connect without approval.`,
    },
  };
  const active = options[current];
  const ActiveIcon = active.icon;
  const disconnects = current === "account" && selected !== current;
  return (
    <SettingsRow
      title={gt`New device access`}
      description={active.description}
      control={
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (busy) return;
            setSelected(current);
            setOpen(next);
          }}
        >
          <DialogTrigger render={<Button size="sm" variant="outline" disabled={busy} />}>
            <ActiveIcon aria-hidden />
            {active.label}
            <ChevronRightIcon aria-hidden />
          </DialogTrigger>
          <DialogPopup className="max-w-md" showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>
                <T>New device access</T>
              </DialogTitle>
              <DialogDescription>
                <span className="flex min-w-0 items-center gap-1.5 text-xs">
                  <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0" />
                  <bdi className="wrap-anywhere">{host}</bdi>
                  {locked ? (
                    <Badge variant="secondary">
                      <T>Read only</T>
                    </Badge>
                  ) : null}
                </span>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <RadioGroup
                aria-label={gt`New device access`}
                value={selected}
                disabled={busy || locked}
                onValueChange={(value) => {
                  const policy = KodeConnectDevicePolicy.literals.find(
                    (option) => option === value,
                  );
                  if (policy) setSelected(policy);
                }}
              >
                {KodeConnectDevicePolicy.literals.map((policy) => {
                  const { icon: Icon, label, description } = options[policy];
                  return (
                    <label
                      key={policy}
                      className={cn(
                        "flex items-center gap-3 rounded-xl border p-3",
                        selected === policy ? "border-primary/50 bg-primary/5" : "border-border",
                        !busy && !locked && "cursor-pointer",
                        !busy && !locked && selected !== policy && "hover:bg-muted/60",
                      )}
                    >
                      <Icon
                        aria-hidden
                        className={cn(
                          "size-4.5 shrink-0",
                          selected === policy ? "text-primary" : "text-muted-foreground",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          {label}
                          {current === policy ? (
                            <Badge size="sm" variant="secondary">
                              <T>Current</T>
                            </Badge>
                          ) : null}
                        </span>
                        <span
                          id={id + policy}
                          className="mt-0.5 block text-xs leading-relaxed text-muted-foreground"
                        >
                          {description}
                        </span>
                      </span>
                      <Radio value={policy} aria-label={label} aria-describedby={id + policy} />
                    </label>
                  );
                })}
              </RadioGroup>
              <div className="space-y-1 text-xs text-muted-foreground">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <T>Account</T>
                  <bdi className="wrap-anywhere select-text font-medium text-foreground">
                    {binding.owner.subject}
                  </bdi>
                </p>
                <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                  {binding.owner.issuer === binding.serviceId ? gt`Service address` : gt`Issuer`}
                  <bdi className="wrap-anywhere select-text text-foreground">
                    {binding.owner.issuer}
                  </bdi>
                </p>
              </div>
              {disconnects ? (
                <Alert variant="warning" size="compact">
                  <TriangleAlertIcon aria-hidden />
                  <AlertDescription>
                    <T>
                      Changing this setting disconnects all devices on this binding. Approve them
                      again to reconnect.
                    </T>
                  </AlertDescription>
                </Alert>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <DialogClose disabled={busy} render={<Button variant="outline" />}>
                {locked ? <T>Close</T> : <T>Cancel</T>}
              </DialogClose>
              {!locked ? (
                <Button
                  variant={disconnects ? "destructive" : "default"}
                  disabled={busy || selected === current}
                  onClick={() => save(selected, () => setOpen(false))}
                >
                  {busy ? <T>Saving…</T> : <T>Confirm</T>}
                </Button>
              ) : null}
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}
