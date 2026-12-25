import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function BrowserOpenRequestCard({
  environmentId,
  projectedItem,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const gt = useGT();
  const allowed = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const answer = useAtomCommand(previewEnvironment.answerBrowserOpen);
  const [busy, setBusy] = useState(false);
  const { item, visibility } = projectedItem;
  if (item.type !== "browser_open_request") return null;
  const pending =
    visibility === "local" && item.browserStatus === "pending" && item.status === "waiting";
  return (
    <View className="mb-3 gap-3 rounded-xl border border-border bg-card p-4">
      <Text className="font-sans-medium text-sm text-foreground">
        {pending
          ? gt`Allow this thread to use this device's browser?`
          : item.browserStatus === "opening"
            ? gt`Opening browser on the approved device`
            : item.browserStatus === "failed"
              ? gt`Could not connect to the approved browser`
              : item.browserStatus === "opened"
                ? gt`Opened a browser tab on the approved device`
                : item.browserStatus === "declined"
                  ? gt`Browser access declined`
                  : item.failureReason === "timed_out"
                    ? gt`Browser request expired`
                    : gt`Native browser request closed`}
      </Text>
      {item.hostLabel ? (
        <Text className="font-sans text-xs text-foreground-muted">{item.hostLabel}</Text>
      ) : null}
      {item.url ? (
        <Text className="font-mono text-xs text-foreground-muted">{item.url}</Text>
      ) : null}
      {pending ? (
        <>
          <Text className="font-sans text-xs text-foreground-muted">{gt`Open this thread in the desktop app to allow access on that device.`}</Text>
          <Button
            tone="secondary"
            label={gt`Not now`}
            disabled={!allowed || busy}
            onPress={() => {
              setBusy(true);
              void answer({
                environmentId,
                input: {
                  threadId: item.threadId,
                  turnItemId: item.id,
                  answer: { type: "decline" },
                },
              }).finally(() => setBusy(false));
            }}
          />
        </>
      ) : null}
      {item.browserStatus === "opening" ? (
        <Text className="font-sans text-xs text-foreground-muted">{gt`Access was allowed. Waiting for the desktop browser to connect.`}</Text>
      ) : null}
      {item.browserStatus === "failed" ? (
        <Text className="font-sans text-xs text-foreground-muted">{gt`Access was allowed, but the desktop browser did not connect. Open the existing tab and check agent access in Browser.`}</Text>
      ) : null}
    </View>
  );
}
