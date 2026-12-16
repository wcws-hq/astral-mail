import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { Avatar, Icon } from '@/ui';
import { photoSource } from '../api';

interface ContactAvatarProps {
  name: string;
  email?: string;
  size: number;
  /** The card whose photo to show; initials are shown while it loads, when it fails, and when there is none. */
  photo?: { bookId: string; id: string } | undefined;
}

/** A contact's photo, or their initials on a color that is the same for the same person every time. */
export function ContactAvatar({ name, email, size, photo }: ContactAvatarProps) {
  const [failed, setFailed] = useState(false);
  if (!photo || failed) return <Avatar name={name} email={email ?? ''} size={size} />;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden' }}
    >
      <Avatar name={name} email={email ?? ''} size={size} />
      <Image
        source={photoSource(photo.bookId, photo.id)}
        style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
        onError={() => {
          setFailed(true);
        }}
        resizeMode="cover"
      />
    </View>
  );
}

/** The round mark for a group of people. */
export function GroupAvatar({ size }: { size: number }) {
  const { palette } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.group,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: palette.surface2,
          borderColor: palette.border,
        },
      ]}
    >
      <Icon name="users" size={Math.round(size * 0.42)} color={palette.text2} />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
