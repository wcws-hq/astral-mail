import { Inter_400Regular, Inter_500Medium, useFonts } from '@expo-google-fonts/inter';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useSession } from '@/auth/session-store';
import { PrivacyGate } from '@/components/privacy-gate';
import { startConnectivity } from '@/core/connectivity';
import { persistOptions, queryClient } from '@/core/query';
import '@/sync/lifecycle';
import { ThemeProvider, useTheme } from '@/theme/provider';
import { ToastHost } from '@/ui';

void SplashScreen.preventAutoHideAsync();

function Navigation() {
  const { palette, scheme } = useTheme();
  const status = useSession((state) => state.status);
  const choosingServer = useSession((state) => state.choosingServer);
  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.bg }, animation: 'default' }}
      >
        <Stack.Protected guard={status === 'signed-out' && !choosingServer}>
          <Stack.Screen name="sign-in" />
        </Stack.Protected>
        <Stack.Protected guard={status === 'needs-server' || (status === 'signed-out' && choosingServer)}>
          <Stack.Screen name="server" />
        </Stack.Protected>
        <Stack.Protected guard={status === 'signed-in'}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
      </Stack>
      <ToastHost />
      <PrivacyGate />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium });
  const status = useSession((state) => state.status);

  useEffect(() => {
    void useSession.getState().boot();
    return startConnectivity(() => useSession.getState().serverUrl);
  }, []);

  useEffect(() => {
    if (fontsLoaded && status !== 'booting') void SplashScreen.hideAsync();
  }, [fontsLoaded, status]);

  if (!fontsLoaded || status === 'booting') return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
            <Navigation />
          </PersistQueryClientProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
