import { useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '@/auth/session-store';
import { chipTheme } from '@/mail/label-colors';
import { useFolderState } from '@/mail/folder-state';
import { useFolders, useLabels } from '@/mail/queries';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MIN_TARGET, radius, space } from '@/theme/tokens';
import { Divider, Icon, SearchBar, Text } from '@/ui';
import {
  buildDrawer,
  entryAccessibilityLabel,
  isActiveEntry,
  isOpenable,
  type DrawerEntry,
  type DrawerTarget,
} from './drawer-model';

const MAX_WIDTH = 320;
const EDGE = 16;
const OPEN_DISTANCE = 40;
const CLOSE_DISTANCE = 60;
/** Labels listed before "Show more", as the web sidebar does. */
const SIDEBAR_LABELS = 6;
const INDENT = space[4];

export type DrawerDestination = '/scheduled' | '/reminders' | '/settings' | '/calendar' | '/contacts';

/** Places outside mail that the drawer links to, above Settings. */
const APP_LINKS = [
  { label: 'Calendar', icon: 'calendar', destination: '/calendar', testID: 'drawer-calendar' },
  { label: 'Contacts', icon: 'users', destination: '/contacts', testID: 'drawer-contacts' },
] as const;

interface FolderDrawerProps {
  visible: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** The `folder` parameter of the open list: a mailbox id or 'starred'. */
  current: string;
  /** A mailbox id, or 'starred'. */
  onSelectFolder: (id: string) => void;
  onSelectLabel: (labelId: string) => void;
  onNavigate: (destination: DrawerDestination) => void;
}

