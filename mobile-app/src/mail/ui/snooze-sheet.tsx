import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { space } from '@/theme/tokens';
import { ListRow, Sheet, Text, toast, toastError } from '@/ui';
import { effectiveTimeZone, shortSendTime } from '../compose-schedule';
import type { FolderNode } from '../folders';
import { makeFormatter, type FormatDefaults } from '../format';
import type { ListRow as Row } from '../message-list';
import { useSogoPreferences } from '../queries';
import { backgroundNotice } from '../reminders-model';
import { snoozeChoices } from '../snooze-model';
import { useReminderBackground, useSnooze } from './snooze';

interface SnoozeSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The messages to snooze (only the ones that can be). */
  rows: readonly Row[];
  roots: FolderNode[];
  /** Called once the messages are snoozed. */
  onDone: () => void;
}

const UNAVAILABLE =
  'Snoozing is not available here: this server does not keep reminders. Ask the person who runs it to turn on scheduled send.';

/** "Snooze until": Later today, Tomorrow morning, This weekend, Next week. */
export function SnoozeSheet({ visible, onClose, rows, roots, onDone }: SnoozeSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Snooze until" testID="snooze-sheet">
      <SnoozeChoices rows={rows} roots={roots} onClose={onClose} onDone={onDone} />
    </Sheet>
  );
}

/** Lives only while the sheet is open, so the times are worked out when it opens and do not shift while it is shown. */
function SnoozeChoices({ rows, roots, onClose, onDone }: Omit<SnoozeSheetProps, 'visible'>) {
  const prefs = useSogoPreferences();
  const background = useReminderBackground();
  const serverReminders = useSession((state) => state.session?.scheduledSend === true);
  const snooze = useSnooze();
  const [busy, setBusy] = useState(false);
  const defaults = prefs.data?.defaults as FormatDefaults | undefined;
  const formatter = useMemo(() => makeFormatter(defaults), [defaults]);
  const timeZone = effectiveTimeZone(formatter.timeZone);
  const [choices] = useState(() => snoozeChoices(Date.now(), timeZone));
  const notice = serverReminders ? backgroundNotice(background.data ?? null, true, null) : null;

  const choose = async (at: number): Promise<void> => {
    setBusy(true);
    try {
      await snooze(rows, at, roots);
      toast(`Snoozed until ${shortSendTime(at, formatter, timeZone)}`);
      onDone();
      onClose();
    } catch (error) {
      toastError(describeError(error, 'The message could not be snoozed.'));
    } finally {
      setBusy(false);
    }
  };

  if (!serverReminders) {
    return (
      <View style={styles.note}>
        <Text color="text2">{UNAVAILABLE}</Text>
      </View>
    );
  }
  return (
    <>
      {choices.map((choice) => (
        <ListRow
          key={choice.id}
          icon="clock"
          title={choice.label}
          subtitle={shortSendTime(choice.at, formatter, timeZone)}
          disabled={busy}
          onPress={() => {
            void choose(choice.at);
          }}
          testID={`snooze-${choice.id}`}
        />
      ))}
      <View style={styles.note}>
        <Text variant="caption" color="muted">
          {notice
            ? notice.text
            : 'The message goes back to the top of your inbox, unread, at that time. Times are in your time zone.'}
        </Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({ note: { paddingHorizontal: space[4], paddingVertical: space[3] } });
