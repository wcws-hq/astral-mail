import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { describeAttachments } from '@/mail/attachment-model';
import { buildFolderTree, flattenTree } from '@/mail/folders';
import { useFolders, useLabels, useSogoPreferences } from '@/mail/queries';
import { createScan } from '@/mail/trackers';
import { buildCardItems } from '@/mail/reader/card-invitations';
import { useAttachmentFiles, type AttachmentFiles } from '@/mail/reader/use-attachments';
import { useReaderBody, type ReaderBody } from '@/mail/reader/use-body';
import { useCards, useImip } from '@/mail/reader/use-cards';
import { useMessage, type OpenedMessage } from '@/mail/reader/use-message';
import { useReaderActions, type ReaderActions } from '@/mail/reader/use-reader-actions';
import { useUnsubscribe, type Unsubscribe } from '@/mail/reader/use-unsubscribe';
import type { Invitation } from '@/mail/parts';
import MessageScreen from './message-screen';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(),
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { WebView: (props: Record<string, unknown>) => <View testID={String(props.testID)} {...props} /> };
});
jest.mock('@/auth/session-store', () => ({
  useSession: (select: (state: { session: { username: string } }) => unknown) =>
    select({ session: { username: 'demo@example.test' } }),
}));
jest.mock('@/mail/queries', () => ({ useFolders: jest.fn(), useLabels: jest.fn(), useSogoPreferences: jest.fn() }));
jest.mock('@/mail/reader/use-message', () => ({ useMessage: jest.fn() }));
jest.mock('@/mail/reader/use-body', () => ({ useReaderBody: jest.fn() }));
jest.mock('@/mail/reader/use-cards', () => ({ useCards: jest.fn(), useImip: jest.fn() }));
jest.mock('@/mail/reader/use-attachments', () => ({ useAttachmentFiles: jest.fn() }));
jest.mock('@/mail/reader/use-unsubscribe', () => ({ useUnsubscribe: jest.fn() }));
jest.mock('@/mail/reader/use-reader-actions', () => ({ useReaderActions: jest.fn(), closeReader: jest.fn() }));

const roots = buildFolderTree('0', {
  mailboxes: [
    { path: 'INBOX', name: 'INBOX', type: 'inbox', children: [] },
    { path: 'Archive', name: 'Archive', type: 'folder', children: [] },
  ],
});
const byId = new Map(flattenTree(roots, true).map((node) => [node.id, node]));

const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';
const entries = describeAttachments(
  [
    {
      filename: 'plan.pdf',
      extension: 'pdf',
      size: '240 KB',
      contentType: 'application/pdf',
      viewUrl: `${PART}/2/plan.pdf`,
      downloadUrl: `${PART}/2/plan.pdf?filename=plan.pdf`,
    },
    {
      filename: 'photo.png',
      extension: 'png',
      size: '1.2 MB',
      contentType: 'image/png',
      viewUrl: `${PART}/3/photo.png`,
      downloadUrl: '',
    },
  ],
  'demo@example.test',
);

const invitation: Invitation = {
  path: '4/invite.ics',
  actions: ['accept', 'tentative', 'decline'],
  fields: [
    { label: 'Summary', value: 'Planning session' },
    { label: 'Location', value: 'Room 4' },
  ],
  notes: [],
  participants: [
    { name: 'Demo', email: 'demo@example.test', status: 'needs-action' },
    { name: 'Dana Reyes', email: 'dana@example.test', status: 'accepted' },
  ],
  parseError: false,
};

const actions: ReaderActions = {
  toggleStar: jest.fn(() => Promise.resolve()),
  toggleRead: jest.fn(() => Promise.resolve()),
  archive: jest.fn(),
  trash: jest.fn(),
  junk: jest.fn(),
  moveTo: jest.fn(),
  sendReceipt: jest.fn(() => Promise.resolve()),
};
const files: AttachmentFiles = {
  states: {},
  open: jest.fn(() => Promise.resolve()),
  share: jest.fn(() => Promise.resolve()),
  viewer: null,
  closeViewer: jest.fn(),
};
const imip = { busy: false, run: jest.fn(() => Promise.resolve()) };
const unsubscribe: Unsubscribe = {
  eligible: false,
  banner: null,
  busy: false,
  step: null,
  offer: null,
  start: jest.fn(() => Promise.resolve()),
  confirm: jest.fn(() => Promise.resolve()),
  cancel: jest.fn(),
};

