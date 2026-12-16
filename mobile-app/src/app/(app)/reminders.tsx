import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { shortSendTime } from '@/mail/compose-schedule';
import { filterJobs, jobsCounter } from '@/mail/jobs-model';
import {
  REMINDERS_SETTINGS_LINK,
  REMINDER_FILTERS,
  backgroundNotice,
  canDismiss,
  orderedJobs,
  reminderDetail,
  reminderRemoveLabel,
  reminderRow,
  type ReminderJob,
} from '@/mail/reminders-model';
import { snoozeChoices, SNOOZED_FOLDER } from '@/mail/snooze-model';
import { JobCard, JobDetailSheet, JobsPage, SetupNotice } from '@/settings/job-ui';
import { nudgeHref, reminderMessageHref, snoozedFolderHref } from '@/settings/jobs-links';
import { useReminders, useRemoveReminder, useRescheduleReminder, useUnsnooze } from '@/settings/reminders-queries';
import { isFeatureOff } from '@/settings/scheduled-queries';
import { goBack } from '@/settings/settings-ui';
import { useFormatter } from '@/settings/use-formatter';
import { useNow } from '@/settings/use-now';
import { space } from '@/theme/tokens';
import { Dialog, EmptyState, Header, ListRow, Screen, Sheet, toast, toastError } from '@/ui';

const NOUN = { one: 'reminder', many: 'reminders' };
const EMPTY = {
  icon: 'clock' as const,
  title: 'No reminders',
  text: 'Snoozed messages and follow-ups you ask for are listed here.',
};

type Choosing = { job: ReminderJob; title: string } | null;

