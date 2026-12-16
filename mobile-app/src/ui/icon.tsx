import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { ICON_NODES, type IconName, type IconNode } from './icon-data';

export type { IconName };

interface IconProps {
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
  /** Fill the shape (a starred star). */
  filled?: boolean;
}

/** Decorative: the control that holds the icon carries the accessible label. */
export function Icon({ name, size = 20, color, strokeWidth = 1.75, filled = false }: IconProps) {
  const nodes: readonly IconNode[] = ICON_NODES[name];
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {nodes.map(([tag, attributes], index) => {
        const shared = {
          stroke: color,
          strokeWidth,
          strokeLinecap: 'round' as const,
          strokeLinejoin: 'round' as const,
          fill: filled ? color : 'none',
        };
        if (tag === 'path') return <Path key={index} d={attributes.d ?? ''} {...shared} />;
        if (tag === 'circle') {
          return (
            <Circle
              key={index}
              cx={attributes.cx ?? '0'}
              cy={attributes.cy ?? '0'}
              r={attributes.r ?? '0'}
              {...shared}
            />
          );
        }
        return (
          <Rect
            key={index}
            transform={[{ translateX: Number(attributes.x ?? 0) }, { translateY: Number(attributes.y ?? 0) }]}
            width={attributes.width ?? '0'}
            height={attributes.height ?? '0'}
            rx={attributes.rx ?? '0'}
            {...shared}
          />
        );
      })}
    </Svg>
  );
}
