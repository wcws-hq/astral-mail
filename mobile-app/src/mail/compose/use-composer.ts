/**
 * The state and the actions of an open composer: the fields, the attachments, autosave, send with undo, the offline outbox,
 * schedule send and discard. The screen (app/(app)/compose.tsx) only draws it and asks the questions that need a dialog.
 */
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSession } from '@/auth/session-store';
import { useConnectivity, isOffline } from '@/core/connectivity';
import { describeError, isOfflineError } from '@/core/errors';
import { queryClient } from '@/core/query';
import { usePreferences } from '@/settings/preferences';
import { toast, toastError } from '@/ui';
import { deleteMessages, discardDraft, removeDraftAttachment, saveDraft, startNewDraft, type DraftRef } from '../api';
import { fingerprint, savePayload, validateForSend, type ComposeModel, type Identity } from '../compose-model';
import { scheduleRequest } from '../compose-schedule';
import { mailKeys } from '../keys';
import {
  isUploading,
  newItem,
  removeItem,
  setDone,
  setFailed,
  setProgress,
  setRetrying,
  sizeProblem,
  storedOf,
  type AttachmentItem,
  type PickedFile,
} from './attachments';
import { switchIdentity } from './identity';
import { asDraftRef, type OpenedDraft } from './open-draft';
import { useOutbox } from './outbox';
import type { ComposeMode } from './route';
import { draftHref, folderHref } from './route';
import { createScheduled, type ScheduledJobAnswer } from './schedule';
import { describeSendError, sendChecked } from './send';
import { holdSend } from './undo-send';
import { uploadDraftAttachment, type Upload } from './upload';

const AUTOSAVE_MS = 2000;
const RETRY_MS = 5000;

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** What Send needs the screen to ask, or how it ended. */
export type SendOutcome =
  | { type: 'held' }
  | { type: 'sent' }
  | { type: 'queued' }
  | { type: 'stay' }
  | { type: 'confirm-subject' }
  | { type: 'confirm-attachments' };

export interface SendOptions {
  /** The person agreed to send without a subject. */
  subjectConfirmed?: boolean;
  /** The person agreed to leave the attachments out of a message that waits for a connection. */
  withoutAttachments?: boolean;
}

export type RecipientField = 'to' | 'cc' | 'bcc';

interface ComposerOptions {
  opened: OpenedDraft;
  mode: ComposeMode;
  outboxId?: string | undefined;
  defaults: Record<string, unknown>;
  /** Commits text still typed in the recipient fields. False when some of it is not an address. */
  commitPending: () => boolean;
}

