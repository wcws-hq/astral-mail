import type { ReactElement } from 'react';
import { usePreferences, type SwipeAction } from '@/settings/preferences';
import { SWIPE_CHOICES, swipeLabel } from '@/settings/settings-model';
import { SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { useTheme } from '@/theme/provider';
import { Icon, ListRow } from '@/ui';

function choiceRows(value: SwipeAction, onPick: (action: SwipeAction) => void, accent: string): ReactElement[] {
  return SWIPE_CHOICES.map((choice) => (
    <ListRow
      key={choice.value}
      title={choice.label}
      subtitle={choice.description}
      selected={choice.value === value}
      right={choice.value === value ? <Icon name="check" size={18} color={accent} /> : undefined}
      onPress={() => {
        onPick(choice.value);
      }}
    />
  ));
}

export default function SwipeScreen() {
  const swipeLeft = usePreferences((state) => state.swipeLeft);
  const swipeRight = usePreferences((state) => state.swipeRight);
  const setPreferences = usePreferences((state) => state.set);
  const { palette } = useTheme();
  return (
    <SettingsPage title="Swipe actions" testID="swipe-screen">
      <SettingsGroup
        title={`Swipe left: ${swipeLabel(swipeLeft)}`}
        footer="Drag a message in the list towards the left."
      >
        {choiceRows(
          swipeLeft,
          (action) => {
            setPreferences({ swipeLeft: action });
          },
          palette.accent,
        )}
      </SettingsGroup>
      <SettingsGroup
        title={`Swipe right: ${swipeLabel(swipeRight)}`}
        footer="Drag a message in the list towards the right."
      >
        {choiceRows(
          swipeRight,
          (action) => {
            setPreferences({ swipeRight: action });
          },
          palette.accent,
        )}
      </SettingsGroup>
    </SettingsPage>
  );
}
