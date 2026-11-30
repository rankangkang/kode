import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import type { ChatPanelPosition } from "@t3tools/contracts/settings";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<
  RightPanelTabsProps,
  "mode" | "inlineSize" | "maximized" | "position"
> & {
  readonly sheet: boolean;
  readonly position: ChatPanelPosition;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string;
  readonly heightStorageKey: string;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The panel's size state lives here rather than in ChatView, so resizing
 * does not rerender the conversation.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    sheet,
    position,
    workspaceLayoutElement,
    widthStorageKey,
    heightStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    position,
    container: workspaceLayoutElement,
    widthStorageKey,
    heightStorageKey,
  });
  if (!sheet) {
    return (
      <RightPanelTabs
        {...tabs}
        mode="inline"
        position={position}
        maximized={maximized}
        inlineSize={inlineSize}
      />
    );
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs
        {...tabs}
        mode="sheet"
        inlineSize={inlineSize}
        layoutControls={layoutControls}
      />
    </RightPanelSheet>
  );
}
