import { router } from 'expo-router';
import { GroupBody, SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { Text, ListRow } from '@/ui';
import { EXCHANGE_COPY } from '@/sync/exchange/copy';
import { CopyNotes } from '@/sync/ui/copy-notes';
import { EXPECTATIONS } from '@/sync/ui/copy';
import { ExchangeCard } from '@/sync/ui/exchange-card';
import { FeatureBlock } from '@/sync/ui/feature-block';
import { InstantUpdates } from '@/sync/ui/instant-updates';
import { phonePlatform } from '@/sync/ui/platform';

export default function SyncSettings() {
  const ios = phonePlatform() === 'ios';
  return (
    <SettingsPage title="Calendar and contacts" testID="sync-settings">
      {ios ? (
        <SettingsGroup title={EXCHANGE_COPY.title}>
          <ExchangeCard />
        </SettingsGroup>
      ) : (
        <SettingsGroup title="Calendar and Contacts apps">
          <GroupBody>
            <Text color="text2" testID="android-accounts">
              {EXCHANGE_COPY.android}
            </Text>
          </GroupBody>
        </SettingsGroup>
      )}

      <SettingsGroup title={ios ? EXCHANGE_COPY.copyTitle : 'On this phone'}>
        {ios ? <CopyNotes /> : null}
        <FeatureBlock id="calendar" />
        <FeatureBlock id="contacts" />
      </SettingsGroup>

      <SettingsGroup title={ios ? 'Updates for copying' : 'Updates'}>
        <InstantUpdates />
      </SettingsGroup>

      <SettingsGroup title={ios ? 'What to expect from copying' : 'What to expect'}>
        <GroupBody>
          {EXPECTATIONS.map((line) => (
            <Text key={line} variant="caption" color="text2">
              {line}
            </Text>
          ))}
        </GroupBody>
      </SettingsGroup>

      <SettingsGroup>
        <ListRow
          title="Add to Calendar and Contacts apps natively"
          subtitle="Use CalDAV and CardDAV accounts instead of copying"
          icon="smartphone"
          chevron
          onPress={() => {
            router.push('/settings/native-accounts');
          }}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
