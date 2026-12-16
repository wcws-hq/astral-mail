import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { useCalendars } from '@/calendar/queries';
import { useBooks } from '@/contacts/queries';
import { GroupBody, SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Banner, Button, EmptyState, Icon, ListRow, Text } from '@/ui';
import { davAccountFrom } from '../dav-account';
import { NATIVE_COPY } from './copy';
import { accountRows, bookItems, calendarItems, individualSummary } from './native-model';
import { phonePlatform } from './platform';
import { NoteRow, ValueRow } from './value-row';

/** A query that waits for a connection is as unreachable as one that failed. */
const unreachable = (query: { isError: boolean; isPending: boolean; fetchStatus: string }): boolean =>
  query.isError || (query.isPending && query.fetchStatus === 'paused');

/** The CalDAV and CardDAV route: the values to type into the phone's own Calendar and Contacts accounts. */
export function NativeAccounts() {
  const username = useSession((state) => state.session?.username ?? '');
  const calendars = useCalendars();
  const books = useBooks();
  const { palette } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const platform = phonePlatform();

  const account = davAccountFrom({
    calendars: [...(calendars.data?.own ?? []), ...(calendars.data?.subscriptions ?? [])],
    books: books.data ?? [],
    username,
  });
  const failed = unreachable(calendars) || unreachable(books);
  const loading = account === null && !failed && (calendars.isPending || books.isPending);
  const retry = (): void => {
    void calendars.refetch();
    void books.refetch();
  };

  return (
    <SettingsPage title="Native accounts" testID="native-accounts">
      <SettingsGroup>
        <GroupBody>
          <Text color="text2">{NATIVE_COPY.intro(platform)}</Text>
        </GroupBody>
      </SettingsGroup>

      <Banner text={NATIVE_COPY.warning} icon="alert-triangle" tone="warning" testID="native-warning" />

      {account ? (
        <>
          <SettingsGroup title="Values to enter">
            {accountRows(account).map((item) => (
              <ValueRow key={item.name} item={item} />
            ))}
            <NoteRow label="Password" text={NATIVE_COPY.password} />
          </SettingsGroup>

          {account.calendarAddresses.length + account.bookAddresses.length > 0 ? (
            <SettingsGroup>
              <ListRow
                title={expanded ? 'Hide individual addresses' : 'Show individual addresses'}
                subtitle={individualSummary(account)}
                right={<Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={palette.muted} />}
                onPress={() => {
                  setExpanded((open) => !open);
                }}
                testID="individual-toggle"
              />
              {expanded
                ? [
                    ...calendarItems(account).map((item) => <ValueRow key={`calendar-${item.value}`} item={item} />),
                    ...bookItems(account).map((item) => <ValueRow key={`book-${item.value}`} item={item} />),
                  ]
                : []}
            </SettingsGroup>
          ) : null}
        </>
      ) : loading ? (
        <SettingsGroup>
          <GroupBody>
            <Text color="muted">Loading the addresses from the server.</Text>
          </GroupBody>
        </SettingsGroup>
      ) : (
        <EmptyState
          icon={failed ? 'alert-triangle' : 'info'}
          title={failed ? 'The addresses could not be loaded' : 'No addresses to show'}
          text={failed ? NATIVE_COPY.failed : NATIVE_COPY.missing}
          actionLabel="Try again"
          onAction={retry}
          testID="native-empty"
        />
      )}

      <SettingsGroup title={platform === 'ios' ? 'On iPhone' : 'On Android'}>
        <GroupBody>
          {NATIVE_COPY.steps(platform).map((step) => (
            <Text key={step} color="text2">
              {step}
            </Text>
          ))}
        </GroupBody>
      </SettingsGroup>

      <View style={styles.open}>
        <Button
          label="Open Settings"
          variant="secondary"
          onPress={() => {
            void Linking.openSettings();
          }}
        />
        <Text variant="caption" color="muted">
          {NATIVE_COPY.openSettings}
        </Text>
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({ open: { gap: space[2], alignItems: 'flex-start' } });
