/** Search: a field with focus, the place and the part of the message to look in, and the results as message rows. */
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { Button, EmptyState, Header, ListRow, Screen, SearchBar, Text } from '@/ui';
import { useMessageList, type ListFilters, type MessageList } from '../message-list';
import { MIN_SEARCH_LENGTH, SEARCH_SCOPES, defaultScope } from '../query';
import { useFolders } from '../queries';
import { useAllFoldersList } from './all-folders-list';
import { FilterChips } from './filter-chips';
import { NO_RESULTS, resolveList, searchableFolders } from './list-model';
import { MessageListPane } from './message-pane';
import { addRecent, clearRecent, loadRecent, saveRecent } from './recent-searches';
import { useThreadCollapse } from './use-thread-collapse';

export const SEARCH_DELAY_MS = 400;

type Place = 'folder' | 'starred' | 'all';

/** What the list shows before there is anything to search for. */
const IDLE: MessageList = {
  rows: [],
  total: 0,
  unseenCount: null,
  threaded: false,
  isLoading: false,
  isError: false,
  error: null,
  isRefreshing: false,
  hasMore: false,
  loadMore: () => undefined,
  refresh: () => Promise.resolve(),
};

/** The text after it has stopped changing for `delay` milliseconds. */
function useDebounced(value: string, delay: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delay]);
  return settled;
}

export function SearchScreen() {
  const params = useLocalSearchParams<{ folder?: string | string[] }>();
  const { roots, trees, byId } = useFolders();
  const requested = Array.isArray(params.folder) ? params.folder[0] : params.folder;
  const opened = useMemo(
    () => resolveList(requested === 'all' ? undefined : requested, trees, byId),
    [requested, trees, byId],
  );
  const homePlace: Place = requested === 'all' ? 'all' : requested === 'starred' ? 'starred' : 'folder';

  const [text, setText] = useState('');
  const [place, setPlace] = useState<Place>(homePlace);
  const [scope, setScope] = useState(defaultScope(opened.type));
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const threads = useThreadCollapse();

  const settled = useDebounced(text, SEARCH_DELAY_MS);
  // Short text ends the search at once; longer text waits until typing has paused.
  const active = settled.trim().length >= MIN_SEARCH_LENGTH && text.trim().length >= MIN_SEARCH_LENGTH;
  const filters = useMemo<ListFilters>(() => ({ text: settled, scope, chip: 'all', labels: [] }), [settled, scope]);

  const placeTarget = useMemo(() => {
    if (!active || place === 'all') return null;
    if (place === 'starred') return resolveList('starred', trees, byId).target;
    return opened.target;
  }, [active, place, trees, byId, opened.target]);
  const everywhere = useMemo(
    () => (active && place === 'all' ? searchableFolders(roots) : null),
    [active, place, roots],
  );
  const single = useMessageList(placeTarget, filters, {});
  const all = useAllFoldersList(everywhere, filters);
  const list = place === 'all' ? all : single;
  // The folder to search in is not known yet (the folder list is still loading): that is waiting, not "nothing found".
  const waiting = active && place !== 'all' && placeTarget === null;
  const shown = useMemo<MessageList>(
    () => (!active ? IDLE : waiting ? { ...IDLE, isLoading: true } : list),
    [active, waiting, list],
  );

  const remember = (query: string): void => {
    const next = addRecent(loadRecent(), query);
    saveRecent(next);
    setRecent(next);
  };
  const change = (next: string): void => {
    setText(next);
    // Back to nothing to search for: the list of recent searches may have grown while the results were shown.
    if (next.trim().length < MIN_SEARCH_LENGTH) setRecent(loadRecent());
  };
  const found = active && list.rows.length > 0;
  useEffect(() => {
    if (found) saveRecent(addRecent(loadRecent(), settled));
  }, [found, settled]);

  const places = [
    ...(homePlace === 'folder' && opened.title !== '' ? [{ id: 'folder' as const, label: `In ${opened.title}` }] : []),
    { id: 'starred' as const, label: 'Starred' },
    { id: 'all' as const, label: 'All mail' },
  ];
  const chips = (
    <View style={styles.chips}>
      <FilterChips chips={places} value={place} onChange={setPlace} label="Where to search" />
      <FilterChips chips={SEARCH_SCOPES} value={scope} onChange={setScope} label="What to search in" />
    </View>
  );
  const header = (
    <Header
      onBack={() => {
        router.back();
      }}
      backLabel="Back to mail"
    >
      <SearchBar
        value={text}
        onChangeText={change}
        onSubmit={() => {
          remember(text);
        }}
        autoFocus
        placeholder="Search mail"
        style={styles.field}
        testID="search-input"
      />
    </Header>
  );

  const idleBody =
    recent.length > 0 ? (
      <View style={styles.recent}>
        <View style={styles.recentHead}>
          <Text variant="label" color="muted" accessibilityRole="header">
            Recent searches
          </Text>
          <Button
            label="Clear"
            variant="ghost"
            onPress={() => {
              clearRecent();
              setRecent([]);
            }}
            accessibilityHint="Removes the list of recent searches"
          />
        </View>
        {recent.map((entry) => (
          <ListRow
            key={entry}
            icon="clock"
            title={entry}
            onPress={() => {
              change(entry);
            }}
            accessibilityHint="Searches for this again"
          />
        ))}
      </View>
    ) : (
      <EmptyState
        icon="search"
        title="Search your mail"
        text={`Type at least ${MIN_SEARCH_LENGTH} letters. Pick above where to look and what to match.`}
        testID="search-hint"
      />
    );

  return (
    <Screen testID="search-screen">
      <MessageListPane
        list={shown}
        scope={`search|${place}|${scope}|${settled}`}
        threads={threads}
        header={header}
        below={chips}
        empty={
          active ? (
            <EmptyState icon={NO_RESULTS.icon} title={NO_RESULTS.title} text={NO_RESULTS.text} testID="search-empty" />
          ) : (
            idleBody
          )
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  field: { flex: 1 },
  chips: { paddingVertical: space[1] },
  recent: { paddingTop: space[2] },
  recentHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: space[4],
    paddingRight: space[2],
  },
});
