import type { ChatPanelPosition } from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";

export const CHAT_PANEL_POSITION_LABELS: Record<ChatPanelPosition, string | Msg> = {
  right: msg({ context: "chat panel position" })`Right`,
  bottom: msg({ context: "chat panel position" })`Bottom`,
  top: msg({ context: "chat panel position" })`Top`,
};

export function chatPanelSheetMediaQuery(position: ChatPanelPosition): string {
  return position === "right" ? RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY : "(max-height: 640px)";
}
