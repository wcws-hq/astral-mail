import { Stack } from 'expo-router';
import { useTheme } from '@/theme/provider';

export default function SettingsLayout() {
  const { palette } = useTheme();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.bg } }} />;
}
