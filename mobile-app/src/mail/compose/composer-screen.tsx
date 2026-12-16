/** The composer: header with Send, the fields, the body and the toolbar. State and actions live in use-composer.ts. */
import { router, Stack } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Animated from 'react-native-reanimated';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type ScrollViewInstance,
  type TextInputInstance,
} from 'react-native';
import { useConnectivity } from '@/core/connectivity';
import { useSession } from '@/auth/session-store';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, space } from '@/theme/tokens';
import { Banner, Button, Dialog, Header, Icon, IconButton, KeyboardPinned, Screen, Text, toast, useMotion } from '@/ui';
import { useAccounts } from '../queries';
import { PRIORITIES } from '../compose-model';
import { effectiveTimeZone, shortSendTime } from '../compose-schedule';
import { makeFormatter, type FormatDefaults } from '../format';
import { AttachmentList } from './attachment-list';
import { FieldRow } from './field-row';
import { identitiesFor } from './identity';
import type { OpenedDraft } from './open-draft';
import { pickDocuments, pickFromLibrary, takePhoto, type PickResult } from './pick-files';
import { RecipientField, type RecipientFieldHandle } from './recipient-field';
import type { ComposeMode } from './route';
import { ScheduleSheet } from './schedule-sheet';
import { IdentitySheet, OptionsSheet } from './simple-sheets';
import { SnippetsSheet } from './snippets-sheet';
import { insertSnippet, type Snippet } from './snippets';
import { useComposer, type SendOptions } from './use-composer';

interface ComposerScreenProps {
  opened: OpenedDraft;
  mode: ComposeMode;
  outboxId?: string | undefined;
  defaults: Record<string, unknown>;
}

type Panel = 'identity' | 'snippets' | 'options' | 'schedule' | null;
type Question = 'close' | 'subject' | 'attachments' | null;
type Intent = 'send' | 'schedule';

const TITLES: Record<ComposeMode, string> = {
  new: 'New message',
  reply: 'Reply',
  replyall: 'Reply all',
  forward: 'Forward',
  draft: 'Edit draft',
};

/** Height of a field row: one 40 point line with 4 points above and below. */
const ROW = 48;

const leave = (): void => {
  if (router.canGoBack()) router.back();
  else router.replace('/');
};

