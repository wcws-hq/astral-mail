import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Button, type ButtonVariant } from './button';
import { Text } from './text';

interface DialogProps {
  visible: boolean;
  title: string;
  message?: string;
  children?: ReactNode;
  confirmLabel: string;
  confirmVariant?: ButtonVariant;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLoading?: boolean;
  confirmDisabled?: boolean;
  testID?: string;
}

/** A centered confirmation. The confirm button names the action ("Delete message"), never "OK". */
export function Dialog({
  visible,
  title,
  message,
  children,
  confirmLabel,
  confirmVariant = 'primary',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  confirmLoading,
  confirmDisabled,
  testID,
}: DialogProps) {
  const { palette } = useTheme();
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={[styles.scrim, { backgroundColor: palette.scrim }]} accessibilityViewIsModal testID={testID}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={StyleSheet.absoluteFill}
          onPress={onCancel}
        />
        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text variant="heading" accessibilityRole="header">
            {title}
          </Text>
          {message ? <Text color="text2">{message}</Text> : null}
          {children}
          <View style={styles.actions}>
            <Button label={cancelLabel} variant="ghost" onPress={onCancel} />
            <Button
              label={confirmLabel}
              variant={confirmVariant}
              onPress={onConfirm}
              loading={confirmLoading ?? false}
              disabled={confirmDisabled ?? false}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space[6] },
  card: {
    width: '100%',
    maxWidth: 400,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space[5],
    gap: space[3],
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space[2], marginTop: space[2] },
});
