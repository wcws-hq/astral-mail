/**
 * "Schedule send": quick times, a date and time stepper, and the exact time and zone before confirming
 * (web/js/views/mail/schedule-dialog.js). When background access is not set up the sheet says so in one sentence instead.
 */
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Button, Icon, IconButton, ListRow, Sheet, Text } from '@/ui';
import {
  dateInputValue,
  describeSendTime,
  parseCustomTime,
  quickPicks,
  shortSendTime,
  timeInputValue,
  validateSendTime,
} from '../compose-schedule';
import type { Formatter } from '../format';
import { sentFolderNote } from '../scheduled-model';
import { SCHEDULED_ROUTE, stepWallTime, useScheduleReadiness, type StepUnit, type WallTime } from './schedule';

const CUSTOM = 'custom';
const DEFAULT_PICK = 'tomorrow';
const DAY_MS = 86_400_000;

interface ScheduleSheetProps {
  visible: boolean;
  onClose: () => void;
  timeZone: string;
  formatter: Formatter;
  /** How far ahead a send may be scheduled. */
  maxHours: number;
  offline: boolean;
  /** Queues the message. Throws with a message to show when that fails. */
  onSchedule: (sendAt: number) => Promise<void>;
}

export function ScheduleSheet({ visible, onClose, ...rest }: ScheduleSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Schedule send">
      {visible ? <ScheduleBody onClose={onClose} {...rest} /> : null}
    </Sheet>
  );
}

