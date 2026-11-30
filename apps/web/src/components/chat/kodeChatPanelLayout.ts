import type { ChatPanelPosition } from "@t3tools/contracts/settings";
import { msg } from "gt-react";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";

export const CHAT_PANEL_POSITION_LABELS: Record<ChatPanelPosition, string> = {
  right: msg("Right", { $context: "chat panel position" }),
  bottom: msg("Bottom", { $context: "chat panel position" }),
  top: msg("Top", { $context: "chat panel position" }),
};

export function chatPanelSheetMediaQuery(position: ChatPanelPosition): string {
  return position === "right" ? RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY : "(max-height: 640px)";
}
