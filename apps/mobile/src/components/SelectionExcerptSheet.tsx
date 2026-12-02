import {
  selectionExcerptLabel,
  selectionExcerptText,
  type SelectionExcerpt,
} from "@t3tools/shared/selectionExcerpts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { AppText as Text } from "./ui/AppText";
import { Chip } from "./ui/Chip";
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
  return (
    <View className="items-start">
      <Chip
        icon="doc.text"
        label={selectionExcerptLabel(props.selection)}
        onPress={() => setOpen(true)}
      />
      {open ? <SelectionExcerptSheet {...props} onClose={() => setOpen(false)} /> : null}
    </View>
  );
}
