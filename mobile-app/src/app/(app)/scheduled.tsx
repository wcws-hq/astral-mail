import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useMemo, useState } from 'react';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { filterJobs, jobsCounter } from '@/mail/jobs-model';
import { shortSendTime } from '@/mail/compose-schedule';
import {
  SCHEDULED_FILTERS,
  SCHEDULE_SETTINGS_HASH,
  canRemove,
  orderedScheduled,
  scheduleReadiness,
  scheduledDetail,
  scheduledRow,
  type ScheduledJob,
} from '@/mail/scheduled-model';
import { JobCard, JobDetailSheet, JobsPage, SetupNotice } from '@/settings/job-ui';
import { openDraftHref } from '@/settings/jobs-links';
import { isFeatureOff, useRemoveScheduled, useScheduled } from '@/settings/scheduled-queries';
import { goBack } from '@/settings/settings-ui';
import { useFormatter } from '@/settings/use-formatter';
import { useNow } from '@/settings/use-now';
import { Dialog, EmptyState, Header, Screen, toast, toastError } from '@/ui';

const NOUN = { one: 'scheduled message', many: 'scheduled messages' };
const EMPTY = {
  icon: 'clock' as const,
  title: 'Nothing is scheduled',
  text: 'Messages you schedule from the composer wait here until they go out.',
};

type Ask = { kind: 'cancel' | 'open'; job: ScheduledJob } | null;

export default function ScheduledScreen() {
  const session = useSession((state) => state.session);
  const serverUrl = useSession((state) => state.serverUrl);
  const enabled = session?.scheduledSend === true;
  const query = useScheduled(enabled);
  const remove = useRemoveScheduled();
  const now = useNow();
  const { formatter, timeZone } = useFormatter();
  const [filter, setFilter] = useState('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);

  const all = useMemo(() => orderedScheduled(query.data?.jobs ?? []), [query.data]);
  const jobs = useMemo(() => filterJobs(all, SCHEDULED_FILTERS, filter), [all, filter]);

  if (!enabled || isFeatureOff(query.error)) {
    return (
      <Screen testID="scheduled-off">
        <Header title="Scheduled" onBack={goBack} />
        <EmptyState
          icon="clock"
          title="Scheduled sending is turned off"
          text="The administrator of this server has not turned it on."
        />
      </Screen>
    );
  }

  const env = { now, formatter, timeZone };
  const readiness = query.data?.credential
    ? scheduleReadiness(query.data.credential, query.data.autoSetup?.automatic ?? null)
    : null;
  const openWeb = serverUrl
    ? () => {
        WebBrowser.openBrowserAsync(`${serverUrl}/${SCHEDULE_SETTINGS_HASH}`).catch(() => {
          toastError('The settings page could not be opened.');
        });
      }
    : null;

  const removeJob = async (job: ScheduledJob): Promise<boolean> => {
    try {
      await remove.mutateAsync(job.id);
      if (job.status === 'pending') toast('Scheduled send cancelled. The draft is still in Drafts.');
      return true;
    } catch (error) {
      toastError(describeError(error));
      return false;
    }
  };

  const handle = (id: string, job: ScheduledJob): void => {
    if (id === 'remove') {
      if (job.status === 'pending') setAsk({ kind: 'cancel', job });
      else void removeJob(job);
    } else if (id === 'open-draft') {
      if (job.status === 'pending') setAsk({ kind: 'open', job });
      else openDraft(job);
    }
  };

  function openDraft(job: ScheduledJob): void {
    const href = openDraftHref(job);
    setOpenId(null);
    if (href) router.push(href);
  }

  const confirm = async (): Promise<void> => {
    const current = ask;
    if (!current) return;
    if (await removeJob(current.job)) {
      setAsk(null);
      setOpenId(null);
      if (current.kind === 'open') openDraft(current.job);
    }
  };

  const detailJob = jobs.find((job) => job.id === openId) ?? all.find((job) => job.id === openId) ?? null;

  return (
    <>
      <JobsPage
        title="Scheduled"
        data={jobs}
        keyOf={(job) => job.id}
        counter={jobsCounter({ shown: jobs.length, total: all.length, selected: 0, noun: NOUN })}
        filters={SCHEDULED_FILTERS}
        filter={filter}
        onFilter={setFilter}
        notice={readiness && !readiness.ready ? <SetupNotice text={readiness.reason} onOpenWeb={openWeb} /> : null}
        loading={query.isLoading}
        error={query.error}
        refreshing={query.isRefetching}
        onRefresh={() => {
          void query.refetch();
        }}
        empty={EMPTY}
        testID="scheduled-screen"
        renderItem={(job) => {
          const row = scheduledRow(job, env);
          return (
            <JobCard
              sender={row.sender}
              subject={row.subject}
              label={row.label}
              tone={row.tone}
              when={shortSendTime(Date.parse(job.sendAt), formatter, timeZone)}
              hint={row.hint}
              accessibilityLabel={row.aria}
              quick={
                row.quick && canRemove(job)
                  ? {
                      label: row.quick.label,
                      busy: remove.isPending && remove.variables === job.id,
                      onPress: () => {
                        handle('remove', job);
                      },
                    }
                  : null
              }
              onOpen={() => {
                setOpenId(job.id);
              }}
              testID={`scheduled-${job.id}`}
            />
          );
        }}
      />
      <JobDetailSheet
        detail={detailJob ? scheduledDetail(detailJob, env) : null}
        busy={remove.isPending}
        onClose={() => {
          setOpenId(null);
        }}
        onAction={(id) => {
          if (detailJob) handle(id, detailJob);
        }}
      />
      <Dialog
        visible={ask !== null}
        title={ask?.kind === 'open' ? 'Open this draft?' : 'Cancel this scheduled send?'}
        message={
          ask?.kind === 'open'
            ? 'Opening the draft cancels the scheduled send. You can schedule it again when you are done.'
            : 'The message will not be sent. The draft stays in Drafts.'
        }
        confirmLabel={ask?.kind === 'open' ? 'Cancel send and open' : 'Cancel send'}
        cancelLabel="Keep scheduled"
        confirmVariant={ask?.kind === 'open' ? 'primary' : 'danger'}
        confirmLoading={remove.isPending}
        onConfirm={() => {
          void confirm();
        }}
        onCancel={() => {
          setAsk(null);
        }}
        testID="scheduled-dialog"
      />
    </>
  );
}