function opened(overrides: Partial<OpenedMessage> = {}): OpenedMessage {
  return {
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(() => Promise.resolve()),
    view: {
      subject: 'Quarterly plan',
      date: 'Friday, November 13, 2026 3:42 PM',
      isRead: 1,
      shouldAskReceipt: 0,
      isDraft: 0,
    },
    header: {
      uid: 12,
      subject: 'Quarterly plan',
      from: [],
      to: [],
      read: true,
      flagged: false,
      hasAttachment: false,
      answered: false,
      forwarded: false,
      priority: { level: 3, name: 'Normal' },
      date: '',
      size: '',
      labels: ['$label1'],
    },
    parts: {
      bodies: [{ kind: 'html', html: '<p>Hello</p>' }],
      attachments: [],
      invitations: [],
      signed: null,
      encrypted: null,
    },
    entries: [],
    addresses: {
      from: [{ name: 'Dana Reyes', email: 'dana@example.test' }],
      to: [
        { name: 'Demo', email: 'demo@example.test' },
        { name: 'Kim Lee', email: 'kim@example.test' },
      ],
      cc: [{ name: '', email: 'cc@example.test' }],
      bcc: [],
      replyTo: [],
    },
    patchHeader: jest.fn(),
    ...overrides,
  };
}

const quiet = createScan().result();
const body = (overrides: Partial<ReaderBody> = {}): ReaderBody => ({
  html: '<!doctype html><p>Hello</p>',
  paper: true,
  empty: false,
  blocked: 0,
  trackers: quiet,
  ...overrides,
});

function show(message: OpenedMessage = opened(), page: ReaderBody = body()) {
  jest.mocked(useMessage).mockReturnValue(message);
  jest.mocked(useReaderBody).mockReturnValue(page);
  const client = new QueryClient();
  const element: ReactElement = (
    <QueryClientProvider client={client}>
      <MessageScreen />
    </QueryClientProvider>
  );
  return render(element);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useLocalSearchParams).mockReturnValue({ folder: '0/folderINBOX', uid: '12' });
  jest
    .mocked(useFolders)
    .mockReturnValue({ byId, trees: new Map([['0', roots]]) } as unknown as ReturnType<typeof useFolders>);
  jest.mocked(useLabels).mockReturnValue([{ id: '$label1', name: 'Work', color: '#4fa36b' }]);
  jest
    .mocked(useSogoPreferences)
    .mockReturnValue({ data: { defaults: {}, settings: {} } } as ReturnType<typeof useSogoPreferences>);
  jest.mocked(useReaderActions).mockReturnValue(actions);
  jest.mocked(useAttachmentFiles).mockReturnValue(files);
  jest.mocked(useCards).mockReturnValue({ items: [], loading: false });
  jest.mocked(useImip).mockReturnValue(imip);
  jest.mocked(useUnsubscribe).mockReturnValue(unsubscribe);
});

