import {
  KODE_MARK_PATH,
  KODE_MARK_VIEWBOX as MARK,
  WRAPPED_START as START,
} from "@t3tools/client-runtime/state/wrapped";
import { View } from "react-native";
import Svg, { Defs, G, LinearGradient, Mask, Path, Rect, Stop } from "react-native-svg";

const VIEW_BOX = `${MARK.x} ${MARK.y} ${MARK.width} ${MARK.height}`;

/** The Kode mark on its own reflection. */
export function KodeReflection({ width }: { readonly width: number }) {
  const height = Math.min(200, Math.round(width * 0.46));
  const markWidth = Math.round((height * MARK.width) / MARK.height);
  const depth = Math.round(height * 0.86);
  return (
    <View>
      <View style={{ paddingHorizontal: 24 }}>
        <Svg width={markWidth} height={height} viewBox={VIEW_BOX}>
          <Path d={KODE_MARK_PATH} fill={START.accent} />
        </Svg>
      </View>
      <View
        style={{
          borderTopWidth: 3,
          borderTopColor: START.accent,
          experimental_backgroundImage: `linear-gradient(${START.water}, ${START.bg} 85%)`,
          paddingHorizontal: 24,
          height: depth,
          overflow: "hidden",
        }}
      >
        <Svg width={markWidth} height={height} viewBox={VIEW_BOX}>
          <Defs>
            <LinearGradient id="depth" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#fff" stopOpacity="0.42" />
              <Stop offset="0.72" stopColor="#fff" stopOpacity="0" />
            </LinearGradient>
            <Mask id="fade">
              <Rect x="0" y={MARK.y} width="110" height={MARK.height} fill="url(#depth)" />
            </Mask>
          </Defs>
          <G mask="url(#fade)">
            <Path
              d={KODE_MARK_PATH}
              fill={START.accent}
              transform={`translate(0, ${MARK.y * 2 + MARK.height}) scale(1, -1)`}
            />
          </G>
        </Svg>
      </View>
    </View>
  );
}
