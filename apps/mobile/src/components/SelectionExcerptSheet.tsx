import {
  selectionExcerptLabel,
  selectionExcerptText,
  type SelectionExcerpt,
} from "@t3tools/shared/selectionExcerpts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Image, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useScaledTextRole } from "../features/settings/appearance/useScaledTextRole";
import { cn } from "../lib/cn";
import {
  contextChipIcon,
  contextChipPresentation,
  contextRecordFileName,
} from "../lib/composerChipPresentation";
import { contextChipIconSource } from "../lib/contextChipIconSource";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { AppText as Text } from "./ui/AppText";
import { ListActionRow } from "./ui/ListActionRow";
import { ListSection } from "./ui/ListSection";
import { Sheet } from "./ui/Sheet";

type Excerpt = { readonly selection: SelectionExcerpt; readonly source: string };

export function SelectionExcerptSheet(
  props: Excerpt & { readonly onClose: () => void; readonly onRemove?: () => void },
) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const label = selectionExcerptLabel(props.selection);
  const sourceLabel = "path" in props.selection ? props.selection.path : props.selection.source;
  const text = selectionExcerptText(props.source);
  return (
    <Sheet title={label} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          gap: 16,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {sourceLabel !== label ? (
          <Text selectable className="text-sm text-foreground-muted">
            {sourceLabel}
          </Text>
        ) : null}
        <View className="rounded-xl bg-grouped-card p-4">
          <Text selectable className="font-mono text-sm text-foreground">
            {text}
          </Text>
        </View>
        <ListSection>
          <ListActionRow
            icon="doc.on.doc"
            label={gt("Copy quote")}
            onPress={() => copyTextWithHaptic(text)}
          />
          <ListActionRow
            icon="doc.text"
            label={gt("Copy context")}
            onPress={() => copyTextWithHaptic(`\n${props.source}\n`)}
          />
          {props.onRemove ? (
            <ListActionRow
              icon="trash"
              label={gt("Remove from draft")}
              tone="danger"
              onPress={props.onRemove}
            />
          ) : null}
        </ListSection>
      </ScrollView>
    </Sheet>
  );
}

export function SelectionExcerptChip(props: Excerpt) {
  const [open, setOpen] = useState(false);
  const { fontSize } = useScaledTextRole("body");
  const { fontScale } = useWindowDimensions();
  const presentation = contextChipPresentation("excerpt", props.selection);
  const icon = contextChipIcon(presentation, contextRecordFileName(props.selection));
  const label = selectionExcerptLabel(props.selection);
  const iconSize = fontSize * fontScale;
  return (
    <View className="items-start">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        className="min-h-8 max-w-full flex-row items-center gap-1 px-[5px] py-0.5 active:opacity-70"
        hitSlop={6}
        onPress={() => setOpen(true)}
      >
        <Image
          accessible={false}
          source={contextChipIconSource(icon)}
          resizeMode="contain"
          style={{ width: iconSize, height: iconSize }}
          tintColorClassName={icon.kind === "chip" ? "accent-message-chip-citation" : undefined}
        />
        <Text
          textRole="body"
          className={cn(
            "min-w-0 shrink font-t3-medium",
            icon.kind === "file" ? "text-message-chip-mention" : "text-message-chip-citation",
          )}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {label}
        </Text>
      </Pressable>
      {open ? <SelectionExcerptSheet {...props} onClose={() => setOpen(false)} /> : null}
    </View>
  );
}
