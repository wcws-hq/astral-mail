import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { Text } from './text';

/** Muted hues that read on both themes; the same sender always gets the same one. */
const HUES = [
  '#d65f5f',
  '#d98b4a',
  '#c7a03a',
  '#8aa83a',
  '#4fa36b',
  '#3f9d9a',
  '#3d9bc2',
  '#5a85d6',
  '#7a74d6',
  '#a06cc9',
  '#cc6c98',
  '#7d8794',
];

export function initialsOf(name: string, email = ''): string {
  const source = name.trim() !== '' ? name : (email.split('@')[0] ?? '');
  const words = source
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .split(/[ ._-]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0] ?? '')[0] ?? '';
  const last = words.length > 1 ? (Array.from(words[words.length - 1] ?? '')[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function hueFor(key: string): string {
  let hash = 0;
  for (const char of key.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return HUES[hash % HUES.length] ?? '#7d8794';
}

interface AvatarProps {
  name: string;
  email?: string;
  size?: number;
}

export function Avatar({ name, email = '', size = 40 }: AvatarProps) {
  const { palette, scheme } = useTheme();
  const hue = hueFor(email || name);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: scheme === 'dark' ? `${hue}33` : `${hue}29`,
          borderColor: palette.borderSoft,
        },
      ]}
    >
      <Text
        variant="label"
        color={scheme === 'dark' ? '#f2f2f4' : '#171717'}
        maxFontSizeMultiplier={1.2}
        style={{ fontSize: Math.round(size * 0.36), lineHeight: Math.round(size * 0.46) }}
      >
        {initialsOf(name, email)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
