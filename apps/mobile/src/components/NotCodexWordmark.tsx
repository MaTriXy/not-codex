import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function NotCodexWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94.3941 / 56.96;
  return (
    <Svg
      accessibilityLabel="Not Codex"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="15.5309 37 94.3941 56.96"
    >
      <ThemedPath
        d="M44.35 37H71.7A4.5 4.5 0 0 1 76.2 41.5V44.6A1 1 0 0 1 75.2 45.6H61.9A4.2 4.2 0 0 0 57.7 49.8V61.15A1 1 0 0 1 56.7 62.15H41.85A2 2 0 0 1 39.85 60.15V41.5A4.5 4.5 0 0 1 44.35 37ZM63.25 47.05H76.7A0.9 0.9 0 0 0 77.6 46.15A0.7 0.7 0 0 1 78.3 45.45H83.15A4 4 0 0 1 87.15 49.45V82.45A6 6 0 0 1 81.15 88.45H70.8A1 1 0 0 1 69.8 87.45V75.05A3.2 3.2 0 0 0 66.6 71.85H62.05A2.8 2.8 0 0 1 59.25 69.05V51.05A4 4 0 0 1 63.25 47.05ZM42.1 63.7H57.6V69.5A4 4 0 0 0 61.6 73.5H64.6A3.75 3.75 0 0 1 68.35 77.25V89.96A4 4 0 0 1 64.35 93.96H42.1A4 4 0 0 1 38.1 89.96V67.7A4 4 0 0 1 42.1 63.7ZM45.85 75.6V77.7L50.1 80.5L45.85 83.3V85.6L53.3 80.9V80.1ZM53.4 84.87V86.75H61.05V84.87Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
