/** A contact: the person at the top, Call, Message and Email, then what is known about them. */
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useMemo, useState, type ReactNode } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack, SettingsGroup, GroupBody } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Chip, Icon, Text, toast, toastError, type IconName } from '@/ui';
import type { Book } from '../books';
import type { ParsedCard } from '../card-form';
import { useDeleteCards } from '../queries';
import { ContactAvatar } from './contact-avatar';
import { actionPlans, cardDetail, type ActionKind, type ActionOption, type ActionPlan } from './detail-model';
import { DetailShell } from './detail-shell';
import { OptionSheet } from './option-sheet';

const ACTION_ICONS: Record<ActionKind, IconName> = { call: 'phone', message: 'smartphone', email: 'mail' };
const UNAVAILABLE: Record<ActionKind, string> = {
  call: 'No phone number',
  message: 'No mobile number',
  email: 'No email address',
};
const CANNOT_OPEN: Record<'call' | 'message', string> = {
  call: 'This device cannot place calls.',
  message: 'This device cannot send text messages.',
};

function copy(value: string, what: string): void {
  Clipboard.setStringAsync(value).then(
    () => {
      toast(`${what} copied`);
    },
    () => {
      toastError(`The ${what.toLowerCase()} could not be copied.`);
    },
  );
}

function composeTo(address: string): void {
  router.push({ pathname: '/compose', params: { mode: 'new', to: address } });
}

function openLink(url: string, failure: string): void {
  Linking.openURL(url).catch(() => {
    toastError(failure);
  });
}

function ActionButton({ plan, onPress }: { plan: ActionPlan; onPress: () => void }) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={plan.label}
      accessibilityHint={plan.enabled ? (plan.choose ? 'Choose which one' : undefined) : UNAVAILABLE[plan.kind]}
      accessibilityState={{ disabled: !plan.enabled }}
      disabled={!plan.enabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        {
          borderColor: palette.border,
          backgroundColor: pressed ? palette.hover : palette.surface,
          opacity: plan.enabled ? 1 : 0.4,
        },
      ]}
      testID={`action-${plan.kind}`}
    >
      <Icon name={ACTION_ICONS[plan.kind]} size={22} color={plan.enabled ? palette.accent : palette.muted} />
      <Text variant="label" color={plan.enabled ? 'text' : 'muted'}>
        {plan.label}
      </Text>
    </Pressable>
  );
}

interface FieldRowProps {
  label: string;
  children: ReactNode;
  accessibilityLabel: string;
  hint?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
}

/** A small label over its value. It is a button when it does something. */
function FieldRow({ label, children, accessibilityLabel, hint, onPress, onLongPress, testID }: FieldRowProps) {
  const { palette } = useTheme();
  const body = (
    <>
      <Text variant="caption" color="muted">
        {label}
      </Text>
      {children}
    </>
  );
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={accessibilityLabel} style={styles.field} testID={testID}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={hint}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.field, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
      testID={testID}
    >
      {body}
    </Pressable>
  );
}

interface CardDetailViewProps {
  card: ParsedCard;
  book: Book | undefined;
  bookId: string;
  id: string;
}

