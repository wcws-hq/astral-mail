import { StyleSheet, useColorScheme, View } from 'react-native';
import { usePreferences } from '@/settings/preferences';
import { APPEARANCE_HINTS, APPEARANCE_OPTIONS, TEXT_SIZE_NOTE } from '@/settings/settings-model';
import { GroupBody, SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { resolveScheme } from '@/theme/provider';
import { palettes, radius, space, type SchemeName } from '@/theme/tokens';
import { SegmentedControl, Text } from '@/ui';

/** A small card painted with the palette of the choice, so the person sees it before leaving. */
function Preview({ scheme }: { scheme: SchemeName }) {
  const palette = palettes[scheme];
  return (
    <View
      accessible
      accessibilityLabel={`Preview, ${scheme} appearance`}
      style={[styles.preview, { backgroundColor: palette.bg, borderColor: palette.border }]}
      testID="appearance-preview"
    >
      <View style={[styles.previewCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text variant="bodyMedium" color={palette.text}>
          Sender name
        </Text>
        <Text variant="caption" color={palette.text2}>
          Subject of a message
        </Text>
        <View style={styles.previewRow}>
          <View style={[styles.dot, { backgroundColor: palette.accent }]} />
          <Text variant="label" color={palette.accent}>
            Unread
          </Text>
        </View>
      </View>
    </View>
  );
}

export default function AppearanceScreen() {
  const appearance = usePreferences((state) => state.appearance);
  const setPreferences = usePreferences((state) => state.set);
  const system = useColorScheme();
  const shown = resolveScheme(appearance, system);

  return (
    <SettingsPage title="Appearance" testID="appearance-screen">
      <SettingsGroup title="Theme" footer={APPEARANCE_HINTS[appearance]}>
        <GroupBody>
          <SegmentedControl
            label="Appearance"
            options={APPEARANCE_OPTIONS}
            value={appearance}
            onChange={(value) => {
              setPreferences({ appearance: value });
            }}
            testID="appearance-control"
          />
        </GroupBody>
      </SettingsGroup>
      <SettingsGroup title="Preview">
        <GroupBody>
          <Preview scheme={shown} />
        </GroupBody>
      </SettingsGroup>
      <SettingsGroup title="Text size">
        <GroupBody>
          <Text color="text2">{TEXT_SIZE_NOTE}</Text>
        </GroupBody>
      </SettingsGroup>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  preview: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, padding: space[4] },
  previewCard: {
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space[3],
    gap: space[1],
  },
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: space[2], marginTop: space[1] },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
