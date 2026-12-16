/**
 * Schedule send from the composer: whether the server can send in the background, the request that queues a message, and the
 * stepper behind "Pick a date and time". The times themselves come from compose-schedule.ts.
 */
import { useQuery } from '@tanstack/react-query';
import { getApi } from '@/core/runtime';
import { mailKeys } from '../keys';
import { scheduleReadiness, type Automatic, type Credential } from '../scheduled-model';

/** The Scheduled screen: it explains what is missing for background access and opens the page where it is set up. */
export const SCHEDULED_ROUTE = '/scheduled';

const FOLLOW_SETUP_MS = 3_000;

interface ScheduledStatus {
  credential?: Credential | null;
  autoSetup?: { automatic?: Automatic | null } | null;
}

export interface Readiness {
  ready: boolean;
  /** One plain sentence about what is missing, when it is not ready. */
  reason: string;
  /** The server is setting background access up by itself right now. */
  settingUp: boolean;
  /** What the server said about the app password, for the note about the Sent folder. */
  credential: Credential | null;
}

/** Asks the server whether scheduled messages can be sent while the app is closed (GET /api/scheduled). */
export function useScheduleReadiness(enabled: boolean) {
  return useQuery({
    queryKey: [...mailKeys.all, 'schedule-readiness'],
    queryFn: async (): Promise<Readiness> => {
      const status = await getApi().request<ScheduledStatus | null>('/api/scheduled');
      const automatic = status?.autoSetup?.automatic ?? null;
      return {
        ...scheduleReadiness(status?.credential ?? null, automatic),
        settingUp: automatic?.state === 'setting_up',
        credential: status?.credential ?? null,
      };
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    // While the server sets background access up after sign-in, look again soon.
    refetchInterval: (query) => (query.state.data?.settingUp ? FOLLOW_SETUP_MS : false),
  });
}

/** What POST /api/scheduled answers: the stored job. */
export interface ScheduledJobAnswer {
  id: string;
  status: string;
  sendAt: string;
}

/** Queues a message (the body comes from compose-schedule.ts scheduleRequest). */
export function createScheduled(body: unknown): Promise<ScheduledJobAnswer> {
  return getApi().request<ScheduledJobAnswer>('/api/scheduled', { method: 'POST', json: body });
}

/** A wall-clock date and time, as the stepper shows them: nothing here knows a time zone. */
export interface WallTime {
  date: string;
  time: string;
}

export type StepUnit = 'day' | 'hour' | 'minute';

export const MINUTE_STEP = 5;

/** The wall-clock time moved by one step. Minutes move in steps of five and carry into hours and days. */
export function stepWallTime(value: WallTime, unit: StepUnit, direction: 1 | -1): WallTime {
  const [year = 0, month = 1, day = 1] = value.date.split('-').map(Number);
  const [hour = 0, minute = 0] = value.time.split(':').map(Number);
  const minutes = { day: 1440, hour: 60, minute: MINUTE_STEP }[unit] * direction;
  const moved = new Date(Date.UTC(year, month - 1, day, hour, minute) + minutes * 60_000);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return {
    date: `${pad(moved.getUTCFullYear(), 4)}-${pad(moved.getUTCMonth() + 1)}-${pad(moved.getUTCDate())}`,
    time: `${pad(moved.getUTCHours())}:${pad(moved.getUTCMinutes())}`,
  };
}
