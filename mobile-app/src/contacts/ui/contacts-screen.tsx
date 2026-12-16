/** The contacts list: address book chip, search, sectioned list with an A-Z rail, pull to refresh. */
import { FlashList, type FlashListRef, type ViewToken } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { EmptyState, Header, Icon, IconButton, ListRow, Screen, SearchBar, Sheet, Text } from '@/ui';
import { pickBook } from '../books';
import { DEFAULT_SORT, type CardSummary } from '../cards';
import { useBooks, useCardList } from '../queries';
import { BookPicker } from './book-picker';
import { useContactsBook } from './book-store';
import { ContactListSkeleton, ContactRow } from './contact-row';
import { IndexRail } from './index-rail';
import {
  buildLayout,
  countLabel,
  detailParams,
  emptyCopy,
  itemIndexForLetter,
  listStatus,
  type ListItem,
  type ListStatus,
} from './list-model';
import { firstParam } from './route-params';
import { useDebounced } from './use-debounced';

const SEARCH_DELAY_MS = 250;
const NO_BOOK = { name: 'this address book', can: { create: false, edit: false, erase: false } };

/** The current address book, as a pill that opens the list of books. */
function BookChip({ name, onPress }: { name: string; onPress: () => void }) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Address book: ${name}`}
      accessibilityHint="Choose another address book"
      onPress={onPress}
      hitSlop={6}
      style={styles.chipTarget}
      testID="book-chip"
    >
      <View style={[styles.chip, { borderColor: palette.border }]}>
        <Text variant="label" color="text2" numberOfLines={1} style={styles.chipLabel}>
          {name}
        </Text>
        <Icon name="chevron-down" size={14} color={palette.muted} />
      </View>
    </Pressable>
  );
}

export function ContactsScreen() {
  const { palette } = useTheme();
  const params = useLocalSearchParams<{ book?: string | string[] }>();
  const requested = firstParam(params.book);
  const chosenId = useContactsBook((state) => state.bookId);
  const select = useContactsBook((state) => state.select);
  const booksQuery = useBooks();
  const { refetch: refetchBooks } = booksQuery;
  const books = useMemo(() => booksQuery.data ?? [], [booksQuery.data]);
  const book = useMemo(() => pickBook(books, chosenId ?? requested), [books, chosenId, requested]);

  const [search, setSearch] = useState('');
  const [pickingBook, setPickingBook] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [active, setActive] = useState('');
  const [listHeight, setListHeight] = useState(0);
  const listRef = useRef<FlashListRef<ListItem>>(null);

  // A book named by the route (a link from another screen) becomes the chosen one.
  useEffect(() => {
    if (requested) select(requested);
  }, [requested, select]);

  const settled = useDebounced(search, SEARCH_DELAY_MS);
  const list = useCardList(book, settled, DEFAULT_SORT);
  const { refetch } = list;
  const layout = useMemo(() => buildLayout(list.cards, DEFAULT_SORT), [list.cards]);
  const searching = settled.trim() !== '';
  let status: ListStatus;
  if (book) {
    status = listStatus({
      book,
      search: settled,
      count: list.cards.length,
      isLoading: list.isLoading,
      isError: list.isError,
    });
  } else if (booksQuery.isError) status = 'error';
  else status = booksQuery.isLoading ? 'loading' : 'empty';
  const railShown = status === 'ready' && !searching && layout.letters.some((entry) => entry.enabled);

  const open = useCallback((card: CardSummary) => {
    router.push({ pathname: '/contact', params: detailParams(card) });
  }, []);
  const add = useCallback(
    (pathname: '/contact-edit' | '/contact-group-edit') => {
      setAdding(false);
      router.push({ pathname, params: book ? { book: book.id } : {} });
    },
    [book],
  );
  const refresh = useCallback(async () => {
    setPulling(true);
    try {
      await (book ? refetch() : refetchBooks());
    } finally {
      setPulling(false);
    }
    void requestSync('pull-to-refresh', ['contacts']);
  }, [book, refetch, refetchBooks]);

  const jump = useCallback(
    (letter: string) => {
      const index = itemIndexForLetter(layout, letter);
      if (index < 0) return;
      void listRef.current?.scrollToIndex({ index, animated: false });
      setActive(layout.items[index]?.letter ?? letter);
    },
    [layout],
  );
  const onViewable = useCallback(({ viewableItems }: { viewableItems: ViewToken<ListItem>[] }) => {
    const first = viewableItems.find((token) => token.isViewable)?.item;
    if (first) setActive(first.letter);
  }, []);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setListHeight(event.nativeEvent.layout.height);
  }, []);

  const copy = emptyCopy(status, book ?? NO_BOOK, settled);
  let empty: ReactElement;
  if (status === 'loading') empty = <ContactListSkeleton />;
  else if (!book && status === 'empty') {
    empty = (
      <EmptyState
        icon="users"
        title="No address books"
        text="Create one from the address book menu above."
        testID="contacts-no-books"
      />
    );
  } else if (status === 'error') {
    empty = (
      <EmptyState
        icon={copy.icon}
        title={copy.title}
        text={describeError(book ? list.error : booksQuery.error, copy.text)}
        actionLabel="Try again"
        onAction={() => {
          void refresh();
        }}
        testID="contacts-error"
      />
    );
  } else {
    empty = (
      <EmptyState
        icon={copy.icon}
        title={copy.title}
        text={copy.text}
        {...(copy.canAdd
          ? {
              actionLabel: 'Add contact',
              onAction: () => {
                add('/contact-edit');
              },
            }
          : {})}
        testID={`contacts-${status}`}
      />
    );
  }

  return (
    <Screen testID="contacts-screen">
      <Header
        onBack={goBack}
        backLabel="Back to mail"
        right={
          <IconButton
            icon="plus"
            label="Add"
            onPress={() => {
              setAdding(true);
            }}
            disabled={!book}
            testID="add-contact"
          />
        }
      >
        <Text variant="heading" numberOfLines={1} accessibilityRole="header" style={styles.title}>
          Contacts
        </Text>
        <BookChip
          name={book?.name ?? 'Address book'}
          onPress={() => {
            setPickingBook(true);
          }}
        />
      </Header>
      <View style={styles.search}>
        <SearchBar value={search} onChangeText={setSearch} placeholder="Search contacts" testID="contact-search" />
      </View>
      <View style={styles.fill} onLayout={onLayout} testID="contacts-body">
        <FlashList
          ref={listRef}
          data={layout.items}
          keyExtractor={(item) => item.key}
          getItemType={(item) => item.type}
          extraData={railShown}
          stickyHeaderIndices={layout.stickyIndices}
          renderItem={({ item }) =>
            item.type === 'header' ? (
              <View style={[styles.header, { backgroundColor: palette.bg }]}>
                <Text variant="label" color="muted" accessibilityRole="header">
                  {item.letter}
                </Text>
              </View>
            ) : (
              <ContactRow item={item} railInset={railShown} onOpen={open} />
            )
          }
          onViewableItemsChanged={onViewable}
          refreshing={pulling}
          onRefresh={() => {
            void refresh();
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListEmptyComponent={empty}
          ListFooterComponent={
            status === 'ready' ? (
              <Text variant="caption" color="muted" align="center" style={styles.footer} testID="contacts-count">
                {countLabel(list.total, searching)}
              </Text>
            ) : null
          }
          testID="contact-list"
        />
        {railShown ? <IndexRail letters={layout.letters} active={active} height={listHeight} onSelect={jump} /> : null}
      </View>
      <BookPicker
        visible={pickingBook}
        onClose={() => {
          setPickingBook(false);
        }}
        books={books}
        currentId={book?.id}
        onSelect={(id) => {
          setSearch('');
          select(id);
        }}
      />
      {adding ? (
        <Sheet
          visible
          onClose={() => {
            setAdding(false);
          }}
          title="Add"
          testID="add-sheet"
        >
          <ListRow
            title="New contact"
            icon="user"
            onPress={() => {
              add('/contact-edit');
            }}
            testID="add-contact-row"
          />
          <ListRow
            title="New group"
            icon="users"
            onPress={() => {
              add('/contact-group-edit');
            }}
            testID="add-group-row"
          />
        </Sheet>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  title: { flex: 1, paddingHorizontal: space[2] },
  chipTarget: { minHeight: MIN_TARGET, justifyContent: 'center', maxWidth: 160 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1] + 2,
    height: 32,
    paddingHorizontal: space[3],
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipLabel: { flexShrink: 1 },
  search: { paddingHorizontal: space[4], paddingVertical: space[2], gap: space[1] },
  header: { height: 28, justifyContent: 'center', paddingHorizontal: space[4] },
  footer: { paddingVertical: space[6] },
});