export function ComposerScreen({ opened, mode, outboxId, defaults }: ComposerScreenProps) {
  const { palette } = useTheme();
  const motion = useMotion();
  const offline = useConnectivity((state) => state.offline);
  const scheduledSend = useSession((state) => state.session?.scheduledSend === true);
  const scheduleMaxHours = useSession((state) => state.session?.scheduleMaxHours ?? 168);
  const accounts = useAccounts().data;

  const toRef = useRef<RecipientFieldHandle>(null);
  const ccRef = useRef<RecipientFieldHandle>(null);
  const bccRef = useRef<RecipientFieldHandle>(null);
  const commitPending = useCallback((): boolean => {
    // Every field commits, so each shows its own error.
    const results = [toRef, ccRef, bccRef].map((ref) => ref.current?.commit() ?? true);
    return results.every(Boolean);
  }, []);
  const composer = useComposer({ opened, mode, outboxId, defaults, commitPending });
  const { model, requestClose, markClosed } = composer;

  const scroller = useRef<ScrollViewInstance>(null);
  const subjectInput = useRef<TextInputInstance>(null);
  const bodyInput = useRef<TextInputInstance>(null);
  const selection = useRef({ start: model.text.length, end: model.text.length });
  const [caret, setCaret] = useState<{ start: number; end: number } | undefined>(
    opened.caret === null ? undefined : { start: opened.caret, end: opened.caret },
  );
  const [showCc, setShowCc] = useState(model.cc.length > 0);
  const [showBcc, setShowBcc] = useState(model.bcc.length > 0);
  const [panel, setPanel] = useState<Panel>(null);
  const [question, setQuestion] = useState<Question>(null);
  const [closing, setClosing] = useState(false);
  const [intent, setIntent] = useState<Intent>('send');
  const choices = useRef<SendOptions>({});
  const focusTo = opened.caret === null && model.to.length === 0;

  const formatter = useMemo(() => makeFormatter(defaults as FormatDefaults), [defaults]);
  const timeZone = effectiveTimeZone(formatter.timeZone);
  const options = identitiesFor(composer.identities, opened.draft?.accountId ?? '0');
  const forced = Boolean(
    accounts?.find((account) => account.id === (opened.draft?.accountId ?? '0'))?.forceDefaultIdentity,
  );
  const canChooseIdentity = options.length > 1 && !forced;

  const finish = useCallback((): void => {
    markClosed();
    leave();
  }, [markClosed]);

  const close = useCallback((): void => {
    if (requestClose() === 'close') leave();
    else setQuestion('close');
  }, [requestClose]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [close]);

  const runSend = async (extra: SendOptions = {}): Promise<void> => {
    choices.current = { ...choices.current, ...extra };
    const outcome = await composer.send(choices.current);
    switch (outcome.type) {
      case 'confirm-subject':
        setIntent('send');
        setQuestion('subject');
        return;
      case 'confirm-attachments':
        setQuestion('attachments');
        return;
      case 'stay':
        return;
      case 'sent':
        toast('Message sent');
        break;
      case 'queued':
        toast('You are offline. Your message is in the outbox and will be sent when you are back online.', {
          actionLabel: 'Open outbox',
          onAction: () => {
            router.push('/outbox');
          },
        });
        break;
      case 'held':
        break;
    }
    choices.current = {};
    leave();
  };

  const startSchedule = (extra: SendOptions = {}): void => {
    choices.current = { ...choices.current, ...extra };
    const blocked = composer.check(choices.current);
    if (blocked?.type === 'confirm-subject') {
      setIntent('schedule');
      setQuestion('subject');
      return;
    }
    if (blocked) return;
    setPanel('schedule');
  };

  const addFromPicker = async (pick: () => Promise<PickResult>): Promise<void> => {
    const result = await pick();
    if ('problem' in result) toast(result.problem, { tone: 'error' });
    else composer.addFiles(result.files);
  };

  const insert = (snippet: Snippet): void => {
    const result = insertSnippet(snippet, model.text, model.subject, selection.current);
    composer.update({ text: result.text, subject: result.subject });
    selection.current = { start: result.caret, end: result.caret };
    setCaret({ start: result.caret, end: result.caret });
  };

  const send = (
    <Button
      label="Send"
      icon="send"
      variant="accent"
      onPress={() => {
        choices.current = {};
        void runSend();
      }}
      loading={composer.busy}
      disabled={composer.uploading}
      accessibilityHint={composer.uploading ? 'Waiting for attachments to finish uploading' : undefined}
    />
  );

  const toolbar = (
    <View accessibilityRole="toolbar" accessibilityLabel="Message tools" style={styles.toolbar}>
      <IconButton
        icon="paperclip"
        label="Attach a file"
        onPress={() => {
          void addFromPicker(pickDocuments);
        }}
      />
      <IconButton
        icon="image"
        label="Attach a photo from your library"
        onPress={() => {
          void addFromPicker(pickFromLibrary);
        }}
      />
      <IconButton
        icon="camera"
        label="Take a photo"
        onPress={() => {
          void addFromPicker(takePhoto);
        }}
      />
      <IconButton
        icon="file-text"
        label="Insert a snippet"
        onPress={() => {
          setPanel('snippets');
        }}
      />
      {scheduledSend ? (
        <IconButton
          icon="clock"
          label="Schedule send"
          disabled={composer.uploading || composer.busy}
          onPress={() => {
            startSchedule();
          }}
        />
      ) : null}
      <View style={styles.fill} />
      <IconButton
        icon="sliders"
        label={`Message options, priority ${PRIORITIES.find((item) => item.level === model.priority)?.label ?? 'Normal'}`}
        onPress={() => {
          setPanel('options');
        }}
      />
    </View>
  );

  return (
    <Screen bottomInset={false} style={styles.column} testID="composer">
      <Stack.Screen options={{ gestureEnabled: !composer.dirty }} />
      <Header left={<IconButton icon="x" label="Close" onPress={close} />} right={send}>
        <View style={styles.title}>
          <Text variant="heading" numberOfLines={1} accessibilityRole="header">
            {TITLES[mode]}
          </Text>
          <Text variant="caption" color="muted" accessibilityLiveRegion="polite" numberOfLines={1}>
            {composer.statusText}
          </Text>
        </View>
      </Header>
      <KeyboardPinned footer={toolbar} testID="composer-body">
        <ScrollView
          ref={scroller}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          style={styles.fill}
          contentContainerStyle={styles.scrollContent}
        >
          {offline ? (
            <Banner
              tone="warning"
              icon="info"
              text="You are offline. You can keep writing: Send puts the message in your outbox until you are back online."
            />
          ) : null}
          {composer.simplified ? (
            <Banner
              icon="info"
              text="This draft had formatting. It is edited as plain text, so formatting is simplified."
            />
          ) : null}
          {composer.error ? (
            <Banner tone="error" icon="alert-triangle" text={composer.error} testID="compose-error" />
          ) : null}

          <FieldRow label="From">
            {canChooseIdentity ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`From: ${composer.identity?.full ?? model.from}`}
                accessibilityHint="Choose who the message is from"
                onPress={() => {
                  setPanel('identity');
                }}
                style={styles.from}
              >
                <Text numberOfLines={1} style={styles.fill}>
                  {composer.identity?.full ?? model.from}
                </Text>
                <Icon name="chevron-down" size={18} color={palette.text2} />
              </Pressable>
            ) : (
              <View
                style={styles.from}
                accessible
                accessibilityLabel={`From: ${composer.identity?.full ?? model.from}`}
              >
                <Text numberOfLines={1} color="text2">
                  {composer.identity?.full ?? model.from}
                </Text>
              </View>
            )}
          </FieldRow>

          <RecipientField
            ref={toRef}
            label="To"
            list={model.to}
            onChange={(list) => {
              composer.setRecipients('to', list);
            }}
            autoFocus={focusTo}
            placeholder="name@example.com"
            trailing={
              <View style={styles.toggles}>
                {showCc ? null : (
                  <ToggleButton
                    label="Cc"
                    onPress={() => {
                      setShowCc(true);
                    }}
                  />
                )}
                {showBcc ? null : (
                  <ToggleButton
                    label="Bcc"
                    onPress={() => {
                      setShowBcc(true);
                    }}
                  />
                )}
              </View>
            }
          />
          {showCc ? (
            <Animated.View entering={motion.entering} exiting={motion.exiting} layout={motion.layout}>
              <RecipientField
                ref={ccRef}
                label="Cc"
                list={model.cc}
                onChange={(list) => {
                  composer.setRecipients('cc', list);
                }}
                autoFocus={model.cc.length === 0}
              />
            </Animated.View>
          ) : null}
          {showBcc ? (
            <Animated.View entering={motion.entering} exiting={motion.exiting} layout={motion.layout}>
              <RecipientField
                ref={bccRef}
                label="Bcc"
                list={model.bcc}
                onChange={(list) => {
                  composer.setRecipients('bcc', list);
                }}
                autoFocus={model.bcc.length === 0}
              />
            </Animated.View>
          ) : null}

          <FieldRow label="Subject">
            <TextInput
              ref={subjectInput}
              accessibilityLabel="Subject"
              value={model.subject}
              onChangeText={(subject) => {
                composer.update({ subject });
              }}
              onSubmitEditing={() => {
                bodyInput.current?.focus();
              }}
              placeholder="What is this about?"
              placeholderTextColor={palette.muted}
              selectionColor={palette.accent}
              returnKeyType="next"
              maxFontSizeMultiplier={1.4}
              style={[styles.input, { color: palette.text, fontFamily: fontFamily.regular }]}
            />
          </FieldRow>

          <AttachmentList
            items={composer.attachments}
            onRemove={(id) => {
              void composer.removeAttachment(id);
            }}
            onRetry={composer.retryAttachment}
          />

          <TextInput
            ref={bodyInput}
            accessibilityLabel="Message"
            value={model.text}
            onChangeText={(text) => {
              composer.update({ text });
            }}
            onSelectionChange={(event) => {
              selection.current = event.nativeEvent.selection;
              setCaret(undefined);
            }}
            selection={caret}
            autoFocus={!focusTo}
            multiline
            scrollEnabled={false}
            onContentSizeChange={() => {
              // Typing at the end of a long message keeps the caret in view above the keyboard.
              if (selection.current.end >= model.text.length) scroller.current?.scrollToEnd({ animated: false });
            }}
            textAlignVertical="top"
            placeholder="Write your message"
            placeholderTextColor={palette.muted}
            selectionColor={palette.accent}
            maxFontSizeMultiplier={1.4}
            style={[styles.body, { color: palette.text, fontFamily: fontFamily.regular }]}
          />
        </ScrollView>
      </KeyboardPinned>

      <IdentitySheet
        visible={panel === 'identity'}
        identities={options}
        selected={composer.identity}
        onSelect={composer.chooseIdentity}
        onClose={() => {
          setPanel(null);
        }}
      />
      <SnippetsSheet
        visible={panel === 'snippets'}
        onClose={() => {
          setPanel(null);
        }}
        onInsert={insert}
      />
      <OptionsSheet
        visible={panel === 'options'}
        priority={model.priority}
        receipt={model.receipt}
        onPriority={(priority) => {
          composer.update({ priority });
        }}
        onReceipt={(receipt) => {
          composer.update({ receipt });
        }}
        onClose={() => {
          setPanel(null);
        }}
      />
      <ScheduleSheet
        visible={panel === 'schedule'}
        onClose={() => {
          setPanel(null);
        }}
        timeZone={timeZone}
        formatter={formatter}
        maxHours={scheduleMaxHours}
        offline={offline}
        onSchedule={async (sendAt) => {
          await composer.schedule(sendAt);
          setPanel(null);
          toast(`Scheduled for ${shortSendTime(sendAt, formatter, timeZone)}`);
          leave();
        }}
      />

      <Dialog
        visible={question === 'close'}
        title="Save this draft?"
        message="You have changes that are not saved."
        confirmLabel="Save draft"
        cancelLabel="Keep editing"
        confirmLoading={closing}
        onCancel={() => {
          setQuestion(null);
        }}
        onConfirm={() => {
          setClosing(true);
          void composer.save().then((saved) => {
            setClosing(false);
            if (!saved) return;
            setQuestion(null);
            finish();
          });
        }}
      >
        <Button
          label="Discard draft"
          variant="danger"
          fullWidth
          onPress={() => {
            void composer.discard().then((discarded) => {
              if (!discarded) return;
              setQuestion(null);
              toast('Draft discarded');
              leave();
            });
          }}
        />
      </Dialog>
      <Dialog
        visible={question === 'subject'}
        title="Send without a subject?"
        message="This message has no subject."
        confirmLabel={intent === 'schedule' ? 'Schedule anyway' : 'Send anyway'}
        cancelLabel="Add a subject"
        onCancel={() => {
          setQuestion(null);
          subjectInput.current?.focus();
        }}
        onConfirm={() => {
          setQuestion(null);
          if (intent === 'schedule') startSchedule({ subjectConfirmed: true });
          else void runSend({ subjectConfirmed: true });
        }}
      />
      <Dialog
        visible={question === 'attachments'}
        title="Attachments cannot wait for a connection"
        message="You are offline, so the files on this message cannot be sent yet. Send it without them, or keep editing and send it when you are back online."
        confirmLabel="Send without attachments"
        cancelLabel="Keep editing"
        onCancel={() => {
          setQuestion(null);
          choices.current = {};
        }}
        onConfirm={() => {
          setQuestion(null);
          void runSend({ withoutAttachments: true });
        }}
      />
    </Screen>
  );
}

function ToggleButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Add ${label} recipients`}
      onPress={onPress}
      style={styles.toggle}
    >
      <Text variant="label" color="accent">
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  /** On a tablet the composer is a centered column, not a line of text a metre wide. */
  column: { width: '100%', maxWidth: 760, alignSelf: 'center' },
  title: { flex: 1, paddingHorizontal: space[2] },
  from: { flexDirection: 'row', alignItems: 'center', gap: space[2], minHeight: ROW },
  toggles: { flexDirection: 'row' },
  toggle: { minWidth: MIN_TARGET, minHeight: MIN_TARGET, alignItems: 'center', justifyContent: 'center' },
  input: { minHeight: ROW, fontSize: 16, paddingVertical: 0 },
  scrollContent: { flexGrow: 1 },
  body: {
    flexGrow: 1,
    minHeight: 240,
    paddingHorizontal: space[4],
    paddingTop: space[3],
    paddingBottom: space[6],
    fontSize: 16,
    lineHeight: 24,
  },
  toolbar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space[2], paddingTop: space[1] },
});
