import { ScrollView } from 'react-native';
import { useTheme } from '@/theme/provider';
import { Icon, ListRow, Sheet } from '@/ui';

export interface Option {
  key: string;
  label: string;
  detail?: string;
}

interface OptionSheetProps {
  visible: boolean;
  title: string;
  options: Option[];
  /** The option that is current: it gets a check. */
  selectedKey?: string;
  onChoose: (key: string) => void;
  onClose: () => void;
  testID?: string;
}

/** A sheet that asks which one: a number to call, a type of phone, an address book. */
export function OptionSheet({ visible, title, options, selectedKey, onChoose, onClose, testID }: OptionSheetProps) {
  const { palette } = useTheme();
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID={testID}>
      <ScrollView>
        {options.map((option) => (
          <ListRow
            key={option.key}
            title={option.label}
            {...(option.detail ? { subtitle: option.detail } : {})}
            selected={option.key === selectedKey}
            right={option.key === selectedKey ? <Icon name="check" size={20} color={palette.accent} /> : undefined}
            onPress={() => {
              onChoose(option.key);
            }}
            testID={`option-${option.key}`}
          />
        ))}
      </ScrollView>
    </Sheet>
  );
}