describe('the header', () => {
  it('shows the subject, the sender, a label and who it went to', async () => {
    await show();
    expect(screen.getByText('Quarterly plan')).toBeTruthy();
    expect(screen.getByText('Dana Reyes')).toBeTruthy();
    expect(screen.getByText('dana@example.test')).toBeTruthy();
    expect(screen.getByText('Work')).toBeTruthy();
    expect(screen.getByText('to me and Kim Lee')).toBeTruthy();
    expect(screen.getByText(/^Friday, November 13, 2026 3:42 PM/)).toBeTruthy();
  });

  it('shows every recipient when the details are opened', async () => {
    await show();
    expect(screen.queryByTestId('reader-details')).toBeNull();
    await fireEvent.press(screen.getByTestId('reader-details-toggle'));
    const details = screen.getByTestId('reader-details');
    expect(within(details).getByText('Cc')).toBeTruthy();
    expect(within(details).getByText('Kim Lee <kim@example.test>')).toBeTruthy();
    expect(within(details).getByText('cc@example.test')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^to me and Kim Lee/ }).props.accessibilityState).toMatchObject({
      expanded: true,
    });
  });

  it('stars, archives and deletes from the app bar', async () => {
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Add star' }));
    expect(actions.toggleStar).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Archive' }));
    expect(actions.archive).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(actions.trash).toHaveBeenCalledTimes(1);
  });

  it('says a starred message can be unstarred and hides Archive when there is no Archive folder', async () => {
    jest.mocked(useFolders).mockReturnValue({
      byId,
      trees: new Map([['0', roots.filter((node) => node.name !== 'Archive')]]),
    } as unknown as ReturnType<typeof useFolders>);
    const message = opened();
    await show({ ...message, header: message.header && { ...message.header, flagged: true } });
    expect(screen.getByRole('button', { name: 'Remove star' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  });

  it('asks before deleting from the Trash for good', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ folder: '0/folderTrash', uid: '12' });
    const trash = buildFolderTree('0', { mailboxes: [{ path: 'Trash', name: 'Trash', type: 'trash', children: [] }] });
    jest.mocked(useFolders).mockReturnValue({
      byId: new Map(flattenTree(trash, true).map((node) => [node.id, node])),
      trees: new Map([['0', trash]]),
    } as unknown as ReturnType<typeof useFolders>);
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(actions.trash).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete message' }));
    expect(actions.trash).toHaveBeenCalledTimes(1);
  });

  it('opens the composer to reply, reply all and forward', async () => {
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Reply' }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/compose',
      params: { mode: 'reply', folder: '0/folderINBOX', uid: '12' },
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Reply all' }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/compose',
      params: { mode: 'replyall', folder: '0/folderINBOX', uid: '12' },
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Forward' }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/compose',
      params: { mode: 'forward', folder: '0/folderINBOX', uid: '12' },
    });
  });

  it('offers to edit a draft instead of replying', async () => {
    const message = opened();
    await show({ ...message, view: { ...message.view, isDraft: 1 } });
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Edit draft' }));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/compose',
      params: { mode: 'draft', folder: '0/folderINBOX', uid: '12' },
    });
  });

  it('reaches the less common actions in More', async () => {
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('button', { name: 'Mark as unread' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Report spam' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Mark as unread' }));
    expect(actions.toggleRead).toHaveBeenCalledTimes(1);
  });

  it('can move the message to another folder', async () => {
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Move to folder' }));
    await fireEvent.press(screen.getByTestId('folder-0/folderArchive'));
    expect(actions.moveTo).toHaveBeenCalledWith(expect.objectContaining({ path: 'Archive' }));
  });

  it('offers Unsubscribe in More when the sender can be unsubscribed from', async () => {
    jest.mocked(useUnsubscribe).mockReturnValue({ ...unsubscribe, eligible: true });
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Unsubscribe' }));
    expect(unsubscribe.start).toHaveBeenCalledTimes(1);
  });
});

describe('the message page', () => {
  it('shows the page in the web view and a note for a message without text', async () => {
    await show();
    expect(screen.getByTestId('message-body').props.source).toMatchObject({ html: '<!doctype html><p>Hello</p>' });
    await screen.unmount();
    await show(opened(), body({ html: null, empty: true }));
    expect(screen.getByText('This message has no text content.')).toBeTruthy();
  });

  it('runs no script and reaches no files', async () => {
    await show();
    expect(screen.getByTestId('message-body').props).toMatchObject({
      javaScriptEnabled: false,
      allowFileAccess: false,
      allowFileAccessFromFileURLs: false,
      domStorageEnabled: false,
      incognito: true,
    });
  });

  it('shows a placeholder while the page is being prepared', async () => {
    await show(opened(), body({ html: null }));
    expect(screen.getByLabelText('Loading message')).toBeTruthy();
  });

  it('folds the details away to give the message the screen', async () => {
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Hide message details' }));
    expect(screen.getByTestId('reader-details-region', { includeHiddenElements: true }).props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ display: 'none' })]),
    );
    expect(screen.getByRole('button', { name: 'Show message details' })).toBeTruthy();
  });
});

