import { Stack, router } from 'expo-router';
import { useEffect } from 'react';
import { useSession } from '@/auth/session-store';
import { startOutbox } from '@/mail/compose/outbox';
import { SyncHost } from '@/sync/host';
import { useTheme } from '@/theme/provider';

/** Everything behind sign-in. The mail screen is the home; the rest opens over it. */
export default function AppLayout() {
  const { palette } = useTheme();
  const offerPending = useSession((state) => state.offerPending);

  // Messages waiting in the outbox are retried as soon as the connection is back.
  useEffect(() => {
    startOutbox();
  }, []);

  // Right after a password sign-in, offer the easier ways to come back (passkey first).
  useEffect(() => {
    if (offerPending) router.push('/make-easier');
  }, [offerPending]);

  return (
    <>
      <SyncHost />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.bg } }}>
        <Stack.Screen name="compose" options={{ presentation: 'modal' }} />
        <Stack.Screen name="make-easier" options={{ presentation: 'modal' }} />
        <Stack.Screen name="calendar-edit" options={{ presentation: 'modal' }} />
        <Stack.Screen name="contact-edit" options={{ presentation: 'modal' }} />
        <Stack.Screen name="contact-group-edit" options={{ presentation: 'modal' }} />
      </Stack>
    </>
  );
}