export function CardDetailView({ card, book, bookId, id }: CardDetailViewProps) {
  const detail = useMemo(() => cardDetail(card), [card]);
  const plans = useMemo(() => actionPlans(card), [card]);
  const [choosing, setChoosing] = useState<ActionPlan | null>(null);
  const [gone, setGone] = useState(false);
  const remove = useDeleteCards();

  const run = (kind: ActionKind, option: ActionOption): void => {
    if (kind === 'email') composeTo(option.target);
    else openLink(option.target, CANNOT_OPEN[kind]);
  };
  const press = (plan: ActionPlan): void => {
    const only = plan.options[0];
    if (plan.choose) setChoosing(plan);
    else if (only) run(plan.kind, only);
  };
  const del = async (): Promise<boolean> => {
    try {
      await remove.mutateAsync({ bookId, ids: [id] });
    } catch (error) {
      toastError(describeError(error));
      return false;
    }
    setGone(true);
    toast('Contact deleted');
    void requestSync('app-edit', ['contacts']);
    goBack();
    return true;
  };

  if (gone) return null;
  const hasDetails =
    detail.phones.length + detail.emails.length + detail.addresses.length + detail.urls.length > 0 ||
    detail.birthday !== '' ||
    detail.notes !== '' ||
    detail.categories.length > 0;

  return (
    <DetailShell
      noun="contact"
      canEdit={book?.can.edit ?? false}
      canDelete={book?.can.erase ?? false}
      onEdit={() => {
        router.push({ pathname: '/contact-edit', params: { book: bookId, id } });
      }}
      name={detail.name}
      bookName={book?.name ?? 'this address book'}
      onDelete={del}
      testID="contact-screen"
    >
      <View style={styles.hero}>
        <ContactAvatar
          name={detail.name}
          email={card.email}
          size={88}
          photo={card.hasPhoto ? { bookId, id } : undefined}
        />
        <Text variant="display" align="center" accessibilityRole="header" testID="contact-name">
          {detail.name}
        </Text>
        {detail.heroLines.map((line, index) => (
          <Text key={index} color="text2" align="center">
            {line}
          </Text>
        ))}
      </View>

      <View style={styles.actions}>
        {plans.map((plan) => (
          <ActionButton
            key={plan.kind}
            plan={plan}
            onPress={() => {
              press(plan);
            }}
          />
        ))}
      </View>

      {detail.phones.length > 0 ? (
        <SettingsGroup title="Phone">
          {detail.phones.map((row) => (
            <FieldRow
              key={row.key}
              label={row.label}
              accessibilityLabel={`${row.label} number ${row.value}`}
              hint="Calls this number. Press and hold to copy."
              onPress={
                row.href === ''
                  ? undefined
                  : () => {
                      openLink(row.href, CANNOT_OPEN.call);
                    }
              }
              onLongPress={() => {
                copy(row.value, 'Number');
              }}
              testID={row.key}
            >
              <Text>{row.value}</Text>
            </FieldRow>
          ))}
        </SettingsGroup>
      ) : null}

      {detail.emails.length > 0 ? (
        <SettingsGroup title="Email">
          {detail.emails.map((row) => (
            <FieldRow
              key={row.key}
              label={row.label}
              accessibilityLabel={`${row.label} email ${row.value}`}
              hint="Writes a message. Press and hold to copy."
              onPress={() => {
                composeTo(`${card.name} <${row.value}>`);
              }}
              onLongPress={() => {
                copy(row.value, 'Address');
              }}
              testID={row.key}
            >
              <Text>{row.value}</Text>
            </FieldRow>
          ))}
        </SettingsGroup>
      ) : null}

      {detail.addresses.length > 0 ? (
        <SettingsGroup title="Address">
          {detail.addresses.map((row) => (
            <FieldRow
              key={row.key}
              label={row.label}
              accessibilityLabel={`${row.label} address ${row.lines.join(', ')}`}
              hint="Shows it on a map. Press and hold to copy."
              onPress={
                row.href === ''
                  ? undefined
                  : () => {
                      openLink(row.href, 'No maps app could be opened.');
                    }
              }
              onLongPress={() => {
                copy(row.lines.join('\n'), 'Address');
              }}
              testID={row.key}
            >
              {row.lines.map((line) => (
                <Text key={line}>{line}</Text>
              ))}
            </FieldRow>
          ))}
        </SettingsGroup>
      ) : null}

      {detail.urls.length > 0 ? (
        <SettingsGroup title="Web">
          {detail.urls.map((row) => (
            <FieldRow
              key={row.key}
              label={row.label}
              accessibilityLabel={`${row.label} web address ${row.value}`}
              hint={row.href === '' ? undefined : 'Opens the page. Press and hold to copy.'}
              onPress={
                row.href === ''
                  ? undefined
                  : () => {
                      WebBrowser.openBrowserAsync(row.href).catch(() => {
                        toastError('The link could not be opened.');
                      });
                    }
              }
              onLongPress={() => {
                copy(row.value, 'Web address');
              }}
              testID={row.key}
            >
              <Text numberOfLines={2}>{row.value}</Text>
            </FieldRow>
          ))}
        </SettingsGroup>
      ) : null}

      {detail.birthday !== '' ? (
        <SettingsGroup title="Birthday">
          <GroupBody>
            <Text testID="birthday">{detail.birthday}</Text>
          </GroupBody>
        </SettingsGroup>
      ) : null}

      {detail.notes !== '' ? (
        <SettingsGroup title="Notes">
          <GroupBody>
            <Text selectable>{detail.notes}</Text>
          </GroupBody>
        </SettingsGroup>
      ) : null}

      {detail.categories.length > 0 ? (
        <SettingsGroup title="Categories">
          <GroupBody>
            <View style={styles.chips}>
              {detail.categories.map((name) => (
                <Chip key={name} label={name} />
              ))}
            </View>
          </GroupBody>
        </SettingsGroup>
      ) : null}

      {!hasDetails ? (
        <Text color="muted" align="center" testID="detail-bare">
          Nothing else is saved for this contact.
        </Text>
      ) : null}

      {book ? (
        <Text variant="caption" color="muted" align="center" testID="detail-book">
          {`Address book: ${book.name}`}
        </Text>
      ) : null}

      {choosing ? (
        <OptionSheet
          visible
          title={choosing.label}
          options={choosing.options.map((option) => ({ key: option.key, label: option.value, detail: option.label }))}
          onChoose={(key) => {
            const option = choosing.options.find((entry) => entry.key === key);
            setChoosing(null);
            if (option) run(choosing.kind, option);
          }}
          onClose={() => {
            setChoosing(null);
          }}
          testID="action-sheet"
        />
      ) : null}
    </DetailShell>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: space[2], paddingTop: space[2], paddingHorizontal: space[2] },
  actions: { flexDirection: 'row', gap: space[2] },
  action: {
    flex: 1,
    minHeight: MIN_TARGET + space[5],
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[1],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  field: {
    minHeight: MIN_TARGET + space[3],
    justifyContent: 'center',
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
});
