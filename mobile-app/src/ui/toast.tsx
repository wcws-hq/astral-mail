import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Text } from './text';

export interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
}

interface ToastState {
  current: ToastItem | null;
  show: (
    message: string,
    options?: { tone?: 'info' | 'error'; actionLabel?: string; onAction?: () => void; durationMs?: number },
  ) => number;
  dismiss: (id?: number) => void;
}

let counter = 0;

export const useToastStore = create<ToastState>((set, get) => ({
  current: null,
  show: (message, options = {}) => {
    counter += 1;
    const item: ToastItem = {
      id: counter,
      message,
      tone: options.tone ?? 'info',
      durationMs: options.durationMs ?? (options.actionLabel ? 6000 : 3500),
      ...(options.actionLabel ? { actionLabel: options.actionLabel } : {}),
      ...(options.onAction ? { onAction: options.onAction } : {}),
    };
    set({ current: item });
    return item.id;
  },
  dismiss: (id) => {
    const current = get().current;
    if (current && (id === undefined || current.id === id)) set({ current: null });
  },
}));

/** Shows a short message at the bottom of the screen. Safe to call from anywhere. */
export const toast = (message: string, options?: Parameters<ToastState['show']>[1]): number =>
  useToastStore.getState().show(message, options);
export const toastError = (message: string): number => useToastStore.getState().show(message, { tone: 'error' });

/** Mounted once, at the root. Announces to screen readers and goes away by itself. */
export function ToastHost() {
  const item = useToastStore((state) => state.current);
  const dismiss = useToastStore((state) => state.dismiss);
  const { palette, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const [rise] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!item) return undefined;
    AccessibilityInfo.announceForAccessibility(
      item.actionLabel ? `${item.message}. ${item.actionLabel} available.` : item.message,
    );
    if (reduceMotion) rise.setValue(1);
    else {
      rise.setValue(0);
      Animated.timing(rise, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    }
    const timer = setTimeout(() => {
      dismiss(item.id);
    }, item.durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [item, dismiss, rise, reduceMotion]);

  if (!item) return null;
  return (
    <View pointerEvents="box-none" style={[styles.host, { bottom: insets.bottom + space[4] }]}>
      <Animated.View
        accessibilityLiveRegion="polite"
        style={[
          styles.toast,
          {
            backgroundColor: palette.surface3,
            borderColor: item.tone === 'error' ? palette.danger : palette.border,
            opacity: rise,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
          },
        ]}
      >
        <Text variant="body" style={styles.message}>
          {item.message}
        </Text>
        {item.actionLabel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.actionLabel}
            hitSlop={8}
            onPress={() => {
              item.onAction?.();
              dismiss(item.id);
            }}
            style={styles.action}
          >
            <Text variant="bodyMedium" color="accent">
              {item.actionLabel}
            </Text>
          </Pressable>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: space[4], right: space[4], alignItems: 'center' },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: MIN_TARGET,
    maxWidth: 520,
    width: '100%',
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: space[4],
    paddingRight: space[2],
    paddingVertical: space[2],
    gap: space[2],
  },
  message: { flex: 1 },
  action: {
    minHeight: MIN_TARGET,
    minWidth: MIN_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[2],
  },
});
