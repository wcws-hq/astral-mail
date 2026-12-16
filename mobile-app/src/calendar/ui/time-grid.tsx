import { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MIN_TARGET, space } from '@/theme/tokens';
import { EmptyState, Skeleton, Text } from '@/ui';
import { dayKey, weekDays } from '../dates';
import type { CalendarEvent } from '../listing';
import { useEventsInRange } from '../queries';
import { visibleRange } from './calendar-model';
import { buildTimeGrid, foldAllDay, scrollMinute, slotAt, type GridBlock, type GridDay } from './grid-model';
import { newEventOn, openEvent } from './navigation';
import type { EventRowModel } from './row-model';
import type { CalendarContext } from './use-calendar-context';
import { usePullRefresh } from './use-pull-refresh';
import { useSwipeStep } from './use-swipe-step';

const NO_EVENTS: CalendarEvent[] = [];
const HOUR_HEIGHT = 56;
const GRID_HEIGHT = HOUR_HEIGHT * 24;
const RAIL_WIDTH = 56;
const MIN_BLOCK = 22;
const LINE_HEIGHT = 18;
/** A fill of the calendar color at about 16 percent, as an 8-digit hex alpha. */
const TINT = '29';
const SKELETON_COLUMNS = 3;

interface TimeGridProps {
  ctx: CalendarContext;
  view: 'week' | 'day';
  date: Date;
  onStep: (direction: -1 | 1) => void;
  onOpenDay: (day: Date) => void;
}