export default function RemindersScreen() {
  const session = useSession((state) => state.session);
  const serverUrl = useSession((state) => state.serverUrl);
  const query = useReminders();
  const removeReminder = useRemoveReminder();
  const reschedule = useRescheduleReminder();
  const unsnooze = useUnsnooze();
  const now = useNow();
  const { formatter, timeZone } = useFormatter();
  const [filter, setFilter] = useState('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<Choosing>(null);
  const [dismissing, setDismissing] = useState<ReminderJob | null>(null);

  const all = useMemo(() => orderedJobs(query.data?.jobs ?? []), [query.data]);
  const jobs = useMemo(() => filterJobs(all, REMINDER_FILTERS, filter), [all, filter]);
  const busy = removeReminder.isPending || reschedule.isPending || unsnooze.isPending;

  if (isFeatureOff(query.error)) {
    return (
      <Screen testID="reminders-off">
        <Header title="Reminders" onBack={goBack} />
        <EmptyState
          icon="clock"
          title="Reminders are not available"
          text="This server does not keep reminders, so snoozed messages and follow-ups cannot be listed here."
        />
      </Screen>
    );
  }

  const env = { now, formatter, timeZone, background: query.data?.background ?? null };
  const notice = query.data ? backgroundNotice(query.data.background, session?.scheduledSend === true) : null;
  const openWeb =
    serverUrl && notice?.link
      ? () => {
          WebBrowser.openBrowserAsync(`${serverUrl}/${REMINDERS_SETTINGS_LINK}`).catch(() => {
            toastError('The settings page could not be opened.');
          });
        }
      : null;

  const go = (href: string | null, missing: string): void => {
    setOpenId(null);
    if (href) router.push(href);
    else toast(missing);
  };

  const attempt = async (task: () => Promise<unknown>): Promise<boolean> => {
    try {
      await task();
      return true;
    } catch (error) {
      toastError(describeError(error));
      return false;
    }
  };

  const dismiss = async (job: ReminderJob, text: string): Promise<void> => {
    if (await attempt(() => removeReminder.mutateAsync(job))) {
      setOpenId(null);
      setDismissing(null);
      toast(text);
    }
  };

  const handle = (id: string, job: ReminderJob): void => {
    switch (id) {
      case 'open':
        go(reminderMessageHref(job), 'This message cannot be found.');
        break;
      case 'open-folder':
        go(snoozedFolderHref(), '');
        break;
      case 'nudge':
        go(nudgeHref(job), '');
        break;
      case 'change-time':
        setChoosing({ job, title: 'Change time' });
        break;
      case 'snooze-again':
        setChoosing({ job, title: 'Remind me again' });
        break;
      case 'unsnooze':
        void attempt(async () => {
          const moved = await unsnooze.mutateAsync(job);
          setOpenId(null);
          toast(
            moved
              ? 'Back in your inbox'
              : `Open the ${SNOOZED_FOLDER} folder to bring this message back. Its place is not known here.`,
          );
        });
        break;
      case 'try-again':
        void attempt(async () => {
          await reschedule.mutateAsync({ job, at: Date.now() });
          setOpenId(null);
          toast('Trying again');
        });
        break;
      case 'replied':
        void dismiss(job, 'Marked as replied');
        break;
      case 'remove':
        if (job.kind === 'snooze') setDismissing(job);
        else void dismiss(job, job.status === 'waiting' ? 'Reminder cancelled' : 'Dismissed');
        break;
    }
  };

  const pickTime = async (at: number): Promise<void> => {
    const current = choosing;
    if (!current) return;
    if (await attempt(() => reschedule.mutateAsync({ job: current.job, at }))) {
      setChoosing(null);
      setOpenId(null);
      toast(`Reminder set for ${shortSendTime(at, formatter, timeZone)}`);
    }
  };

  const detailJob = all.find((job) => job.id === openId) ?? null;
  const quickOf = (job: ReminderJob) => {
    const row = reminderRow(job, env);
    return row.quick ? { id: row.quick.id, label: row.quick.label } : null;
  };

  return (
    <>
      <JobsPage
        title="Reminders"
        data={jobs}
        keyOf={(job) => job.id}
        counter={jobsCounter({ shown: jobs.length, total: all.length, selected: 0, noun: NOUN })}
        filters={REMINDER_FILTERS}
        filter={filter}
        onFilter={setFilter}
        notice={notice ? <SetupNotice text={notice.text} onOpenWeb={openWeb} /> : null}
        loading={query.isLoading}
        error={query.error}
        refreshing={query.isRefetching}
        onRefresh={() => {
          void query.refetch();
        }}
        empty={EMPTY}
        testID="reminders-screen"
        renderItem={(job) => {
          const row = reminderRow(job, env);
          const quick = quickOf(job);
          return (
            <JobCard
              sender={row.sender}
              subject={row.subject}
              label={row.label}
              tone={row.tone}
              when={shortSendTime(Date.parse(job.dueAt), formatter, timeZone)}
              hint={row.hint}
              accessibilityLabel={row.aria}
              quick={
                quick
                  ? {
                      label: quick.label,
                      busy:
                        (removeReminder.isPending && removeReminder.variables.id === job.id) ||
                        (unsnooze.isPending && unsnooze.variables.id === job.id),
                      onPress: () => {
                        handle(quick.id, job);
                      },
                    }
                  : null
              }
              onOpen={() => {
                setOpenId(job.id);
              }}
              testID={`reminder-${job.id}`}
            />
          );
        }}
      />
      <JobDetailSheet
        detail={detailJob ? reminderDetail(detailJob, env) : null}
        busy={busy}
        onClose={() => {
          setOpenId(null);
        }}
        onAction={(id) => {
          if (detailJob) handle(id, detailJob);
        }}
      />
      <Sheet
        visible={choosing !== null}
        title={choosing?.title}
        onClose={() => {
          setChoosing(null);
        }}
      >
        <View style={styles.times}>
          {snoozeChoices(now, timeZone).map((choice) => (
            <ListRow
              key={choice.id}
              title={choice.label}
              subtitle={shortSendTime(choice.at, formatter, timeZone)}
              disabled={reschedule.isPending}
              onPress={() => {
                void pickTime(choice.at);
              }}
            />
          ))}
        </View>
      </Sheet>
      <Dialog
        visible={dismissing !== null}
        title="Remove this reminder?"
        message={`The message stays in the ${SNOOZED_FOLDER} folder. It will not come back by itself.`}
        confirmLabel={dismissing && canDismiss(dismissing) ? reminderRemoveLabel([dismissing]) : 'Remove'}
        confirmVariant="danger"
        confirmLoading={removeReminder.isPending}
        onConfirm={() => {
          if (dismissing) void dismiss(dismissing, 'Reminder removed');
        }}
        onCancel={() => {
          setDismissing(null);
        }}
        testID="reminders-dialog"
      />
    </>
  );
}

const styles = StyleSheet.create({ times: { paddingBottom: space[4] } });
