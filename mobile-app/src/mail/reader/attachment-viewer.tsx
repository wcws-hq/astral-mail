import { Image } from 'expo-image';
import { Modal, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';
import { IconButton, Text } from '@/ui';
import type { ViewerFile } from './use-attachments';

interface AttachmentViewerProps {
  file: ViewerFile | null;
  onClose: () => void;
  onShare: (file: ViewerFile) => void;
}

/** A picture attachment at full screen. On iOS it can be pinched larger; the share button saves or sends it. */
export function AttachmentViewer({ file, onClose, onShare }: AttachmentViewerProps) {
  const { palette } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  if (!file) return null;
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View
        style={[styles.screen, { backgroundColor: palette.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}
        testID="attachment-viewer"
      >
        <View style={[styles.bar, { borderBottomColor: palette.border }]}>
          <IconButton icon="x" label="Close picture" onPress={onClose} />
          <Text variant="heading" numberOfLines={1} style={styles.title}>
            {file.entry.label}
          </Text>
          <IconButton
            icon="share"
            label="Share or save picture"
            onPress={() => {
              onShare(file);
            }}
          />
        </View>
        <ScrollView
          maximumZoomScale={5}
          minimumZoomScale={1}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scroll}
        >
          <Image
            source={{ uri: file.uri }}
            contentFit="contain"
            accessibilityLabel={file.entry.label}
            style={{ width, height: height - insets.top - insets.bottom - 56 }}
          />
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1],
    paddingHorizontal: space[2],
    borderBottomWidth: HAIRLINE,
  },
  title: { flex: 1, paddingHorizontal: space[2] },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
});