function Block({ block, compact }: { block: GridBlock; compact: boolean }) {
  const { row } = block;
  const height = Math.max((block.height / 100) * GRID_HEIGHT, MIN_BLOCK);
  const lines = Math.max(Math.floor((height - space[1]) / LINE_HEIGHT), 1);
  const showTime = !compact && height >= 40;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      onPress={() => {
        openEvent(row);
      }}
      style={[
        styles.blockSlot,
        { top: `${block.top}%`, height: `${block.height}%`, left: `${block.left}%`, width: `${block.width}%` },
      ]}
      testID={`block-${row.key}`}
    >
      <View style={[styles.block, { backgroundColor: `${row.color}${TINT}`, borderLeftColor: row.color }]}>
        <Text
          variant="label"
          numberOfLines={showTime ? Math.max(lines - 1, 1) : lines}
          style={row.cancelled ? styles.cancelled : undefined}
        >
          {row.title}
        </Text>
        {showTime ? (
          <Text variant="caption" color="text2" numberOfLines={1}>
            {row.time}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function AllDayPill({ row }: { row: EventRowModel }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      onPress={() => {
        openEvent(row);
      }}
      hitSlop={4}
      style={[styles.pill, { backgroundColor: `${row.color}${TINT}`, borderLeftColor: row.color }]}
      testID={`allday-${row.key}`}
    >
      <Text variant="caption" numberOfLines={1}>
        {row.title}
      </Text>
    </Pressable>
  );
}

function DayHeader({ column, onPress }: { column: GridDay; onPress: ((day: Date) => void) | undefined }) {
  const { palette } = useTheme();
  const content = (
    <>
      <Text variant="caption" color={column.isToday ? 'accent' : 'muted'}>
        {column.weekday}
      </Text>
      <View style={[styles.number, column.isToday && { backgroundColor: palette.accent }]}>
        <Text variant="bodyMedium" color={column.isToday ? palette.onAccent : 'text'}>
          {column.number}
        </Text>
      </View>
    </>
  );
  if (!onPress) return <View style={styles.header}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={column.label}
      accessibilityHint="Opens the day"
      onPress={() => {
        onPress(column.day);
      }}
      style={styles.header}
      testID={`header-${column.key}`}
    >
      {content}
    </Pressable>
  );
}

/** The week and the day: hour rail, day headers, an all-day strip and event blocks side by side where they overlap. */
export function TimeGridView({ ctx, view, date, onStep, onOpenDay }: TimeGridProps) {
  const { palette } = useTheme();
  const { settings, fmt, colorOf, today, nowMinute } = ctx;
  const range = useMemo(() => visibleRange(view, date, settings.firstDay), [view, date, settings.firstDay]);
  const query = useEventsInRange(range?.first ?? date, range?.last ?? date, view);
  const events = query.data ?? NO_EVENTS;
  const swipe = useSwipeStep(onStep);
  const { refreshing, onRefresh } = usePullRefresh(query.refetch);
  const compact = view === 'week';

  const days = useMemo(
    () =>
      view === 'day'
        ? [date]
        : weekDays(date, settings.firstDay).filter((day) => settings.weekdays.includes(day.getUTCDay())),
    [view, date, settings.firstDay, settings.weekdays],
  );
  const model = useMemo(
    () => buildTimeGrid({ days, events, today, nowMinute, colorOf, fmt }),
    [days, events, today, nowMinute, colorOf, fmt],
  );

  // Open scrolled to just before the first event; once the person scrolls, leave the grid where they put it.
  const scroll = useRef<ScrollViewInstance>(null);
  const placed = useRef({ key: '', dragged: false });
  const scrollKey = `${view}-${dayKey(date)}`;
  const target = (scrollMinute(model, settings.dayStart) / 60) * HOUR_HEIGHT;
  useEffect(() => {
    if (placed.current.key === scrollKey && placed.current.dragged) return;
    if (placed.current.key !== scrollKey) placed.current = { key: scrollKey, dragged: false };
    scroll.current?.scrollTo({ y: target, animated: false });
  }, [scrollKey, target]);

  const failed = query.isError && query.data === undefined;
  const skeletonTop = (settings.dayStart / 60) * HOUR_HEIGHT;

  return (
    <Animated.View {...swipe.handlers} style={[styles.fill, swipe.style]} testID={`${view}-view`}>
      <View style={[styles.headerRow, { borderBottomColor: palette.border }]}>
        <View style={styles.rail} />
        {model.days.map((column) => (
          <DayHeader key={column.key} column={column} onPress={compact ? onOpenDay : undefined} />
        ))}
      </View>
      {model.hasAllDay ? (
        <View style={[styles.strip, { borderBottomColor: palette.border }]} testID="all-day-strip">
          <View style={styles.stripLabel}>
            <Text variant="caption" color="muted" align="right">
              All day
            </Text>
          </View>
          {model.days.map((column) => {
            const { shown, hidden } = compact ? foldAllDay(column.allDay) : { shown: column.allDay, hidden: 0 };
            return (
              <View key={column.key} style={styles.stripColumn}>
                {shown.map((row) => (
                  <AllDayPill key={row.key} row={row} />
                ))}
                {hidden > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${hidden} more all-day events`}
                    onPress={() => {
                      onOpenDay(column.day);
                    }}
                    hitSlop={4}
                  >
                    <Text variant="caption" color="muted">{`+${hidden} more`}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
      <ScrollView
        ref={scroll}
        onScrollBeginDrag={() => {
          placed.current.dragged = true;
        }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.text2} />}
        contentContainerStyle={styles.scrollContent}
        testID="time-grid"
      >
        {failed ? (
          <EmptyState
            icon="calendar"
            title="Could not load events"
            text="Check your connection and try again."
            actionLabel="Try again"
            onAction={onRefresh}
            testID="calendar-error"
          />
        ) : (
          <View style={styles.grid}>
            <View style={styles.rail}>
              {model.hours.slice(1).map((hour) => (
                <Text
                  key={hour.minutes}
                  variant="caption"
                  color="muted"
                  align="right"
                  numberOfLines={1}
                  style={[styles.hourLabel, { top: (hour.minutes / 60) * HOUR_HEIGHT - 9 }]}
                >
                  {hour.label}
                </Text>
              ))}
            </View>
            <View style={styles.fill}>
              <View style={StyleSheet.absoluteFill} pointerEvents="none">
                {model.hours.map((hour) => (
                  <View
                    key={hour.minutes}
                    style={[
                      styles.hourLine,
                      { top: (hour.minutes / 60) * HOUR_HEIGHT, backgroundColor: palette.border },
                    ]}
                  />
                ))}
              </View>
              <View style={styles.columns}>
                {model.days.map((column, index) => (
                  <View key={column.key} style={[styles.column, { borderLeftColor: palette.borderSoft }]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Add event on ${fmt.dayHeading(column.day)}`}
                      onPress={(event) => {
                        const slot = slotAt(column.day, event.nativeEvent.locationY, GRID_HEIGHT);
                        newEventOn(slot.day, { time: slot.time });
                      }}
                      style={StyleSheet.absoluteFill}
                      testID={`slot-${column.key}`}
                    />
                    {column.blocks.map((block) => (
                      <Block key={block.key} block={block} compact={compact} />
                    ))}
                    {query.isLoading && index < SKELETON_COLUMNS ? (
                      <View style={[styles.skeleton, { top: skeletonTop + HOUR_HEIGHT * (1 + index * 2) }]}>
                        <Skeleton height={HOUR_HEIGHT - space[2]} radius={4} />
                      </View>
                    ) : null}
                    {column.nowPercent !== null ? (
                      <View
                        pointerEvents="none"
                        style={[styles.now, { top: `${column.nowPercent}%`, backgroundColor: palette.accent }]}
                        testID="now-line"
                      >
                        <View style={[styles.nowDot, { backgroundColor: palette.accent }]} />
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            </View>
          </View>
        )}
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerRow: { flexDirection: 'row', borderBottomWidth: HAIRLINE },
  rail: { width: RAIL_WIDTH },
  header: {
    flex: 1,
    minHeight: MIN_TARGET + space[3],
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: space[1],
  },
  number: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  strip: { flexDirection: 'row', borderBottomWidth: HAIRLINE, paddingVertical: space[1] },
  stripLabel: { width: RAIL_WIDTH, paddingRight: space[2], paddingTop: 2 },
  stripColumn: { flex: 1, gap: 2, paddingHorizontal: 1 },
  pill: {
    minHeight: MIN_BLOCK,
    borderLeftWidth: 3,
    borderRadius: 4,
    justifyContent: 'center',
    paddingHorizontal: space[1],
  },
  scrollContent: { flexGrow: 1 },
  grid: { height: GRID_HEIGHT, flexDirection: 'row' },
  hourLabel: { position: 'absolute', left: 0, right: 0, paddingRight: space[2] },
  hourLine: { position: 'absolute', left: 0, right: 0, height: HAIRLINE },
  columns: { flex: 1, flexDirection: 'row' },
  column: { flex: 1, borderLeftWidth: HAIRLINE },
  blockSlot: { position: 'absolute', minHeight: MIN_BLOCK, padding: 1 },
  block: {
    flex: 1,
    overflow: 'hidden',
    borderLeftWidth: 3,
    borderRadius: 4,
    paddingHorizontal: space[1],
    paddingVertical: 2,
  },
  cancelled: { textDecorationLine: 'line-through' },
  skeleton: { position: 'absolute', left: space[1], right: space[1] },
  now: { position: 'absolute', left: 0, right: 0, height: 2, marginTop: -1 },
  nowDot: { position: 'absolute', left: -4, top: -3, width: 8, height: 8, borderRadius: 4 },
});
