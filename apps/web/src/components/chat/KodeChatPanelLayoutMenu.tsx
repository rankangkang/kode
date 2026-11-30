import { ChevronDownIcon, PanelBottomIcon, PanelRightIcon, PanelTopIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { ChatPanelPosition } from "@t3tools/contracts/settings";

import { CHAT_PANEL_POSITION_LABELS } from "./kodeChatPanelLayout";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const PANEL_POSITION_ICONS = {
  right: PanelRightIcon,
  bottom: PanelBottomIcon,
  top: PanelTopIcon,
};

export function ChatPanelPositionMenu({ position }: { position: ChatPanelPosition }) {
  const gt = useGT();
  const messages = useMessages();
  const chatOnlySidebar = useClientSettings((settings) => settings.stackedThreadSidebarChatOnly);
  const label = gt("Chat panel position");
  return (
    <Menu>
      <SharedTooltipTrigger
        label={label}
        side="bottom"
        render={
          <MenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} />} />
        }
      >
        <ChevronDownIcon />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup
          value={position}
          onValueChange={(value) => {
            const next = ChatPanelPosition.literals.find((position) => position === value);
            if (next !== undefined) void updateClientSettings({ chatPanelPosition: next });
          }}
        >
          {ChatPanelPosition.literals.map((position) => {
            const Icon = PANEL_POSITION_ICONS[position];
            return (
              <MenuRadioItem key={position} value={position} closeOnClick>
                <span className="flex items-center gap-2">
                  <Icon />
                  <span className="min-w-0 flex-1">
                    {messages(CHAT_PANEL_POSITION_LABELS[position])}
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
        {position !== "right" ? (
          <>
            <MenuSeparator />
            <MenuCheckboxItem
              checked={chatOnlySidebar}
              closeOnClick
              onCheckedChange={(checked) =>
                void updateClientSettings({ stackedThreadSidebarChatOnly: checked })
              }
            >
              {gt("Thread sidebar in chat only")}
            </MenuCheckboxItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
