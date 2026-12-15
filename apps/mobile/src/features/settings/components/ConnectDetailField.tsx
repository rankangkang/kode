import { View } from "react-native";
import { AppText as Text } from "../../../components/ui/AppText";

export function ConnectDetailField({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      className="gap-1 px-4 py-3"
    >
      <Text textRole="footnote" className="text-foreground-muted">
        {label}
      </Text>
      <Text selectable className="text-foreground">
        {value}
      </Text>
    </View>
  );
}
