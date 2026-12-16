/** The calendar: header with the period, the view switcher, and the month, week, day or agenda below it. */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Header, IconButton, Screen, SegmentedControl, Text } from '@/ui';
import { VIEWS, VIEW_LABELS, parseCalendarParams, type CalendarView } from '../route';
import { AgendaView } from './agenda-view';
import { periodDate, periodTitle, stepLabel, stepState, type CalendarState } from './calendar-model';
import { MonthView } from './month-view';
import { firstParam, newEventOn } from './navigation';
import { TimeGridView } from './time-grid';
import { useCalendarContext } from './use-calendar-context';
import { useLastView } from './view-memory';

const VIEW_OPTIONS = VIEWS.map((view) => ({ value: view, label: VIEW_LABELS[view] }));

function leaveToMail(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function CalendarScreen() {
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ view?: string | string[]; date?: string | string[] }>();
  const ctx = useCalendarContext();
  const { settings, fmt, today } = ctx;
  const [state, setState] = useState<CalendarState>(() => {
    const parsed = parseCalendarParams(
      firstParam(params.view) ?? useLastView.getState().view,
      firstParam(params.date),
      today,
    );
    return { view: parsed.view, selected: parsed.date };
  });
  const { view } = state;
  useEffect(() => {
    useLastView.setState({ view });
  }, [view]);

  const date = useMemo(() => periodDate(state, settings.firstDay), [state, settings.firstDay]);
  const step = useCallback((direction: -1 | 1) => {
    setState((current) => stepState(current, direction));
  }, []);
  const select = useCallback((day: Date) => {
    setState((current) => ({ ...current, selected: day }));
  }, []);
  const openDay = useCallback((day: Date) => {
    setState({ view: 'day', selected: day });
  }, []);
  const changeView = useCallback((next: CalendarView) => {
    setState((current) => ({ ...current, view: next }));
  }, []);

  return (
    <Screen testID="calendar-screen">
      <Header
        onBack={leaveToMail}
        backLabel="Back to mail"
        right={
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Today"
              accessibilityHint="Goes to today"
              onPress={() => {
                select(today);
              }}
              style={styles.today}
              testID="calendar-today"
            >
              <Text variant="bodyMedium" color="accent">
                Today
              </Text>
            </Pressable>
            <IconButton
              icon="list"
              label="Calendars"
              onPress={() => {
                router.push('/calendars');
              }}
              testID="calendar-calendars"
            />
            <IconButton
              icon="plus"
              label="New event"
              onPress={() => {
                newEventOn(state.selected);
              }}
              testID="calendar-new"
            />
          </>
        }
      >
        <Text
          variant="heading"
          numberOfLines={1}
          accessibilityRole="header"
          accessibilityLiveRegion="polite"
          style={styles.title}
        >
          {periodTitle(view, date, fmt)}
        </Text>
      </Header>
      <View style={styles.bar}>
        {view === 'agenda' ? null : (
          <IconButton
            icon="chevron-left"
            label={stepLabel(view, -1)}
            onPress={() => {
              step(-1);
            }}
            testID="calendar-previous"
          />
        )}
        <View style={styles.segments}>
          <SegmentedControl options={VIEW_OPTIONS} value={view} onChange={changeView} label="Calendar view" />
        </View>
        {view === 'agenda' ? null : (
          <IconButton
            icon="chevron-right"
            label={stepLabel(view, 1)}
            onPress={() => {
              step(1);
            }}
            testID="calendar-next"
          />
        )}
      </View>
      <View style={[styles.body, { backgroundColor: palette.bg }]}>
        {view === 'month' ? <MonthView ctx={ctx} state={state} onSelect={select} onStep={step} /> : null}
        {view === 'week' || view === 'day' ? (
          <TimeGridView ctx={ctx} view={view} date={date} onStep={step} onOpenDay={openDay} />
        ) : null}
        {view === 'agenda' ? <AgendaView ctx={ctx} /> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1, paddingHorizontal: space[2] },
  today: {
    minHeight: MIN_TARGET,
    minWidth: MIN_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[2],
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space[2],
    paddingVertical: space[1],
    gap: space[1],
  },
  segments: { flex: 1 },
  body: { flex: 1 },
});
