import { useState } from 'react';
import { describeError } from '@/core/errors';
import { toast, toastError } from '@/ui';
import type { FeatureId } from '../feature';
import { useExchangeState } from '../exchange/state';
import { getFeature } from '../registry';
import { requestSync, stopSync } from '../runner';
import { useSyncSettings, type SyncSettings } from '../settings';
import { FEATURE_COPY } from './copy';

const flag = (id: FeatureId, value: boolean): Partial<SyncSettings> =>
  id === 'calendar' ? { calendar: value } : { contacts: value };

export interface FeatureSwitch {
  enabled: boolean;
  /** Which question is open: the consent before turning on, or the one before turning off. */
  dialog: 'on' | 'off' | null;
  /** The dialog's confirm is working (the permission prompt is up, or the phone is being cleaned). */
  busy: boolean;
  /** The last attempt to turn it on was refused by the system. */
  denied: boolean;
  /** The switch was pressed. Nothing changes until the person confirms. */
  ask: (next: boolean) => void;
  confirm: () => void;
  cancel: () => void;
}

/** The two flows of one sync switch: consent, then permission, then the first sync; or a question, then removal. */
export function useFeatureSwitch(id: FeatureId): FeatureSwitch {
  const enabled = useSyncSettings((state) => state[id]);
  const set = useSyncSettings((state) => state.set);
  const [dialog, setDialog] = useState<'on' | 'off' | null>(null);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const title = FEATURE_COPY[id].title.toLowerCase();

  const turnOn = async (): Promise<void> => {
    const feature = getFeature(id);
    if (!feature) {
      toastError(`Syncing ${title} is not available in this version of the app.`);
      return;
    }
    if (await feature.requestPermission()) {
      // a new try: if the phone still has no On My iPhone account, the run says so again
      useExchangeState.getState().set({ noLocalSource: false });
      set(flag(id, true));
      void requestSync('enabled', [id]);
    } else {
      setDenied(true);
    }
  };

  const turnOff = async (): Promise<void> => {
    set(flag(id, false));
    try {
      // a run in progress must be over before the clear, or it could put items back
      await stopSync();
      await getFeature(id)?.clear();
      toast(`Astral Mail ${title} removed from this phone.`);
    } catch (error) {
      toastError(`Astral Mail ${title} could not be fully removed from this phone. ${describeError(error)}`);
    }
  };

  const confirm = (): void => {
    const action = dialog === 'on' ? turnOn : turnOff;
    setBusy(true);
    void action()
      .catch((error: unknown) => {
        toastError(describeError(error));
      })
      .finally(() => {
        setBusy(false);
        setDialog(null);
      });
  };

  return {
    enabled,
    dialog,
    busy,
    denied,
    ask: (next) => {
      setDenied(false);
      setDialog(next ? 'on' : 'off');
    },
    confirm,
    cancel: () => {
      if (!busy) setDialog(null);
    },
  };
}
