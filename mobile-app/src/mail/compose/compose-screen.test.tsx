import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Compose from '@/app/(app)/compose';
import { useConnectivity } from '@/core/connectivity';
import { NetworkError } from '@/core/errors';
import { KV_KEYS, kv } from '@/core/kv';
import { usePreferences } from '@/settings/preferences';
import { useToastStore } from '@/ui';
import { discardDraft, readDraft, saveDraft, searchContacts, sendDraft, startFromMessage, startNewDraft } from '../api';
import type { OutboxItem } from './outbox-model';
import { useOutbox } from './outbox';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(),
  Stack: { Screen: () => null },
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: unknown }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('@/core/query', () => ({ queryClient: { invalidateQueries: jest.fn() } }));
jest.mock('../api', () => ({
  startNewDraft: jest.fn(),
  startFromMessage: jest.fn(),
  editDraftMessage: jest.fn(),
  readDraft: jest.fn(),
  saveDraft: jest.fn(),
  sendDraft: jest.fn(),
  discardDraft: jest.fn(),
  deleteMessages: jest.fn(),
  removeDraftAttachment: jest.fn(),
  searchContacts: jest.fn(),
}));

const mockAccounts = [
  { id: '0', identities: [{ fullName: 'Demo', email: 'demo@x.com', isDefault: true, signature: '' }] },
];
jest.mock('../queries', () => ({
  useAccounts: () => ({ isPending: false, data: mockAccounts }),
  useMailAccounts: () => mockAccounts,
  useSogoPreferences: () => ({ isPending: false, data: { defaults: {}, settings: {} } }),
}));

const mockSession = {
  status: 'signed-in',
  session: { maxUploadBytes: 1_000_000, scheduledSend: false, scheduleMaxHours: 168 },
};
jest.mock('@/auth/session-store', () => ({
  useSession: Object.assign((selector: (state: unknown) => unknown) => selector(mockSession), {
    getState: () => mockSession,
    subscribe: jest.fn(),
  }),
}));

const draft = { accountId: '0', mailboxPath: 'Drafts', draftId: 'd1' };
const serverDraft = {
  from: 'Demo <demo@x.com>',
  to: [],
  subject: '',
  text: '\n\n-- \nDemo',
  isHTML: false,
  attachmentAttrs: [],
};

async function open(): Promise<void> {
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <Compose />
    </QueryClientProvider>,
  );
  await screen.findByLabelText('To');
}

const type = async (label: string, text: string): Promise<void> => {
  await fireEvent.changeText(screen.getByLabelText(label), text);
};
const press = async (name: string): Promise<void> => {
  await fireEvent.press(screen.getByRole('button', { name }));
};
const outbox = (): OutboxItem[] => kv.getJson<OutboxItem[]>(KV_KEYS.outbox, []);
const toastNow = () => useToastStore.getState().current;

