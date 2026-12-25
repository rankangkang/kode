import { T } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ConnectionEnvironmentRow } from "./ConnectionEnvironmentRow";

type EnvironmentRowProps = ComponentProps<typeof ConnectionEnvironmentRow>;

export function LocalEnvironmentList({
  title,
  environments,
  expandedId,
  onToggle,
  draftUrls,
  ...rowActions
}: Pick<
  EnvironmentRowProps,
  | "onDraftUrlChange"
  | "onReconnect"
  | "onRemove"
  | "onSetEnabled"
  | "onSetPinned"
  | "onUpdate"
  | "opensDetails"
> & {
  readonly title?: string;
  readonly environments: ReadonlyArray<EnvironmentRowProps["environment"]>;
  readonly expandedId: EnvironmentId | null;
  readonly onToggle: (environmentId: EnvironmentId) => void;
  readonly draftUrls?: Readonly<Partial<Record<EnvironmentId, string>>>;
}) {
  const contents =
    environments.length === 0 ? (
      <View
        collapsable={false}
        className="items-center gap-3 rounded-[24px] bg-grouped-card px-6 py-8"
      >
        <View className="h-12 w-12 items-center justify-center rounded-[16px] bg-subtle">
          <SymbolView
            name="point.3.connected.trianglepath.dotted"
            size={20}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <Text className="text-center text-sm leading-normal text-foreground-muted">
          <T>No environments connected yet.</T>
          {"\n"}
          <T>
            Tap <Text className="font-t3-bold text-foreground">+</Text> to add one.
          </T>
        </Text>
      </View>
    ) : (
      environments.map((environment, index) => (
        <View
          key={environment.environmentId}
          collapsable={false}
          className={title && index > 0 ? "border-t border-border-subtle" : undefined}
        >
          <ConnectionEnvironmentRow
            environment={environment}
            expanded={expandedId === environment.environmentId}
            draftUrl={draftUrls?.[environment.environmentId]}
            onToggle={() => onToggle(environment.environmentId)}
            {...rowActions}
          />
        </View>
      ))
    );
  return title ? (
    <SettingsSection title={title}>{contents}</SettingsSection>
  ) : (
    <View collapsable={false} className="overflow-hidden rounded-[24px] bg-grouped-card">
      {contents}
    </View>
  );
}
