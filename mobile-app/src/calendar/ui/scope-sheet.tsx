import { View } from 'react-native';
import { ListRow, Sheet } from '@/ui';

/** Which part of a repeating event an edit or a delete is for. SOGo takes the occurrence id for one event and none for the series. */
export type Scope = 'this' | 'all';

interface ScopeSheetProps {
  visible: boolean;
  title: string;
  onPick: (scope: Scope) => void;
  onClose: () => void;
}

export function ScopeSheet({ visible, title, onPick, onClose }: ScopeSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID="scope-sheet">
      <View>
        <ListRow
          title="Only this event"
          onPress={() => {
            onPick('this');
          }}
        />
        <ListRow
          title="All events in the series"
          onPress={() => {
            onPick('all');
          }}
        />
      </View>
    </Sheet>
  );
}
