import { useGT, useMessages } from "gt-react";
import {
  ChatPanelPosition,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { CHAT_PANEL_POSITION_LABELS } from "../chat/kodeChatPanelLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import type { ScopedSettingsPatch } from "./scopedSettings";

export function KodeChatPanelLayoutSettings({
  settings,
  updateSettings,
}: {
  settings: Pick<UnifiedSettings, "chatPanelPosition" | "stackedThreadSidebarChatOnly">;
  updateSettings: (patch: ScopedSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  return (
    <>
      <SettingsRow
        {...searchableSetting("chat-panel-position")}
        description={gt(
          "Dock browser, files, diffs, and other chat panel tabs beside or above/below the conversation.",
        )}
        resetAction={
          settings.chatPanelPosition !== DEFAULT_UNIFIED_SETTINGS.chatPanelPosition ? (
            <SettingResetButton
              ariaLabel={gt("Reset chat panel position to default")}
              onClick={() =>
                updateSettings({ chatPanelPosition: DEFAULT_UNIFIED_SETTINGS.chatPanelPosition })
              }
            />
          ) : null
        }
        control={
          <div className="w-full sm:w-40">
            <Select
              value={settings.chatPanelPosition}
              onValueChange={(value) => {
                const position = ChatPanelPosition.literals.find((position) => position === value);
                if (position !== undefined) updateSettings({ chatPanelPosition: position });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full min-w-0"
                aria-label={gt("Chat panel position")}
              >
                <SelectValue>
                  {m(CHAT_PANEL_POSITION_LABELS[settings.chatPanelPosition])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {ChatPanelPosition.literals.map((position) => (
                  <SelectItem key={position} value={position}>
                    {m(CHAT_PANEL_POSITION_LABELS[position])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />
      <SettingsRow
        {...searchableSetting("stacked-thread-sidebar-chat-only")}
        description={gt(
          "In a top or bottom split, keep the thread sidebar beside the chat and give the panel the full window width.",
        )}
        resetAction={
          settings.stackedThreadSidebarChatOnly !==
          DEFAULT_UNIFIED_SETTINGS.stackedThreadSidebarChatOnly ? (
            <SettingResetButton
              ariaLabel={gt("Reset thread sidebar scope to default")}
              onClick={() =>
                updateSettings({
                  stackedThreadSidebarChatOnly:
                    DEFAULT_UNIFIED_SETTINGS.stackedThreadSidebarChatOnly,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.stackedThreadSidebarChatOnly}
            aria-label={gt("Thread sidebar in chat only")}
            onCheckedChange={(checked) =>
              updateSettings({ stackedThreadSidebarChatOnly: Boolean(checked) })
            }
          />
        }
      />
    </>
  );
}