function ScheduleBody({
  onClose,
  timeZone,
  formatter,
  maxHours,
  offline,
  onSchedule,
}: Omit<ScheduleSheetProps, 'visible'>) {
  const readiness = useScheduleReadiness(!offline);
  const [now] = useState(() => Date.now());
  const picks = useMemo(() => quickPicks(now, timeZone), [now, timeZone]);
  const initial = picks.find((pick) => pick.id === DEFAULT_PICK) ?? picks[0];
  const [choice, setChoice] = useState<string>(initial?.id ?? CUSTOM);
  const [wall, setWall] = useState<WallTime>(() => ({
    date: dateInputValue(initial?.at ?? now + DAY_MS, timeZone),
    time: timeInputValue(initial?.at ?? now + DAY_MS, timeZone),
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const result =
    choice === CUSTOM
      ? parseCustomTime(wall.date, wall.time, timeZone)
      : { at: picks.find((pick) => pick.id === choice)?.at ?? Number.NaN };
  const problem = 'error' in result ? result.error : validateSendTime(result.at, now, maxHours);
  const summary =
    'at' in result && problem === null ? `Will be sent ${describeSendTime(result.at, formatter, timeZone)}.` : '';

  if (offline) {
    return (
      <View style={styles.pad}>
        <Text color="text2">
          Scheduling needs a connection to your mail server. Try again when you are back online.
        </Text>
      </View>
    );
  }
  if (readiness.isPending) {
    return (
      <View style={styles.pad}>
        <Text color="text2" accessibilityLiveRegion="polite">
          Checking that scheduled send is ready.
        </Text>
      </View>
    );
  }
  if (readiness.isError) {
    return (
      <View style={styles.pad}>
        <Text color="text2">{describeError(readiness.error)}</Text>
        <Button
          label="Try again"
          variant="secondary"
          onPress={() => {
            void readiness.refetch();
          }}
        />
      </View>
    );
  }
  if (!readiness.data.ready) {
    return (
      <View style={styles.pad}>
        <Text>{readiness.data.reason}</Text>
        <View style={styles.actions}>
          <Button label="Close" variant="ghost" onPress={onClose} />
          {readiness.data.settingUp ? null : (
            <Button
              label="Open Scheduled"
              onPress={() => {
                onClose();
                router.push(SCHEDULED_ROUTE);
              }}
            />
          )}
        </View>
      </View>
    );
  }

  const submit = (): void => {
    if (!('at' in result) || problem !== null) {
      setError(problem ?? 'Choose when to send this message.');
      return;
    }
    setBusy(true);
    setError('');
    onSchedule(result.at).then(
      () => {
        setBusy(false);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(describeError(failure, 'The message could not be scheduled.'));
      },
    );
  };

  return (
    <View style={styles.body}>
      <Text color="text2" style={styles.pad}>
        Pick a time to send this message. Times are in your time zone, {timeZone}.
      </Text>
      {picks.map((pick) => (
        <ListRow
          key={pick.id}
          title={pick.label}
          subtitle={shortSendTime(pick.at, formatter, timeZone)}
          selected={choice === pick.id}
          right={choice === pick.id ? <Selected /> : undefined}
          onPress={() => {
            setChoice(pick.id);
            setWall({ date: dateInputValue(pick.at, timeZone), time: timeInputValue(pick.at, timeZone) });
            setError('');
          }}
        />
      ))}
      <ListRow
        title="Pick a date and time"
        selected={choice === CUSTOM}
        right={choice === CUSTOM ? <Selected /> : undefined}
        onPress={() => {
          setChoice(CUSTOM);
          setError('');
        }}
      />
      {choice === CUSTOM ? (
        <View style={styles.steppers}>
          <Stepper
            label="Date"
            value={dateText(wall.date, formatter.language)}
            onStep={(direction) => {
              setWall(stepWallTime(wall, 'day', direction));
            }}
            unit="day"
          />
          <Stepper
            label="Hour"
            value={wall.time.slice(0, 2)}
            onStep={(direction) => {
              setWall(stepWallTime(wall, 'hour', direction));
            }}
            unit="hour"
          />
          <Stepper
            label="Minute"
            value={wall.time.slice(3)}
            onStep={(direction) => {
              setWall(stepWallTime(wall, 'minute', direction));
            }}
            unit="minute"
          />
        </View>
      ) : null}
      <View style={styles.pad}>
        {problem !== null ? (
          <Text color="danger" accessibilityLiveRegion="polite">
            {problem}
          </Text>
        ) : (
          <Text accessibilityLiveRegion="polite">{summary}</Text>
        )}
        {error ? (
          <Text color="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <Text variant="caption" color="muted">
          Your mail server sends the message at that time, even if the app is closed. The draft stays in Drafts. If it
          cannot be sent, Scheduled tells you why. {sentFolderNote(readiness.data.credential)}
        </Text>
        <View style={styles.actions}>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button label="Schedule send" onPress={submit} loading={busy} disabled={problem !== null} />
        </View>
      </View>
    </View>
  );
}

function Selected() {
  const { palette } = useTheme();
  return <Icon name="check" size={18} color={palette.accent} />;
}

const UNIT_WORDS: Record<StepUnit, { earlier: string; later: string }> = {
  day: { earlier: 'Previous day', later: 'Next day' },
  hour: { earlier: 'One hour earlier', later: 'One hour later' },
  minute: { earlier: 'Five minutes earlier', later: 'Five minutes later' },
};

interface StepperProps {
  label: string;
  value: string;
  unit: StepUnit;
  onStep: (direction: 1 | -1) => void;
}

function Stepper({ label, value, unit, onStep }: StepperProps) {
  const words = UNIT_WORDS[unit];
  return (
    <View style={styles.stepper}>
      <Text variant="label" color="text2" style={styles.stepLabel}>
        {label}
      </Text>
      <IconButton
        icon="chevron-left"
        label={words.earlier}
        onPress={() => {
          onStep(-1);
        }}
      />
      <Text variant="bodyMedium" align="center" style={styles.stepValue} accessibilityLiveRegion="polite">
        {value}
      </Text>
      <IconButton
        icon="chevron-right"
        label={words.later}
        onPress={() => {
          onStep(1);
        }}
      />
    </View>
  );
}

/** "Fri, Jan 3, 2030" for a YYYY-MM-DD wall-clock date (no time zone is involved). */
function dateText(date: string, language: string): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

const styles = StyleSheet.create({
  body: { paddingBottom: space[2] },
  pad: { gap: space[3], paddingHorizontal: space[4], paddingVertical: space[2] },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space[2] },
  steppers: { paddingHorizontal: space[4] },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  stepLabel: { width: 52 },
  stepValue: { flex: 1 },
});