export function useComposer({ opened, mode, outboxId, defaults, commitPending }: ComposerOptions) {
  const [model, setModel] = useState<ComposeModel>(opened.model);
  const modelRef = useRef(opened.model);
  const [attachments, setAttachmentsState] = useState<AttachmentItem[]>(opened.attachments);
  const attachmentsRef = useRef(opened.attachments);
  const [identity, setIdentity] = useState<Identity | undefined>(opened.identity);
  const identityRef = useRef(opened.identity);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [savedOnce, setSavedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const offline = useConnectivity((state) => state.offline);
  const maxUploadBytes = useSession((state) => state.session?.maxUploadBytes ?? 0);

  const draftRef = useRef<DraftRef | null>(opened.draft);
  const savedUidRef = useRef<number | null>(null);
  const initialPrint = opened.unsaved ? '' : fingerprint(opened.model);
  const savedPrint = useRef(initialPrint);
  const [saved, setSaved] = useState(initialPrint);
  const inflight = useRef<Promise<unknown> | null>(null);
  const ensuring = useRef<Promise<DraftRef> | null>(null);
  const closed = useRef(false);
  const released = useRef(outboxId === undefined);
  const uploads = useRef(new Map<string, Upload>());

  const print = fingerprint(model);
  const dirty = print !== saved;
  const uploading = isUploading(attachments);

  const update = useCallback((patch: Partial<ComposeModel>): void => {
    modelRef.current = { ...modelRef.current, ...patch };
    setModel(modelRef.current);
  }, []);

  const commitAttachments = useCallback(
    (next: AttachmentItem[]): void => {
      attachmentsRef.current = next;
      setAttachmentsState(next);
      update({ attachments: storedOf(next) });
    },
    [update],
  );

  /** The outbox item this composer took over leaves the outbox once its content is safe somewhere else. */
  const release = useCallback((): void => {
    if (released.current || outboxId === undefined) return;
    released.current = true;
    useOutbox.getState().remove(outboxId);
  }, [outboxId]);

  /** The server draft, made now when the message was opened without a connection. */
  const ensureDraft = useCallback(async (): Promise<DraftRef> => {
    if (draftRef.current) return draftRef.current;
    ensuring.current ??= startNewDraft('0').then((started) => {
      if (!started) throw new Error('The server did not start a draft.');
      draftRef.current = asDraftRef(started);
      return draftRef.current;
    });
    try {
      return await ensuring.current;
    } finally {
      ensuring.current = null;
    }
  }, []);

  /** Saves the draft on the server. Throws when that fails. */
  const persist = useCallback(
    async (force = false): Promise<void> => {
      while (inflight.current) await inflight.current.catch(() => undefined);
      if (!force && fingerprint(modelRef.current) === savedPrint.current && draftRef.current) return;
      const run = (async (): Promise<void> => {
        setStatus('saving');
        try {
          const draft = await ensureDraft();
          const snapshot = modelRef.current;
          const answer = (await saveDraft(draft, savePayload(snapshot))) as { uid?: string | number } | null;
          if (answer?.uid !== undefined) savedUidRef.current = Number(answer.uid);
          savedPrint.current = fingerprint(snapshot);
          setSaved(savedPrint.current);
          setSavedOnce(true);
          setStatus('saved');
          release();
        } catch (failure) {
          setStatus('error');
          throw failure;
        }
      })();
      inflight.current = run;
      try {
        await run;
      } finally {
        inflight.current = null;
      }
    },
    [ensureDraft, release],
  );

  /** A save the person asked for: tells them when it fails. */
  const save = useCallback(async (): Promise<boolean> => {
    try {
      await persist();
      return true;
    } catch (failure) {
      toastError(describeError(failure, 'The draft could not be saved.'));
      return false;
    }
  }, [persist]);

  // Autosave: two seconds after the last change, and again after a failure once the connection is back.
  useEffect(() => {
    if (closed.current || print === saved || offline) return undefined;
    const timer = setTimeout(() => {
      persist().catch(() => undefined);
    }, AUTOSAVE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [print, saved, offline, retryTick, persist]);

  useEffect(() => {
    if (status !== 'error' || offline) return undefined;
    const timer = setTimeout(() => {
      setRetryTick((value) => value + 1);
    }, RETRY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [status, offline]);

  // Save when the app goes to the background, and when the composer is left some other way than its own buttons.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && !closed.current && !isOffline()) persist().catch(() => undefined);
    });
    return () => {
      subscription.remove();
    };
  }, [persist]);

  useEffect(
    () => () => {
      if (closed.current || fingerprint(modelRef.current) === savedPrint.current) return;
      persist().then(
        () => {
          toast('Draft saved');
        },
        () => {
          toastError('The draft could not be saved. It was kept on this device only until you reopen it.');
        },
      );
    },
    [persist],
  );

  const setRecipients = useCallback(
    (field: RecipientField, list: string[]): void => {
      update({ [field]: list });
    },
    [update],
  );

  const chooseIdentity = useCallback(
    (next: Identity): void => {
      const switched = switchIdentity({
        text: modelRef.current.text,
        current: identityRef.current,
        next,
        kind: mode,
        defaults,
        simplified: opened.simplified,
      });
      identityRef.current = next;
      setIdentity(next);
      update({ from: switched.from, replyTo: switched.replyTo, text: switched.text });
    },
    [defaults, mode, opened.simplified, update],
  );

  // --- attachments ---

  const runUpload = useCallback(
    async (id: string, file: PickedFile): Promise<void> => {
      try {
        const draft = await ensureDraft();
        const upload = uploadDraftAttachment(draft, file, (fraction) => {
          commitAttachments(setProgress(attachmentsRef.current, id, fraction));
        });
        uploads.current.set(id, upload);
        const answer = await upload.promise;
        if (answer.uid !== undefined) savedUidRef.current = Number(answer.uid);
        commitAttachments(setDone(attachmentsRef.current, id, answer.lastAttachmentAttrs?.[0]));
      } catch (failure) {
        // A removed attachment was cancelled on purpose: nothing to report.
        if (!attachmentsRef.current.some((item) => item.id === id)) return;
        commitAttachments(
          setFailed(attachmentsRef.current, id, describeError(failure, 'The file could not be uploaded.')),
        );
      } finally {
        uploads.current.delete(id);
      }
    },
    [commitAttachments, ensureDraft],
  );

  const addFiles = useCallback(
    (files: PickedFile[]): void => {
      for (const file of files) {
        const problem = sizeProblem(file, maxUploadBytes);
        if (problem) {
          toastError(problem);
          continue;
        }
        const id = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        commitAttachments([...attachmentsRef.current, newItem(file, id)]);
        void runUpload(id, file);
      }
    },
    [commitAttachments, maxUploadBytes, runUpload],
  );

  const retryAttachment = useCallback(
    (id: string): void => {
      const item = attachmentsRef.current.find((entry) => entry.id === id);
      if (item?.status !== 'error' || !item.source) return;
      commitAttachments(setRetrying(attachmentsRef.current, id));
      void runUpload(id, item.source);
    },
    [commitAttachments, runUpload],
  );

  const removeAttachment = useCallback(
    async (id: string): Promise<void> => {
      const item = attachmentsRef.current.find((entry) => entry.id === id);
      if (!item) return;
      if (item.status === 'done' && draftRef.current) {
        try {
          await removeDraftAttachment(draftRef.current, item.filename);
        } catch (failure) {
          toastError(describeError(failure, 'The attachment could not be removed.'));
          return;
        }
      }
      uploads.current.get(id)?.abort();
      commitAttachments(removeItem(attachmentsRef.current, id));
    },
    [commitAttachments],
  );

  // --- leaving ---

  const markClosed = useCallback((): void => {
    closed.current = true;
  }, []);

  /** 'close' when nothing would be lost, 'confirm' when the person has to choose. */
  const requestClose = useCallback((): 'close' | 'confirm' => {
    if (fingerprint(modelRef.current) === savedPrint.current && !isUploading(attachmentsRef.current)) {
      closed.current = true;
      return 'close';
    }
    return 'confirm';
  }, []);

  const discard = useCallback(async (): Promise<boolean> => {
    const draft = draftRef.current;
    try {
      if (draft) {
        if (savedUidRef.current !== null) {
          await deleteMessages({ accountId: draft.accountId, path: draft.mailboxPath }, [savedUidRef.current], true);
        }
        try {
          await discardDraft(draft);
        } catch {
          // The stored message is already gone; this only cleans up the server's temporary copy.
        }
      }
    } catch (failure) {
      toastError(describeError(failure, 'The draft could not be deleted.'));
      return false;
    }
    for (const upload of uploads.current.values()) upload.abort();
    if (outboxId !== undefined && !released.current) {
      released.current = true;
      useOutbox.getState().remove(outboxId);
    }
    closed.current = true;
    void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
    return true;
  }, [outboxId]);

  // --- sending ---

  /** Checks what Send and Schedule send both check. Null when the message may go; otherwise what to do. */
  const checkReady = useCallback(
    (options: SendOptions): SendOutcome | null => {
      setError(null);
      if (!commitPending()) return { type: 'stay' };
      const current = modelRef.current;
      const problem = validateForSend(current);
      if (problem) {
        setError(problem);
        return { type: 'stay' };
      }
      if (isUploading(attachmentsRef.current)) {
        setError('Wait for the attachments to finish uploading.');
        return { type: 'stay' };
      }
      if (current.subject.trim() === '' && options.subjectConfirmed !== true) return { type: 'confirm-subject' };
      return null;
    },
    [commitPending],
  );

  /**
   * Puts the message in the outbox. Attachments cannot wait for a connection: the person decides whether they stay behind (the
   * message then goes out without them) or the message stays open.
   */
  const queueOffline = useCallback(
    (options: SendOptions, draft: DraftRef | null): SendOutcome => {
      const hasFiles = storedOf(attachmentsRef.current).length > 0;
      if (hasFiles && options.withoutAttachments !== true) return { type: 'confirm-attachments' };
      useOutbox.getState().add({
        payload: savePayload(modelRef.current),
        // The draft on the server holds the files, so it is not reused when they are left out.
        draft: hasFiles ? undefined : (draft ?? undefined),
      });
      release();
      closed.current = true;
      return { type: 'queued' };
    },
    [release],
  );

  const send = useCallback(
    async (options: SendOptions = {}): Promise<SendOutcome> => {
      if (busy) return { type: 'stay' };
      const blocked = checkReady(options);
      if (blocked) return blocked;
      if (isOffline()) return queueOffline(options, draftRef.current);
      setBusy(true);
      try {
        await persist(true);
        const draft = await ensureDraft();
        const payload = savePayload(modelRef.current);
        const files = attachmentsRef.current.filter((item) => item.status === 'done');
        const seconds = usePreferences.getState().undoSendSeconds;
        if (seconds === 0) {
          await sendChecked(draft, payload);
          release();
          closed.current = true;
          void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
          return { type: 'sent' };
        }
        const reopen = (): string =>
          savedUidRef.current === null
            ? folderHref(draft.accountId, draft.mailboxPath)
            : draftHref(draft.accountId, draft.mailboxPath, savedUidRef.current);
        holdSend(seconds, {
          send: () => sendChecked(draft, payload),
          onUndo: () => {
            router.push(reopen());
            toast('Sending cancelled');
          },
          onSent: () => {
            void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
          },
          onFailed: (failure) => {
            if (isOfflineError(failure)) {
              useOutbox.getState().add({
                payload,
                draft,
                attachments: files.map((item) => ({ filename: item.filename, size: item.size })),
              });
              toast('You are offline. The message is in your outbox and will be sent when you are back online.');
              return;
            }
            toastError(`${describeSendError(failure)} Your message is saved in Drafts.`);
            void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
          },
        });
        release();
        closed.current = true;
        return { type: 'held' };
      } catch (failure) {
        if (isOfflineError(failure)) return queueOffline(options, draftRef.current);
        setError(describeSendError(failure));
        return { type: 'stay' };
      } finally {
        setBusy(false);
      }
    },
    [busy, checkReady, ensureDraft, persist, queueOffline, release],
  );

  /** Schedule send: save the draft and hand the message to the server for `sendAt`. Throws when that fails. */
  const schedule = useCallback(
    async (sendAt: number): Promise<ScheduledJobAnswer> => {
      await persist(true);
      const draft = await ensureDraft();
      const request = scheduleRequest(
        draft,
        {
          ...modelRef.current,
          attachments: attachmentsRef.current.map((item) => ({ filename: item.filename, status: item.status })),
        },
        sendAt,
        { folder: draft.mailboxPath, uid: savedUidRef.current },
      );
      const job = await createScheduled(request);
      release();
      closed.current = true;
      void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
      return job;
    },
    [ensureDraft, persist, release],
  );

  const statusText =
    status === 'saving'
      ? 'Saving'
      : status === 'error'
        ? offline
          ? 'Not saved, offline'
          : 'Not saved, retrying'
        : savedOnce && !dirty
          ? 'Saved'
          : '';

  return {
    model,
    update,
    setRecipients,
    identity,
    identities: opened.identities,
    chooseIdentity,
    attachments,
    uploading,
    addFiles,
    retryAttachment,
    removeAttachment,
    statusText,
    dirty,
    error,
    clearError: () => {
      setError(null);
    },
    busy,
    send,
    check: checkReady,
    schedule,
    save,
    discard,
    requestClose,
    markClosed,
    simplified: opened.simplified,
  };
}
