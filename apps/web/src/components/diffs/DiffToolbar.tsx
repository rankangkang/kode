import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle-group";

export function DiffToolbar({
  mobile,
  onCommit,
  stagedCount,
  children,
}: {
  mobile: boolean;
  onCommit: (() => void) | undefined;
  stagedCount: number;
  children: ReactNode;
}) {
  const gt = useGT();
  if (mobile) {
    return (
      <Menu>
        <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={gt`More`} />}>
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {children}
          {onCommit && <MenuItem density="touch" onClick={onCommit}>{gt`Commit...`}</MenuItem>}
        </MenuPopup>
      </Menu>
    );
  }
  return (
    <>
      {onCommit && (
        <Button type="button" size="xs" variant="default" onClick={onCommit}>
          {stagedCount > 0 ? gt`Commit (${{ count: stagedCount }})` : gt`Commit...`}
        </Button>
      )}
      {children}
    </>
  );
}

export function DiffToolbarAction({
  mobile,
  label,
  tooltip,
  onClick,
  pressed,
  children,
}: {
  mobile: boolean;
  label: string;
  tooltip?: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  if (mobile)
    return (
      <MenuItem density="touch" onClick={onClick}>
        {label}
      </MenuItem>
    );
  return (
    <SharedTooltipTrigger
      render={
        pressed === undefined ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            onClick={onClick}
          />
        ) : (
          <Toggle
            aria-label={label}
            variant="ghost"
            size="sm"
            pressed={pressed}
            onPressedChange={onClick}
          />
        )
      }
      label={tooltip ?? label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
