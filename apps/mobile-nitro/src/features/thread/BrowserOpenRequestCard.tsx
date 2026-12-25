import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { previewEnvironment } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Card } from "./RequestCards.tsx";

export function BrowserOpenRequestCard({
  environmentId,
  projectedItem,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}) {
  const m = useMessages();
  const theme = useTheme();
  const allowed = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const [busy, setBusy] = useState(false);
  const { item, visibility } = projectedItem;
  if (item.type !== "browser_open_request") return null;
  const pending =
    visibility === "local" && item.browserStatus === "pending" && item.status === "waiting";
  return (
    <Card>
      <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
        {m(
          pending
            ? msg("Allow this thread to use this device's browser?")
            : item.browserStatus === "opening"
              ? msg("Opening browser on the approved device")
              : item.browserStatus === "failed"
                ? msg("Could not connect to the approved browser")
                : item.browserStatus === "opened"
                  ? msg("Opened a browser tab on the approved device")
                  : item.browserStatus === "declined"
                    ? msg("Browser access declined")
                    : item.failureReason === "timed_out"
                      ? msg("Browser request expired")
                      : msg("Native browser request closed"),
        )}
      </Text>
      {item.hostLabel ? (
        <Text fontSize={12} color={theme.muted}>
          {item.hostLabel}
        </Text>
      ) : null}
      {item.url ? (
        <Text fontSize={12} color={theme.muted}>
          {item.url}
        </Text>
      ) : null}
      {pending ? (
        <>
          <Text fontSize={12} color={theme.muted}>
            {m(msg("Open this thread in the desktop app to allow access on that device."))}
          </Text>
          <Button
            tone="secondary"
            label={m(msg("Not now"))}
            disabled={!allowed || busy}
            onPress={() => {
              setBusy(true);
              void runAtomCommand(appAtomRegistry, previewEnvironment.answerBrowserOpen, {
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
        <Text fontSize={12} color={theme.muted}>
          {m(msg("Access was allowed. Waiting for the desktop browser to connect."))}
        </Text>
      ) : null}
      {item.browserStatus === "failed" ? (
        <Text fontSize={12} color={theme.muted}>
          {m(
            msg(
              "Access was allowed, but the desktop browser did not connect. Open the existing tab and check agent access in Browser.",
            ),
          )}
        </Text>
      ) : null}
    </Card>
  );
}
