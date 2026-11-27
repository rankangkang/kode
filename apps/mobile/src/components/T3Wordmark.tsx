import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 72.69872 / 66;
  return (
    <Svg
      accessibilityLabel="Kode"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="27.65064 31 72.69872 66"
    >
      <ThemedPath
        d="M27.65064 64l23.10685 -33h18.86131l-23.10685 33 23.10685 33h-18.86131ZM58.3812 64l23.10685 -33h18.86131l-23.10685 33 23.10685 33h-18.86131Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
