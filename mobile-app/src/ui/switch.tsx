import { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET } from '@/theme/tokens';

interface SwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
  testID?: string;
}

const TRACK_WIDTH = 48;
const TRACK_HEIGHT = 28;
const KNOB = 22;
const TRAVEL = TRACK_WIDTH - KNOB - 6;

/** A flat switch: accent track when on, a hairline outline when off. */
export function Switch({ value, onValueChange, label, disabled = false, testID }: SwitchProps) {
  const { palette, reduceMotion } = useTheme();
  const [position] = useState(() => new Animated.Value(value ? 1 : 0));
  useEffect(() => {
    if (reduceMotion) {
      position.setValue(value ? 1 : 0);
      return;
    }
    Animated.timing(position, { toValue: value ? 1 : 0, duration: 150, useNativeDriver: true }).start();
  }, [value, reduceMotion, position]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => {
        onValueChange(!value);
      }}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      testID={testID}
      style={styles.target}
    >
      <Animated.View
        style={[
          styles.track,
          {
            backgroundColor: value ? palette.accent : palette.surface3,
            borderColor: value ? palette.accent : palette.border,
            opacity: disabled ? 0.5 : 1,
          },
        ]}
      >
        <Animated.View
          style={[
            styles.knob,
            {
              backgroundColor: value ? palette.onAccent : palette.text2,
              transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, TRAVEL] }) }],
            },
          ]}
        />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: MIN_TARGET, minWidth: MIN_TARGET, justifyContent: 'center', alignItems: 'center' },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2, marginLeft: 1 },
});