function Row({
  entry,
  active,
  onPress,
  onToggle,
}: {
  entry: DrawerEntry;
  active: boolean;
  onPress: () => void;
  onToggle: () => void;
}) {
  const { palette } = useTheme();
  return (
    <View style={[styles.rowWrap, { backgroundColor: active ? palette.accentSoft : 'transparent' }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={entryAccessibilityLabel(entry)}
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          styles.fill,
          { paddingLeft: space[4] + entry.depth * INDENT, backgroundColor: pressed ? palette.hover : 'transparent' },
        ]}
        testID={`drawer-${entry.key}`}
      >
        <Icon name={entry.icon} size={20} color={active ? palette.accent : palette.text2} />
        <Text
          variant={active || entry.count !== null ? 'bodyMedium' : 'body'}
          color={active ? 'accent' : 'text'}
          numberOfLines={1}
          style={styles.flex}
        >
          {entry.label}
        </Text>
        {entry.count !== null ? (
          <Text variant="label" color={active ? 'accent' : 'text2'}>
            {entry.count}
          </Text>
        ) : null}
      </Pressable>
      {entry.expandable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${entry.expanded ? 'Collapse' : 'Expand'} ${entry.label}`}
          accessibilityState={{ expanded: entry.expanded }}
          onPress={onToggle}
          style={styles.toggle}
          testID={`drawer-toggle-${entry.key}`}
        >
          <Icon name={entry.expanded ? 'chevron-down' : 'chevron-right'} size={18} color={palette.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

function Heading({ title }: { title: string }) {
  return (
    <Text variant="label" color="muted" accessibilityRole="header" style={styles.heading}>
      {title}
    </Text>
  );
}

/** The folder list that slides in from the left: system folders, the person's folders as a tree, labels, quota, settings. */
export function FolderDrawer({
  visible,
  onOpen,
  onClose,
  current,
  onSelectFolder,
  onSelectLabel,
  onNavigate,
}: FolderDrawerProps) {
  const { palette, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const width = Math.min(MAX_WIDTH, Math.round(windowWidth * 0.85));
  const { roots, quota } = useFolders();
  const labels = useLabels();
  const expanded = useFolderState((state) => state.expanded);
  const toggleFolder = useFolderState((state) => state.toggle);
  const scheduled = useSession((state) => state.session?.scheduledSend === true);
  const address = useSession((state) => state.session?.username ?? '');
  const [filter, setFilter] = useState('');
  const [allLabels, setAllLabels] = useState(false);

  const [progress] = useState(() => new Animated.Value(0));
  const [mounted, setMounted] = useState(visible);
  // The panel stays in the tree while it slides away.
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    const slide = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: reduceMotion ? 0 : visible ? 220 : 180,
      useNativeDriver: true,
    });
    slide.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    if (visible) AccessibilityInfo.announceForAccessibility('Folders');
    return () => {
      slide.stop();
    };
  }, [visible, reduceMotion, progress]);

  useEffect(() => {
    if (!visible) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [visible, onClose]);

  const closePan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dx < -10 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dx < -CLOSE_DISTANCE) onClose();
        },
      }),
    [onClose],
  );
  const edgePan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dx > 10 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dx > OPEN_DISTANCE) onOpen();
        },
      }),
    [onOpen],
  );

  const model = useMemo(
    () => buildDrawer(roots, { scheduled, expanded, filter }),
    [roots, scheduled, expanded, filter],
  );
  const { scheme } = useTheme();

  const choose = (target: DrawerTarget): void => {
    if (target.kind === 'mailbox') onSelectFolder(target.id);
    else if (target.kind === 'starred') onSelectFolder('starred');
    else onNavigate(target.kind === 'scheduled' ? '/scheduled' : '/reminders');
  };
  const onToggle = (entry: DrawerEntry): void => {
    toggleFolder(entry.key);
  };
  const press = (entry: DrawerEntry): void => {
    if (!isOpenable(entry)) onToggle(entry);
    else choose(entry.target);
  };

  const renderEntry = (entry: DrawerEntry) => (
    <Row
      key={entry.key}
      entry={entry}
      active={isActiveEntry(entry, current)}
      onPress={() => {
        press(entry);
      }}
      onToggle={() => {
        onToggle(entry);
      }}
    />
  );

  const shownLabels = allLabels ? labels : labels.slice(0, SIDEBAR_LABELS);
  const filtering = model.matches !== null;

  if (!mounted) {
    if (Platform.OS !== 'android') return null;
    return (
      <View
        {...edgePan.panHandlers}
        style={styles.edge}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID="drawer-edge"
      />
    );
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" accessibilityViewIsModal testID="folder-drawer">
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: palette.scrim, opacity: progress }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close folders"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>
      <Animated.View
        {...closePan.panHandlers}
        accessibilityLabel="Folders"
        onAccessibilityEscape={onClose}
        style={[
          styles.panel,
          {
            width,
            backgroundColor: palette.sidebar,
            borderRightColor: palette.border,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }) }],
          },
        ]}
      >
        <Text variant="title" style={styles.title} accessibilityRole="header">
          Astral Mail
        </Text>
        {model.showFilter ? (
          <View style={styles.filter}>
            <SearchBar value={filter} onChangeText={setFilter} placeholder="Filter folders" />
          </View>
        ) : null}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}>
          {filtering ? (
            <Text variant="caption" color="muted" accessibilityLiveRegion="polite" style={styles.heading}>
              {model.matches === 0
                ? `No folder matches "${filter.trim()}".`
                : `${model.matches} ${model.matches === 1 ? 'folder matches' : 'folders match'}`}
            </Text>
          ) : null}
          {model.system.map(renderEntry)}
          {model.folders.length > 0 ? <Heading title="Folders" /> : null}
          {model.folders.map(renderEntry)}
          {!filtering && labels.length > 0 ? (
            <>
              <Heading title="Labels" />
              {shownLabels.map((label) => {
                const colors = chipTheme(label.color, scheme);
                return (
                  <Pressable
                    key={label.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Label ${label.name}`}
                    accessibilityHint="Shows only messages with this label"
                    onPress={() => {
                      onSelectLabel(label.id);
                    }}
                    style={({ pressed }) => [
                      styles.row,
                      styles.inset,
                      { backgroundColor: pressed ? palette.hover : 'transparent' },
                    ]}
                    testID={`drawer-label-${label.id}`}
                  >
                    <View style={[styles.labelDot, { backgroundColor: colors.dot }]} />
                    <Text numberOfLines={1} style={styles.flex}>
                      {label.name}
                    </Text>
                  </Pressable>
                );
              })}
              {labels.length > SIDEBAR_LABELS ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: allLabels }}
                  accessibilityLabel={
                    allLabels ? 'Show fewer labels' : `Show ${labels.length - SIDEBAR_LABELS} more labels`
                  }
                  onPress={() => {
                    setAllLabels(!allLabels);
                  }}
                  style={[styles.row, styles.inset]}
                >
                  <Text color="accent">{allLabels ? 'Show fewer' : `Show ${labels.length - SIDEBAR_LABELS} more`}</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
        </ScrollView>
        <Divider />
        <View style={styles.footer}>
          {quota ? (
            <View
              style={styles.quota}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel={`Storage: ${quota.label}`}
              accessibilityValue={{ min: 0, max: 100, now: Math.round(quota.percent) }}
            >
              <View style={[styles.track, { backgroundColor: palette.surface3 }]}>
                <View
                  style={[
                    styles.barFill,
                    { width: `${Math.min(100, quota.percent)}%`, backgroundColor: palette.accent },
                  ]}
                />
              </View>
              <Text variant="caption" color="muted">
                {quota.label}
              </Text>
            </View>
          ) : null}
          {APP_LINKS.map((link) => (
            <Pressable
              key={link.destination}
              accessibilityRole="button"
              accessibilityLabel={link.label}
              onPress={() => {
                onNavigate(link.destination);
              }}
              style={({ pressed }) => [
                styles.row,
                styles.inset,
                { backgroundColor: pressed ? palette.hover : 'transparent' },
              ]}
              testID={link.testID}
            >
              <Icon name={link.icon} size={20} color={palette.text2} />
              <Text style={styles.flex}>{link.label}</Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Settings"
            onPress={() => {
              onNavigate('/settings');
            }}
            style={({ pressed }) => [
              styles.row,
              styles.inset,
              { backgroundColor: pressed ? palette.hover : 'transparent' },
            ]}
            testID="drawer-settings"
          >
            <Icon name="settings" size={20} color={palette.text2} />
            <Text style={styles.flex}>Settings</Text>
          </Pressable>
          {address !== '' ? (
            <Text
              variant="caption"
              color="muted"
              numberOfLines={1}
              style={styles.address}
              accessibilityLabel={`Signed in as ${address}`}
            >
              {address}
            </Text>
          ) : null}
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', left: 0, top: 0, bottom: 0, width: EDGE },
  panel: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRightWidth: HAIRLINE },
  title: { paddingHorizontal: space[4], paddingVertical: space[3] },
  filter: { paddingHorizontal: space[3], paddingBottom: space[2] },
  list: { paddingBottom: space[2] },
  rowWrap: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.control, marginHorizontal: space[2] },
  fill: { flex: 1 },
  inset: { marginHorizontal: space[2] },
  row: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    borderRadius: radius.control,
  },
  flex: { flex: 1 },
  toggle: { width: MIN_TARGET, height: MIN_TARGET, alignItems: 'center', justifyContent: 'center' },
  heading: { paddingHorizontal: space[4], paddingTop: space[4], paddingBottom: space[1] },
  labelDot: { width: 10, height: 10, borderRadius: 5 },
  footer: { paddingVertical: space[2] },
  quota: { gap: space[1], paddingHorizontal: space[4], paddingVertical: space[2] },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  barFill: { height: 4, borderRadius: 2 },
  address: { paddingHorizontal: space[4], paddingBottom: space[2] },
});
