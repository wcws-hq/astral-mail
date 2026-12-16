import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { RefreshControl, ScrollView, SectionList, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Chip, EmptyState, SearchBar, Skeleton, Text } from '@/ui';
import type { CalendarEvent } from '../listing';
import { useAgenda } from '../queries';
import { AGENDA_FILTERS } from '../settings';
import { agendaSections, type AgendaSection } from './agenda-model';
import { EventRow } from './event-row';
import { openEvent } from './navigation';
import type { EventRowModel } from './row-model';
import type { CalendarContext } from './use-calendar-context';
import { usePullRefresh } from './use-pull-refresh';

const NO_EVENTS: CalendarEvent[] = [];
const SEARCH_DELAY_MS = 350;

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);
  return debounced;
}

/** Upcoming events by day, over a time range chosen with chips and an optional text search. */
export function AgendaView({ ctx }: { ctx: CalendarContext }) {
  const { palette } = useTheme();
  const { settings, fmt, colorOf, today } = ctx;
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const filter = chosen ?? settings.agendaFilter;
  const search = useDebounced(text.trim(), SEARCH_DELAY_MS);
  const query = useAgenda(filter, search);
  const { refreshing, onRefresh } = usePullRefresh(query.refetch);

  const sections = useMemo(
    () => agendaSections({ events: query.data ?? NO_EVENTS, today, colorOf, fmt }),
    [query.data, today, colorOf, fmt],
  );

  let empty: ReactElement;
  if (query.isLoading) {
    empty = (
      <View style={styles.skeletons} accessible accessibilityRole="progressbar" accessibilityLabel="Loading events">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} height={44} radius={8} />
        ))}
      </View>
    );
  } else if (query.isError) {
    empty = (
      <EmptyState
        icon="calendar"
        title="Could not load events"
        text="Check your connection and try again."
        actionLabel="Try again"
        onAction={onRefresh}
        testID="calendar-error"
      />
    );
  } else if (search !== '') {
    empty = (
      <EmptyState icon="search" title="No matches" text={`Nothing found for "${search}".`} testID="agenda-empty" />
    );
  } else {
    empty = (
      <EmptyState
        icon="calendar"
        title="Nothing coming up"
        text="There are no events in this range."
        testID="agenda-empty"
      />
    );
  }

  return (
    <View style={styles.fill} testID="agenda-view">
      <View style={styles.search}>
        <SearchBar value={text} onChangeText={setText} placeholder="Search events" />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        style={styles.chipScroll}
        accessibilityLabel="Time range"
      >
        {AGENDA_FILTERS.map((item) => (
          <Chip
            key={item.id}
            label={item.label}
            selected={item.id === filter}
            onPress={() => {
              setChosen(item.id);
            }}
          />
        ))}
      </ScrollView>
      <SectionList<EventRowModel, AgendaSection>
        sections={sections}
        keyExtractor={(row) => row.key}
        stickySectionHeadersEnabled
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.text2} />}
        renderSectionHeader={({ section }) => (
          <View style={[styles.sectionHeader, { backgroundColor: palette.bg }]}>
            <Text variant="label" color={section.isToday ? 'accent' : 'muted'} accessibilityRole="header">
              {section.title}
            </Text>
          </View>
        )}
        renderItem={({ item }) => <EventRow row={item} onPress={openEvent} />}
        ListEmptyComponent={empty}
        contentContainerStyle={styles.list}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  search: { paddingHorizontal: space[4], paddingTop: space[2] },
  chipScroll: { flexGrow: 0 },
  chips: { paddingHorizontal: space[4], gap: space[2] },
  sectionHeader: { paddingHorizontal: space[4], paddingTop: space[4], paddingBottom: space[1] },
  list: { paddingBottom: space[10], flexGrow: 1 },
  skeletons: { gap: space[3], paddingHorizontal: space[4], paddingTop: space[4] },
});
