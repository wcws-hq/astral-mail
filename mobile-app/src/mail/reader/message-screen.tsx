/**
 * The message reader screen of the route /message?folder=<mailbox id>&uid=<number>.
 *
 * Layout, and why. The message itself is a WebView with JavaScript switched off (it must not run anything from a
 * message), and a page without script cannot report how tall it is, so it cannot be placed inside a ScrollView at its
 * full height. Instead the reader is a column: the app bar, a "details" region (subject, sender, notices, cards,
 * attachments) that scrolls on its own and takes at most 45% of the screen, and the message page, which fills what is
 * left and scrolls itself. The details region can be folded to one line with the bar under it, which gives the whole
 * screen to the message; the reply buttons sit at the bottom, within thumb reach.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MIN_TARGET, space } from '@/theme/tokens';
import { Button, Dialog, EmptyState, Header, Icon, IconButton, Screen, Skeleton, Text } from '@/ui';
import { displayName, findArchive, type FolderNode } from '@/mail/folders';
import { folderIdOf } from '@/mail/message-list';
import { useFolders, useLabels, useSogoPreferences } from '@/mail/queries';
import { remoteAllowedByPreference } from '@/mail/sanitize-rules';
import { looksLikeBulkMail } from '@/mail/unsubscribe-model';
import type { MailboxRef } from '@/mail/api';
import { AttachmentViewer } from '@/mail/reader/attachment-viewer';
import { AttachmentsList } from '@/mail/reader/attachments-list';
import { bannerPlan, type BannerInput } from '@/mail/reader/banners';
import { markupHint } from '@/mail/reader/cards-model';
import { EmailCards } from '@/mail/reader/email-cards';
import { FolderPicker } from '@/mail/reader/folder-picker';
import { resolveFolder } from '@/mail/reader/folder-ref';
import { dateText, messageLabels, readerTags, senderName, senderOf, subjectOf } from '@/mail/reader/header-model';
import { MessageBody } from '@/mail/reader/message-body';
import { MoreSheet, SourceSheet } from '@/mail/reader/more-sheet';
import { ReaderBanners } from '@/mail/reader/reader-banners';
import { SenderBlock } from '@/mail/reader/sender-block';
import { TrackerSheet } from '@/mail/reader/tracker-sheet';
import { UnsubscribeBanner } from '@/mail/reader/unsubscribe-banner';
import { useAttachmentFiles } from '@/mail/reader/use-attachments';
import { useReaderBody } from '@/mail/reader/use-body';
import { useCards, useImip } from '@/mail/reader/use-cards';
import { useMessage } from '@/mail/reader/use-message';
import { closeReader, useReaderActions } from '@/mail/reader/use-reader-actions';
import { useUnsubscribe } from '@/mail/reader/use-unsubscribe';
import type { Invitation } from '@/mail/parts';

const NO_NODES: FolderNode[] = [];
const NO_INVITATIONS: Invitation[] = [];
/** The details region never takes more than this share of the screen, so the message always has room. */
const DETAILS_SHARE = 0.5;

export default function MessageScreen() {
  const params = useLocalSearchParams<{ folder?: string; uid?: string }>();
  const folders = useFolders();
  const uid = Number(params.uid);
  const resolved = useMemo(() => resolveFolder(params.folder, folders.byId), [params.folder, folders.byId]);

  if (!resolved || !Number.isInteger(uid) || uid <= 0) {
    return (
      <Screen testID="reader-unavailable">
        <Header title="Message" onBack={closeReader} />
        <EmptyState
          icon="mail"
          title="This message could not be opened"
          text="The link is missing the folder or the message. Go back to the list and open it again."
        />
      </Screen>
    );
  }
  return (
    <Reader
      mailbox={resolved.ref}
      folder={resolved.folder}
      uid={uid}
      roots={folders.trees.get(resolved.ref.accountId) ?? NO_NODES}
    />
  );
}

interface ReaderProps {
  mailbox: MailboxRef;
  /** The folder node, when the folder list knows it. */
  folder: FolderNode | null;
  uid: number;
  roots: FolderNode[];
}