describe('composer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    (useLocalSearchParams as jest.Mock).mockReturnValue({});
    (startNewDraft as jest.Mock).mockResolvedValue(draft);
    (startFromMessage as jest.Mock).mockResolvedValue(draft);
    (readDraft as jest.Mock).mockResolvedValue(serverDraft);
    (saveDraft as jest.Mock).mockResolvedValue({ uid: 7 });
    (sendDraft as jest.Mock).mockResolvedValue({ status: 'success' });
    (discardDraft as jest.Mock).mockResolvedValue(null);
    (searchContacts as jest.Mock).mockResolvedValue({ contacts: [] });
    useConnectivity.getState().set(false);
    usePreferences.setState({ undoSendSeconds: 0 });
    useOutbox.setState({ items: [] });
    kv.remove(KV_KEYS.outbox);
    useToastStore.setState({ current: null });
    mockSession.session.scheduledSend = false;
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  describe('opening', () => {
    it('starts a new draft in the main account, reads it and shows who it is from', async () => {
      await open();
      expect(startNewDraft).toHaveBeenCalledWith('0', {});
      expect(readDraft).toHaveBeenCalledWith(draft);
      expect(screen.getByLabelText('From: Demo <demo@x.com>')).toBeTruthy();
      expect(screen.getByDisplayValue('\n\n-- \nDemo')).toBeTruthy();
    });

    it('fills a new message from mailto style parameters', async () => {
      (useLocalSearchParams as jest.Mock).mockReturnValue({ to: 'ana@x.com', subject: 'Hello', body: 'Hi there' });
      await open();
      expect(startNewDraft).toHaveBeenCalledWith('0', { mailto: JSON.stringify(['ana@x.com']), subject: 'Hello' });
      expect(screen.getByLabelText('Remove ana@x.com')).toBeTruthy();
      expect(screen.getByDisplayValue('Hello')).toBeTruthy();
      expect(screen.getByDisplayValue('Hi there\n\n-- \nDemo')).toBeTruthy();
    });

    it('opens a reply from the message it answers', async () => {
      (useLocalSearchParams as jest.Mock).mockReturnValue({ mode: 'reply', folder: '0/folderINBOX', uid: '12' });
      (readDraft as jest.Mock).mockResolvedValue({
        ...serverDraft,
        to: ['Ana <ana@x.com>'],
        subject: 'Re: Plan',
        text: '\n\nOn Monday, Ana wrote:\n> Plan?\n\n-- \nDemo',
      });
      await open();
      expect(startFromMessage).toHaveBeenCalledWith({ accountId: '0', path: 'INBOX' }, 12, 'reply');
      expect(screen.getByLabelText('Remove Ana')).toBeTruthy();
      expect(screen.getByDisplayValue('Re: Plan')).toBeTruthy();
    });

    it('edits a draft that was HTML as text and says that formatting is simplified', async () => {
      (useLocalSearchParams as jest.Mock).mockReturnValue({ mode: 'forward', folder: '0/folderINBOX', uid: '3' });
      (readDraft as jest.Mock).mockResolvedValue({
        ...serverDraft,
        isHTML: true,
        text: '<p>Look <b>here</b></p><br />--&nbsp;<br />Demo',
      });
      await open();
      expect(screen.getByText(/formatting is simplified/)).toBeTruthy();
      expect(screen.getByDisplayValue('Look here\n\n-- \nDemo')).toBeTruthy();
    });

    it('says when the message cannot be opened and offers to try again', async () => {
      (useLocalSearchParams as jest.Mock).mockReturnValue({ mode: 'reply' });
      await render(<Compose />);
      expect(await screen.findByText('The message to answer was not specified.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    });

    it('opens a new message without a connection and makes the server draft later', async () => {
      (startNewDraft as jest.Mock).mockRejectedValueOnce(new NetworkError());
      await open();
      expect(readDraft).not.toHaveBeenCalled();
      expect(screen.getByLabelText('To')).toBeTruthy();
    });
  });

  describe('recipients', () => {
    it('turns a comma into a chip and removes it again', async () => {
      await open();
      await type('To', 'ana@example.com,');
      await fireEvent.press(await screen.findByLabelText('Remove ana@example.com'));
      expect(screen.queryByLabelText('Remove ana@example.com')).toBeNull();
    });

    it('turns a space after a complete address, and a name with an address, into chips', async () => {
      await open();
      await type('To', 'ben@example.com ');
      expect(screen.getByLabelText('Remove ben@example.com')).toBeTruthy();
      await type('To', 'Ana Lopez <ana@example.com>;');
      expect(screen.getByLabelText('Remove Ana Lopez')).toBeTruthy();
    });

    it('does not add the same address twice', async () => {
      await open();
      await type('To', 'ben@example.com,');
      await type('To', 'BEN@example.com,');
      expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(1);
    });

    it('says plainly that some text is not an address when the field loses focus', async () => {
      await open();
      await type('To', 'nobody');
      await fireEvent(screen.getByLabelText('To'), 'blur');
      expect(await screen.findByText('"nobody" is not a valid e-mail address.')).toBeTruthy();
    });

    it('reveals Cc and Bcc with buttons', async () => {
      await open();
      expect(screen.queryByLabelText('Cc')).toBeNull();
      await press('Add Cc recipients');
      expect(screen.getByLabelText('Cc')).toBeTruthy();
      await press('Add Bcc recipients');
      expect(screen.getByLabelText('Bcc')).toBeTruthy();
    });

    it('suggests contacts after 250 ms and 2 characters, and adds one on tap', async () => {
      jest.useFakeTimers();
      (searchContacts as jest.Mock).mockResolvedValue({
        contacts: [{ c_cn: 'Ana Lopez', emails: [{ value: 'ana@x.com' }] }],
      });
      await open();
      await type('To', 'a');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(searchContacts).not.toHaveBeenCalled();
      await type('To', 'an');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(249);
      });
      expect(searchContacts).not.toHaveBeenCalled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(searchContacts).toHaveBeenCalledWith('an', expect.any(AbortSignal));
      await fireEvent.press(await screen.findByLabelText('Ana Lopez, ana@x.com'));
      expect(screen.getByLabelText('Remove Ana Lopez')).toBeTruthy();
      expect(screen.queryByLabelText('Ana Lopez, ana@x.com')).toBeNull();
    });
  });

  describe('sending', () => {
    it('asks for a recipient and sends nothing', async () => {
      await open();
      await press('Send');
      expect(await screen.findByText('Add at least one recipient.')).toBeTruthy();
      expect(saveDraft).not.toHaveBeenCalled();
      expect(sendDraft).not.toHaveBeenCalled();
      expect(router.back).not.toHaveBeenCalled();
    });

    it('commits the typed address, saves the draft, then sends it, and closes', async () => {
      await open();
      await type('To', 'ana@example.com');
      await type('Subject', 'Plan');
      await press('Send');
      await waitFor(() => {
        expect(sendDraft).toHaveBeenCalledTimes(1);
      });
      const payload = expect.objectContaining({
        to: ['ana@example.com'],
        subject: 'Plan',
        isHTML: false,
        from: 'Demo <demo@x.com>',
      });
      expect(saveDraft).toHaveBeenCalledWith(draft, payload);
      expect(sendDraft).toHaveBeenCalledWith(draft, payload);
      expect((saveDraft as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        (sendDraft as jest.Mock).mock.invocationCallOrder[0] ?? 0,
      );
      await waitFor(() => {
        expect(router.back).toHaveBeenCalled();
      });
      expect(toastNow()?.message).toBe('Message sent');
    });

    it('asks before sending without a subject', async () => {
      await open();
      await type('To', 'ana@example.com,');
      await press('Send');
      expect(await screen.findByText('Send without a subject?')).toBeTruthy();
      expect(sendDraft).not.toHaveBeenCalled();
      await press('Send anyway');
      await waitFor(() => {
        expect(sendDraft).toHaveBeenCalledTimes(1);
      });
    });

    it('shows the reason in the composer when the server refuses and keeps it open', async () => {
      (sendDraft as jest.Mock).mockResolvedValue({ status: 'error', message: 'Relay access denied.' });
      await open();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      expect(await screen.findByText('Relay access denied.')).toBeTruthy();
      expect(router.back).not.toHaveBeenCalled();
    });

    it('holds the message for the undo delay, closes, and sends when the time is up', async () => {
      jest.useFakeTimers();
      usePreferences.setState({ undoSendSeconds: 10 });
      await open();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(saveDraft).toHaveBeenCalled();
      expect(sendDraft).not.toHaveBeenCalled();
      expect(router.back).toHaveBeenCalled();
      expect(toastNow()).toMatchObject({ message: 'Message will be sent', actionLabel: 'Undo', durationMs: 10_000 });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(sendDraft).toHaveBeenCalledTimes(1);
    });

    it('Undo reopens the draft and sends nothing', async () => {
      jest.useFakeTimers();
      usePreferences.setState({ undoSendSeconds: 10 });
      await open();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      await act(() => {
        toastNow()?.onAction?.();
      });
      expect(router.push).toHaveBeenCalledWith('/compose?mode=draft&folder=0%2FfolderDrafts&uid=7');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });
      expect(sendDraft).not.toHaveBeenCalled();
    });
  });

  describe('without a connection', () => {
    beforeEach(() => {
      useConnectivity.getState().set(true);
    });

    it('keeps the message in the outbox instead of sending it', async () => {
      await open();
      expect(screen.getByText(/You are offline/)).toBeTruthy();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      await waitFor(() => {
        expect(router.back).toHaveBeenCalled();
      });
      expect(sendDraft).not.toHaveBeenCalled();
      expect(saveDraft).not.toHaveBeenCalled();
      expect(outbox()).toHaveLength(1);
      expect(outbox()[0]).toMatchObject({
        state: 'waiting',
        payload: { to: ['ana@example.com'], subject: 'Plan', from: 'Demo <demo@x.com>' },
      });
      expect(toastNow()).toMatchObject({ actionLabel: 'Open outbox' });
      expect(toastNow()?.message).toContain('outbox');
    });

    it('says plainly that attachments cannot wait, and sends without them when asked', async () => {
      (readDraft as jest.Mock).mockResolvedValue({
        ...serverDraft,
        attachmentAttrs: [{ filename: 'plan.pdf', size: 1200 }],
      });
      await open();
      expect(screen.getByText('plan.pdf')).toBeTruthy();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      expect(await screen.findByText('Attachments cannot wait for a connection')).toBeTruthy();
      expect(outbox()).toHaveLength(0);
      await press('Send without attachments');
      await waitFor(() => {
        expect(outbox()).toHaveLength(1);
      });
      expect(outbox()[0]?.draft).toBeUndefined();
      expect(outbox()[0]?.attachments).toEqual([]);
    });

    it('keeps the message open when the person would rather wait', async () => {
      (readDraft as jest.Mock).mockResolvedValue({
        ...serverDraft,
        attachmentAttrs: [{ filename: 'plan.pdf', size: 1200 }],
      });
      await open();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      await press('Keep editing');
      expect(outbox()).toHaveLength(0);
      expect(router.back).not.toHaveBeenCalled();
    });

    it('queues a message when the connection is lost during the send', async () => {
      useConnectivity.getState().set(false);
      (saveDraft as jest.Mock).mockRejectedValue(new NetworkError());
      await open();
      await type('To', 'ana@example.com,');
      await type('Subject', 'Plan');
      await press('Send');
      await waitFor(() => {
        expect(outbox()).toHaveLength(1);
      });
      expect(sendDraft).not.toHaveBeenCalled();
    });
  });

  describe('drafts', () => {
    it('saves two seconds after the last change and says so', async () => {
      jest.useFakeTimers();
      await open();
      await type('Subject', 'Plan');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_999);
      });
      expect(saveDraft).not.toHaveBeenCalled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(saveDraft).toHaveBeenCalledWith(draft, expect.objectContaining({ subject: 'Plan' }));
      expect(await screen.findByText('Saved')).toBeTruthy();
    });

    it('says it could not save and tries again', async () => {
      jest.useFakeTimers();
      (saveDraft as jest.Mock).mockRejectedValueOnce(new Error('boom'));
      await open();
      await type('Subject', 'Plan');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2_000);
      });
      expect(await screen.findByText('Not saved, retrying')).toBeTruthy();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5_000);
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2_000);
      });
      expect(saveDraft).toHaveBeenCalledTimes(2);
      expect(await screen.findByText('Saved')).toBeTruthy();
    });

    it('closes at once when nothing changed', async () => {
      await open();
      await press('Close');
      expect(router.back).toHaveBeenCalled();
      expect(screen.queryByText('Save this draft?')).toBeNull();
    });

    it('offers to save or discard when there are changes, and discards', async () => {
      await open();
      await type('Subject', 'Plan');
      await press('Close');
      expect(await screen.findByText('Save this draft?')).toBeTruthy();
      expect(router.back).not.toHaveBeenCalled();
      await press('Discard draft');
      await waitFor(() => {
        expect(router.back).toHaveBeenCalled();
      });
      expect(discardDraft).toHaveBeenCalledWith(draft);
    });

    it('saves the draft and closes from the same question', async () => {
      await open();
      await type('Subject', 'Plan');
      await press('Close');
      await press('Save draft');
      await waitFor(() => {
        expect(router.back).toHaveBeenCalled();
      });
      expect(saveDraft).toHaveBeenCalledWith(draft, expect.objectContaining({ subject: 'Plan' }));
    });
  });

  describe('options', () => {
    it('offers Schedule send only when the server has it', async () => {
      await open();
      expect(screen.queryByRole('button', { name: 'Schedule send' })).toBeNull();
    });

    it('shows Schedule send next to Send when the session says so', async () => {
      mockSession.session.scheduledSend = true;
      await open();
      expect(screen.getByRole('button', { name: 'Schedule send' })).toBeTruthy();
    });

    it('checks the message before offering times', async () => {
      mockSession.session.scheduledSend = true;
      await open();
      await press('Schedule send');
      expect(await screen.findByText('Add at least one recipient.')).toBeTruthy();
    });
  });

  describe('an outbox item being edited', () => {
    it('takes over the message and leaves the outbox once it is saved', async () => {
      useConnectivity.getState().set(true);
      const id = useOutbox.getState().add({
        payload: {
          from: 'Demo <demo@x.com>',
          to: ['ana@x.com'],
          cc: [],
          bcc: [],
          subject: 'Plan',
          priority: 3,
          receipt: false,
          isHTML: false,
          text: 'Draft text',
          sign: false,
          encrypt: false,
        },
      });
      (useLocalSearchParams as jest.Mock).mockReturnValue({ mode: 'new', outbox: id });
      jest.useFakeTimers();
      await open();
      expect(screen.getByLabelText('Remove ana@x.com')).toBeTruthy();
      expect(screen.getByDisplayValue('Draft text')).toBeTruthy();
      expect(useOutbox.getState().items[0]?.state).toBe('editing');
      useConnectivity.getState().set(false);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2_000);
      });
      expect(saveDraft).toHaveBeenCalledWith(draft, expect.objectContaining({ subject: 'Plan', text: 'Draft text' }));
      expect(useOutbox.getState().items).toEqual([]);
    });
  });
});