describe('notices', () => {
  it('hides remote images and loads them on request', async () => {
    await show(opened(), body({ blocked: 3 }));
    expect(screen.getByText(/Images and other remote content are hidden/)).toBeTruthy();
    expect(jest.mocked(useReaderBody).mock.lastCall?.[0]).toMatchObject({ allowRemote: false });
    await fireEvent.press(screen.getByRole('button', { name: 'Load images' }));
    expect(jest.mocked(useReaderBody).mock.lastCall?.[0]).toMatchObject({ allowRemote: true });
    expect(screen.queryByText(/Images and other remote content are hidden/)).toBeNull();
  });

  it('loads remote images at once when the mailbox preference says always', async () => {
    jest.mocked(useSogoPreferences).mockReturnValue({
      data: { defaults: { SOGoMailDisplayRemoteInlineImages: 'always' }, settings: {} },
    } as unknown as ReturnType<typeof useSogoPreferences>);
    await show(opened(), body({ blocked: 3 }));
    expect(jest.mocked(useReaderBody).mock.lastCall?.[0]).toMatchObject({ allowRemote: true });
    expect(screen.queryByRole('button', { name: 'Load images' })).toBeNull();
  });

  it('names the trackers that were blocked and lists the services in a sheet', async () => {
    const scan = createScan();
    scan.image({ src: 'https://example.us1.list-manage.com/track/open.gif', width: '1', height: '1' }, false);
    await show(opened(), body({ blocked: 1, trackers: scan.result() }));
    expect(screen.getByText('Blocked 1 tracker from mailchimp.com')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('Trackers in this message')).toBeTruthy();
    expect(screen.getByText('Mailchimp (mailchimp.com)')).toBeTruthy();
  });

  it('asks for a read receipt and answers', async () => {
    const message = opened();
    await show({ ...message, view: { ...message.view, shouldAskReceipt: 1 } });
    await fireEvent.press(screen.getByRole('button', { name: 'Send receipt' }));
    expect(actions.sendReceipt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Send receipt' })).toBeNull();
  });

  it('can decline to send the receipt', async () => {
    const message = opened();
    await show({ ...message, view: { ...message.view, shouldAskReceipt: 1 } });
    await fireEvent.press(screen.getByRole('button', { name: 'Not now' }));
    expect(actions.sendReceipt).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Send receipt' })).toBeNull();
  });

  it('offers to unsubscribe from a mailing', async () => {
    jest.mocked(useUnsubscribe).mockReturnValue({
      ...unsubscribe,
      eligible: true,
      banner: { kind: 'offer', note: 'One tap. Nothing opens on your phone.' },
    });
    await show();
    expect(screen.getByText(/Stop getting mail from Dana Reyes\?/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Unsubscribe' }));
    expect(unsubscribe.start).toHaveBeenCalledTimes(1);
  });
});

describe('attachments', () => {
  it('lists each attachment with its kind and size', async () => {
    await show({ ...opened(), entries });
    // Once as a tag under the subject, once as the heading of the list.
    expect(screen.getAllByText('2 attachments')).toHaveLength(2);
    expect(screen.getByText('plan.pdf')).toBeTruthy();
    expect(screen.getByText('PDF · 240 KB')).toBeTruthy();
    expect(screen.getByText('photo.png')).toBeTruthy();
  });

  it('opens an attachment and shares another', async () => {
    await show({ ...opened(), entries });
    await fireEvent.press(screen.getByRole('button', { name: 'plan.pdf, PDF · 240 KB' }));
    expect(files.open).toHaveBeenCalledWith(entries[0]);
    await fireEvent.press(screen.getByRole('button', { name: 'Share plan.pdf' }));
    expect(files.share).toHaveBeenCalledWith(entries[0]);
  });

  it('shows the progress of a download and what went wrong', async () => {
    jest.mocked(useAttachmentFiles).mockReturnValue({
      ...files,
      states: {
        0: { status: 'loading', progress: 0.4 },
        1: { status: 'error', message: 'The file could not be downloaded.' },
      },
    });
    await show({ ...opened(), entries });
    expect(screen.getByText('Downloading 40%')).toBeTruthy();
    expect(screen.getByText('The file could not be downloaded. Tap to try again.')).toBeTruthy();
  });

  it('does not offer an attachment that is not part of this message', async () => {
    const stray = describeAttachments(
      [
        {
          filename: 'x.bin',
          extension: 'bin',
          size: '1 KB',
          contentType: '',
          viewUrl: 'https://evil.test/x.bin',
          downloadUrl: '',
        },
      ],
      'demo@example.test',
    );
    await show({ ...opened(), entries: stray });
    expect(screen.getByRole('button', { name: /^x\.bin/ }).props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.queryByRole('button', { name: 'Share x.bin' })).toBeNull();
  });
});

describe('invitations', () => {
  const withInvitation = () => {
    const message = opened();
    const parts = message.parts;
    jest
      .mocked(useCards)
      .mockReturnValue({ items: buildCardItems([], [invitation], 'demo@example.test'), loading: false });
    return { ...message, parts: parts && { ...parts, invitations: [invitation] } };
  };

  it('shows the invitation, who is coming and the three answers', async () => {
    await show(withInvitation());
    expect(screen.getByText('Planning session')).toBeTruthy();
    expect(screen.getByText('Room 4')).toBeTruthy();
    expect(screen.getAllByText('Dana Reyes')).toHaveLength(2);
    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(screen.getByText('No reply')).toBeTruthy();
    for (const name of ['Accept', 'Tentative', 'Decline']) expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('sends the answer chosen to SOGo', async () => {
    await show(withInvitation());
    await fireEvent.press(screen.getByRole('button', { name: 'Tentative' }));
    expect(imip.run).toHaveBeenCalledWith(invitation, 'tentative');
  });

  it('does not send an answer while another is being sent', async () => {
    jest.mocked(useImip).mockReturnValue({ ...imip, busy: true });
    await show(withInvitation());
    await fireEvent.press(screen.getByRole('button', { name: 'Accept' }));
    expect(imip.run).not.toHaveBeenCalled();
  });

  it('shows no cards when there are none and no skeleton when none is expected', async () => {
    await show();
    expect(screen.queryByTestId('cards')).toBeNull();
    expect(screen.queryByTestId('cards-skeleton')).toBeNull();
  });

  it('holds a place for the cards it expects while they load', async () => {
    jest.mocked(useCards).mockReturnValue({ items: [], loading: true });
    const message = opened();
    const parts = message.parts;
    await show({ ...message, parts: parts && { ...parts, invitations: [invitation] } });
    expect(screen.getByTestId('cards-skeleton')).toBeTruthy();
  });
});

describe('when the message cannot be shown', () => {
  it('shows a placeholder while it opens', async () => {
    await show({ ...opened(), isLoading: true, view: null, parts: null, header: null });
    expect(screen.getByLabelText('Opening message')).toBeTruthy();
  });

  it('says what went wrong and offers to try again', async () => {
    const message = { ...opened(), isError: true, error: new Error('x'), view: null, parts: null, header: null };
    await show(message);
    expect(screen.getByText('The message could not be opened')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(message.refetch).toHaveBeenCalledTimes(1);
  });

  it('explains a link without a folder or a message number', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ uid: '12' });
    await show();
    expect(screen.getByText('This message could not be opened')).toBeTruthy();
    jest.mocked(useLocalSearchParams).mockReturnValue({ folder: '0/folderINBOX', uid: 'abc' });
    await screen.unmount();
    await show();
    expect(screen.getByText('This message could not be opened')).toBeTruthy();
  });
});
