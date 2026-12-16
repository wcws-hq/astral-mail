import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';

interface SkeletonProps {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

/** A quiet placeholder block. It pulses gently, and holds still when the OS asks for less motion. */
export function Skeleton({ width = '100%', height = 14, radius = 6, style }: SkeletonProps) {
  const { palette, reduceMotion } = useTheme();
  const [pulse] = useState(() => new Animated.Value(0.6));
  useEffect(() => {
    if (reduceMotion) {
      pulse.setValue(0.6);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.6, duration: 900, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [pulse, reduceMotion]);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[{ width, height, borderRadius: radius, backgroundColor: palette.surface3, opacity: pulse }, style]}
    />
  );
}

/** Rows that stand in for message rows while a list loads. */
export function MessageListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <View accessible accessibilityLabel="Loading messages" accessibilityRole="progressbar" style={styles.list}>
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={styles.row}>
          <Skeleton width={40} height={40} radius={20} />
          <View style={styles.lines}>
            <Skeleton width="45%" />
            <Skeleton width="80%" />
            <Skeleton width="65%" height={12} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingTop: space[2] },
  row: { flexDirection: 'row', gap: space[3], paddingHorizontal: space[4], paddingVertical: space[3] },
  lines: { flex: 1, gap: space[2] },
});
