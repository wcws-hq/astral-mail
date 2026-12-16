/** Scheduled messages kept by the server (GET and DELETE /api/scheduled). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { PERSIST, mailKeys } from '@/mail/keys';
import type { AutoSetup, Automatic, Credential, ScheduledJob } from '@/mail/scheduled-model';

export interface ScheduledPayload {
  jobs: ScheduledJob[];
  credential: Credential | null;
  autoSetup: (AutoSetup & { automatic?: Automatic }) | null;
}

interface RawPayload {
  jobs?: unknown;
  credential?: Credential | null;
  autoSetup?: ScheduledPayload['autoSetup'];
}

const ENDPOINT = '/api/scheduled';

export async function fetchScheduled(): Promise<ScheduledPayload> {
  const payload = await getApi().request<RawPayload | null>(ENDPOINT);
  return {
    jobs: Array.isArray(payload?.jobs) ? (payload.jobs as ScheduledJob[]) : [],
    credential: payload?.credential ?? null,
    autoSetup: payload?.autoSetup ?? null,
  };
}

/** The server answers 404 when scheduled sending is not turned on. */
export const isFeatureOff = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

export function useScheduled(enabled: boolean) {
  return useQuery({
    queryKey: mailKeys.scheduled(),
    queryFn: fetchScheduled,
    enabled,
    meta: PERSIST,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

/** Cancels a waiting message or dismisses a finished one. The draft stays in Drafts. */
export function useRemoveScheduled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => getApi().request(`${ENDPOINT}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSettled: () => client.invalidateQueries({ queryKey: mailKeys.scheduled() }),
  });
}
