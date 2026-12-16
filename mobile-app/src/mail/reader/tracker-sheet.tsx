import { ScrollView, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Button, Sheet, Text } from '@/ui';
import { trackerDetails, type TrackerRow } from './banners';
import type { ScanResult } from '../trackers';

function Rows({ heading, rows }: { heading: string; rows: TrackerRow[] }) {
  const { palette } = useTheme();
  return (
    <View style={styles.group}>
      <Text variant="label" color="text2" accessibilityRole="header">
        {heading}
      </Text>
      {rows.map((row, index) => (
        <View key={index} style={[styles.row, { borderColor: palette.border }]}>
          <Text variant="bodyMedium">{row.title}</Text>
          <Text variant="caption" color="muted">
            {row.detail}
          </Text>
          {row.state ? (
            <Text variant="caption" color={row.state === 'Loaded' ? 'orange' : 'text2'}>
              {row.state}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

interface TrackerSheetProps {
  visible: boolean;
  scan: ScanResult;
  loaded: boolean;
  onClose: () => void;
}

/** The services behind the tracker notice: what was found, whether it was loaded, and what stays private. */
export function TrackerSheet({ visible, scan, loaded, onClose }: TrackerSheetProps) {
  const details = trackerDetails(scan, loaded);
  return (
    <Sheet visible={visible} onClose={onClose} title="Trackers in this message" testID="tracker-sheet">
      <ScrollView contentContainerStyle={styles.body}>
        {details.pixels.length > 0 ? <Rows heading="Images that report back" rows={details.pixels} /> : null}
        {details.morePixels > 0 ? (
          <Text variant="caption" color="muted">
            and {details.morePixels} more
          </Text>
        ) : null}
        {details.clicks.length > 0 ? <Rows heading="Links that go through a tracker" rows={details.clicks} /> : null}
        {details.params.length > 0 ? (
          <View style={styles.group}>
            <Text variant="label" color="text2" accessibilityRole="header">
              Tracking parameters in links
            </Text>
            <Text color="text2">{details.params.join(', ')}</Text>
          </View>
        ) : null}
        {details.notes.map((note) => (
          <Text key={note} variant="caption" color="muted">
            {note}
          </Text>
        ))}
        <Button label="Close" variant="secondary" onPress={onClose} />
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space[4], paddingBottom: space[4], gap: space[3] },
  group: { gap: space[2] },
  row: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, padding: space[3], gap: 2 },
});
