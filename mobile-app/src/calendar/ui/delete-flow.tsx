import { useState } from 'react';
import { describeError } from '@/core/errors';
import { requestSync } from '@/sync/runner';
import { Dialog, toast, toastError } from '@/ui';
import { useDeleteEvent } from '../queries';
import { ScopeSheet, type Scope } from './scope-sheet';

export interface DeleteTarget {
  pid: string;
  id: string;
  occurrenceId: string;
  title: string;
  /** The event repeats or is one occurrence of a series. */
  repeating: boolean;
  /** One occurrence can be told apart from the series. */
  canScope: boolean;
}

interface DeleteFlowProps {
  /** Null while nothing is being deleted. */
  target: DeleteTarget | null;
  onClose: () => void;
  onDeleted: () => void;
}

/**
 * Deleting an event: a repeating one first asks which part (this event or the series), then every delete is confirmed
 * with a dialog that names the event.
 */
export function DeleteFlow({ target, onClose, onDeleted }: DeleteFlowProps) {
  const [scope, setScope] = useState<Scope | null>(null);
  const remove = useDeleteEvent();

  const close = (): void => {
    setScope(null);
    onClose();
  };
  const confirm = (): void => {
    if (!target) return;
    remove.mutate(
      { pid: target.pid, id: target.id, occurrenceId: scope === 'this' ? target.occurrenceId : null },
      {
        onSuccess: () => {
          toast('Event deleted');
          void requestSync('app-edit', ['calendar']);
          close();
          onDeleted();
        },
        onError: (error) => {
          toastError(describeError(error, 'The event could not be deleted. Try again.'));
        },
      },
    );
  };

  const asking = target !== null && target.canScope && scope === null;
  let message = 'This cannot be undone.';
  if (target?.repeating && scope === 'this') message = 'Only this event is removed. The rest of the series stays.';
  else if (target?.repeating) message = 'Every event in the series is removed. This cannot be undone.';

  return (
    <>
      <ScopeSheet visible={asking} title="Delete repeating event" onPick={setScope} onClose={close} />
      <Dialog
        visible={target !== null && !asking}
        title={`Delete ${target?.title ?? 'event'}?`}
        message={message}
        confirmLabel="Delete event"
        confirmVariant="danger"
        onConfirm={confirm}
        onCancel={close}
        confirmLoading={remove.isPending}
        testID="delete-dialog"
      />
    </>
  );
}
