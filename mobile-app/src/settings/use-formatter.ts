import { useMemo } from 'react';
import { effectiveTimeZone } from '@/mail/compose-schedule';
import { makeFormatter, type Formatter } from '@/mail/format';
import { useSogoPreferences } from '@/mail/queries';

/** The date and time formats and the time zone from the person's mail preferences (the phone's own when none is set). */
export function useFormatter(): { formatter: Formatter; timeZone: string } {
  const { data } = useSogoPreferences();
  return useMemo(() => {
    const formatter = makeFormatter(data?.defaults ?? {});
    return { formatter, timeZone: effectiveTimeZone(formatter.timeZone) };
  }, [data]);
}
