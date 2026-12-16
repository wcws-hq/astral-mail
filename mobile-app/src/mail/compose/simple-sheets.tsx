/** The small sheets of the composer: who it is from and the message options. */
import { StyleSheet, View } from 'react-native';
import { usePreferences } from '@/settings/preferences';
import { space } from '@/theme/tokens';
import { ListRow, Sheet, Switch, Text, Icon } from '@/ui';
import { useTheme } from '@/theme/provider';
import { PRIORITIES, type Identity } from '../compose-model';

interface IdentitySheetProps {
  visible: boolean;
  identities: Identity[];
  selected: Identity | undefined;
  onSelect: (identity: Identity) => void;
  onClose: () => void;
}

export function IdentitySheet({ visible, identities, selected, onSelect, onClose }: IdentitySheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Send from">
      {identities.map((identity) => (
        <ListRow
          key={identity.full}
          title={identity.fullName || identity.email}
          subtitle={identity.fullName ? identity.email : undefined}
          selected={identity.full === selected?.full}
          right={<Check shown={identity.full === selected?.full} />}
          onPress={() => {
            onSelect(identity);
            onClose();
          }}
        />
      ))}
    </Sheet>
  );
}

function Check({ shown }: { shown: boolean }) {
  const { palette } = useTheme();
  return shown ? <Icon name="check" size={18} color={palette.accent} /> : null;
}

interface OptionsSheetProps {
  visible: boolean;
  priority: number;
  receipt: boolean;
  onPriority: (level: number) => void;
  onReceipt: (value: boolean) => void;
  onClose: () => void;
}

export function OptionsSheet({ visible, priority, receipt, onPriority, onReceipt, onClose }: OptionsSheetProps) {
  const undoSeconds = usePreferences((state) => state.undoSendSeconds);
  return (
    <Sheet visible={visible} onClose={onClose} title="Options">
      <Text variant="label" color="text2" style={styles.heading}>
        Priority
      </Text>
      {PRIORITIES.map((item) => (
        <ListRow
          key={item.level}
          title={item.label}
          selected={item.level === priority}
          right={<Check shown={item.level === priority} />}
          onPress={() => {
            onPriority(item.level);
          }}
        />
      ))}
      <ListRow
        title="Ask for a read receipt"
        subtitle="You are told when the recipient opens the message, if their mail program allows it."
        right={<Switch value={receipt} onValueChange={onReceipt} label="Ask for a read receipt" />}
      />
      <View style={styles.note}>
        <Text variant="caption" color="muted">
          {undoSeconds === 0
            ? 'Undo send is off: messages are sent right away.'
            : `Undo send is on: after you press Send you have ${undoSeconds} seconds to take it back.`}{' '}
          You can change this in Settings.
        </Text>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: space[4], paddingTop: space[2] },
  note: { paddingHorizontal: space[4], paddingVertical: space[2] },
});
