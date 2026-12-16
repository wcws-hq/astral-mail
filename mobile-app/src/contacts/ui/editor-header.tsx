import { StyleSheet } from 'react-native';
import { goBack } from '@/settings/settings-ui';
import { Button, Header, Text } from '@/ui';

interface EditorHeaderProps {
  title: string;
  canSave: boolean;
  saving: boolean;
  onSave: () => void;
}

/** Cancel on the left, Save on the right. Save waits until there is something valid to save. */
export function EditorHeader({ title, canSave, saving, onSave }: EditorHeaderProps) {
  return (
    <Header
      left={<Button label="Cancel" variant="ghost" onPress={goBack} testID="editor-cancel" />}
      right={
        <Button
          label="Save"
          variant="accent"
          disabled={!canSave}
          loading={saving}
          onPress={onSave}
          testID="editor-save"
        />
      }
    >
      <Text variant="heading" align="center" numberOfLines={1} accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
    </Header>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1 },
});
