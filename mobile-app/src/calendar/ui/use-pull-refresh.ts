/** Pull to refresh for a calendar view: fetch again, and let the sync engine copy changes to the phone's Calendar app. */
import { useCallback, useState } from 'react';
import { requestSync } from '@/sync/runner';

export function usePullRefresh(refetch: () => Promise<unknown>): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void requestSync('pull-to-refresh', ['calendar']);
    void refetch().finally(() => {
      setRefreshing(false);
    });
  }, [refetch]);
  return { refreshing, onRefresh };
}
