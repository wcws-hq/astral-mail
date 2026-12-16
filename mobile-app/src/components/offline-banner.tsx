import { useConnectivity } from '@/core/connectivity';
import { Banner } from '@/ui/banner';

/** Shown while the server cannot be reached. Reading what is saved still works. */
export function OfflineBanner() {
  const offline = useConnectivity((state) => state.offline);
  if (!offline) return null;
  return (
    <Banner
      icon="alert-triangle"
      tone="warning"
      text="You are offline. Saved mail can be read, and messages you send wait in the outbox."
      testID="offline-banner"
    />
  );
}