function Reader({ mailbox, folder, uid, roots }: ReaderProps) {
  const { palette } = useTheme();
  const { height } = useWindowDimensions();
  const folderId = folderIdOf(mailbox);
  const folderType = folder?.type ?? 'folder';
  const ownEmail = useSession((state) => state.session?.username ?? '');
  const preferences = useSogoPreferences();
  const defaults = preferences.data?.defaults as Record<string, string | undefined> | undefined;
  const labelDefinitions = useLabels();

  const message = useMessage(mailbox, uid);
  const { view, header, parts, entries, addresses } = message;

  const [remoteChosen, setRemoteChosen] = useState(false);
  const allowRemote = remoteChosen || remoteAllowedByPreference(defaults);
  const body = useReaderBody({ bodies: parts?.bodies ?? null, allowRemote, ownUid: ownEmail });

  const [receiptDone, setReceiptDone] = useState(false);
  const [folded, setFolded] = useState(false);
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  const [trackersOpen, setTrackersOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const sender = senderOf(addresses);
  const invitations = parts?.invitations ?? NO_INVITATIONS;
  const actions = useReaderActions({ mailbox, uid, folderType, roots, header, patchHeader: message.patchHeader });
  const files = useAttachmentFiles();
  const cards = useCards({ ref: mailbox, uid, folderId, invitations, ownEmail });
  const imip = useImip(mailbox, uid, folderId);
  const unsubscribe = useUnsubscribe({
    ref: mailbox,
    uid,
    folderId,
    folderType,
    sender,
    ownEmail,
    bulk: parts ? looksLikeBulkMail(parts.bodies, body.trackers) : false,
  });

  const compose = useCallback(
    (mode: 'reply' | 'replyall' | 'forward' | 'draft') => {
      router.push({ pathname: '/compose', params: { mode, folder: folderId, uid: String(uid) } });
    },
    [folderId, uid],
  );

  const bannerInput: BannerInput = {
    shouldAskReceipt: Boolean(view?.shouldAskReceipt),
    receiptAnswered: receiptDone,
    blocked: body.blocked,
    allowRemote,
    trackers: body.trackers,
    signed: parts?.signed ?? null,
    encrypted: parts?.encrypted ?? null,
  };
  const plan = bannerPlan(bannerInput);

  const flagged = header?.flagged ?? false;
  const canArchive = findArchive(roots) !== undefined;
  const subject = view ? subjectOf(view) : '';
  const isDraft = Boolean(view?.isDraft);
  const title = folder ? displayName(folder) : 'Message';

  const topBar = (
    <Header
      title={title}
      onBack={closeReader}
      backLabel={`Back to ${title}`}
      right={
        <>
          <IconButton
            icon="star"
            filled={flagged}
            active={flagged}
            label={flagged ? 'Remove star' : 'Add star'}
            onPress={() => void actions.toggleStar()}
            testID="reader-star"
          />
          {canArchive ? (
            <IconButton
              icon="archive"
              label="Archive"
              onPress={() => {
                actions.archive();
              }}
              testID="reader-archive"
            />
          ) : null}
          <IconButton
            icon="trash"
            label="Delete"
            onPress={() => {
              if (folderType === 'trash') setDeleteOpen(true);
              else actions.trash();
            }}
            testID="reader-delete"
          />
          <IconButton
            icon="more"
            label="More actions"
            onPress={() => {
              setMoreOpen(true);
            }}
            testID="reader-more"
          />
        </>
      }
    />
  );

  if (!view || !parts) {
    return (
      <Screen testID="reader">
        {topBar}
        {message.isError ? (
          <EmptyState
            icon="mail"
            title="The message could not be opened"
            text={describeError(message.error)}
            actionLabel="Try again"
            onAction={() => void message.refetch()}
          />
        ) : (
          <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Opening message">
            <Skeleton width="70%" height={20} />
            <View style={styles.loadingSender}>
              <Skeleton width={40} height={40} radius={20} />
              <View style={styles.loadingLines}>
                <Skeleton width="40%" />
                <Skeleton width="60%" height={12} />
              </View>
            </View>
            <Skeleton />
            <Skeleton width="90%" />
            <Skeleton width="75%" />
          </View>
        )}
      </Screen>
    );
  }

  return (
    <Screen testID="reader">
      {topBar}
      {/* Folded, not removed: the confirmations of unsubscribing and card links live inside it. */}
      <ScrollView
        style={[{ flexGrow: 0, maxHeight: height * DETAILS_SHARE }, folded && styles.hidden]}
        contentContainerStyle={styles.details}
        testID="reader-details-region"
      >
        <SenderBlock
          subject={subject}
          sender={sender}
          addresses={addresses}
          ownEmail={ownEmail}
          date={dateText(view)}
          labels={header ? messageLabels(header.labels, labelDefinitions) : []}
          tags={readerTags({ attachmentCount: entries.length, priorityLevel: header?.priority.level, isDraft })}
          expanded={recipientsOpen}
          onToggle={() => {
            setRecipientsOpen((open) => !open);
          }}
        />
        <ReaderBanners
          plan={plan}
          input={bannerInput}
          trackers={body.trackers}
          onSendReceipt={() => {
            setReceiptDone(true);
            void actions.sendReceipt();
          }}
          onSkipReceipt={() => {
            setReceiptDone(true);
          }}
          onLoadRemote={() => {
            setRemoteChosen(true);
          }}
          onShowTrackers={() => {
            setTrackersOpen(true);
          }}
        />
        <UnsubscribeBanner unsubscribe={unsubscribe} senderName={senderName(sender)} />
        <EmailCards
          items={cards.items}
          loading={cards.loading}
          expecting={invitations.length > 0 || markupHint(parts.bodies)}
          imagesAllowed={allowRemote}
          ownEmail={ownEmail}
          busy={imip.busy}
          language={defaults?.SOGoLanguage}
          timeZone={defaults?.SOGoTimeZone}
          onImip={(item, action) => {
            if (item.invitation) void imip.run(item.invitation, action);
          }}
        />
        <AttachmentsList
          entries={entries}
          states={files.states}
          onOpen={(entry) => void files.open(entry)}
          onShare={(entry) => void files.share(entry)}
        />
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={folded ? 'Show message details' : 'Hide message details'}
        accessibilityState={{ expanded: !folded }}
        onPress={() => {
          setFolded((value) => !value);
        }}
        style={[styles.fold, { borderColor: palette.border, backgroundColor: palette.bg }]}
        testID="reader-fold"
      >
        <Icon name={folded ? 'chevron-down' : 'chevron-up'} size={18} color={palette.muted} />
        <Text variant="caption" color="text2" numberOfLines={1} style={styles.foldText}>
          {folded ? `${senderName(sender)}: ${subject}` : 'Hide details'}
        </Text>
      </Pressable>
      <View style={styles.page}>
        <MessageBody html={body.html} empty={body.empty} paper={body.paper} />
      </View>
      <View style={[styles.actions, { borderTopColor: palette.border }]}>
        {isDraft ? (
          <Button
            label="Edit draft"
            icon="edit"
            onPress={() => {
              compose('draft');
            }}
            style={styles.action}
          />
        ) : (
          <>
            <Button
              label="Reply"
              icon="reply"
              variant="primary"
              onPress={() => {
                compose('reply');
              }}
              style={styles.action}
              testID="reader-reply"
            />
            <Button
              label="Reply all"
              icon="reply-all"
              variant="secondary"
              onPress={() => {
                compose('replyall');
              }}
              style={styles.action}
              testID="reader-replyall"
            />
            <Button
              label="Forward"
              icon="forward"
              variant="secondary"
              onPress={() => {
                compose('forward');
              }}
              style={styles.action}
              testID="reader-forward"
            />
          </>
        )}
      </View>

      <TrackerSheet
        visible={trackersOpen}
        scan={body.trackers}
        loaded={allowRemote}
        onClose={() => {
          setTrackersOpen(false);
        }}
      />
      <MoreSheet
        visible={moreOpen}
        onClose={() => {
          setMoreOpen(false);
        }}
        unread={header?.read === false}
        isJunk={folderType === 'junk'}
        canUnsubscribe={unsubscribe.eligible}
        onToggleRead={() => void actions.toggleRead()}
        onMove={() => {
          setMoveOpen(true);
        }}
        onJunk={() => {
          actions.junk();
        }}
        onUnsubscribe={() => void unsubscribe.start()}
        onSource={() => {
          setSourceOpen(true);
        }}
      />
      <FolderPicker
        visible={moveOpen}
        title="Move to folder"
        roots={roots}
        excludeId={folderId}
        onPick={(destination) => {
          setMoveOpen(false);
          actions.moveTo(destination);
        }}
        onClose={() => {
          setMoveOpen(false);
        }}
      />
      <SourceSheet
        visible={sourceOpen}
        mailbox={mailbox}
        uid={uid}
        folderId={folderId}
        onClose={() => {
          setSourceOpen(false);
        }}
      />
      <AttachmentViewer
        file={files.viewer}
        onClose={files.closeViewer}
        onShare={(file) => void files.share(file.entry)}
      />
      <Dialog
        visible={deleteOpen}
        title="Delete this message for good?"
        message="It is already in the Trash. Deleting it again removes it for good."
        confirmLabel="Delete message"
        confirmVariant="danger"
        onConfirm={() => {
          setDeleteOpen(false);
          actions.trash();
        }}
        onCancel={() => {
          setDeleteOpen(false);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { padding: space[4], gap: space[3] },
  loadingSender: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  loadingLines: { flex: 1, gap: space[2] },
  details: { padding: space[4], gap: space[3] },
  hidden: { display: 'none' },
  fold: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[4],
    borderTopWidth: HAIRLINE,
    borderBottomWidth: HAIRLINE,
  },
  foldText: { flex: 1 },
  page: { flex: 1 },
  actions: { flexDirection: 'row', gap: space[2], padding: space[2], borderTopWidth: HAIRLINE },
  action: { flex: 1, paddingHorizontal: space[2] },
});
