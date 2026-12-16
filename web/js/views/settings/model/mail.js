/**
 * Mail preferences (UIxPreferences.wox mailerPreferences.html, General tab; the Labels tab is model/labels.js).
 * Preferences.service.js / $omit semantics are kept: auto mark as read, compose window and font size use
 * enable flags that become -1 / a deleted key / 0 on the wire.
 */
import { flag, toInt, truthy } from './util.js';

const AUTO_MARK_DISABLED = -1;
const AUTO_MARK_IMMEDIATE = 0;
const DEFAULT_AUTO_MARK_SECONDS = 5;
const FLAG_KEYS = {
  subscribedOnly: 'SOGoMailShowSubscribedFoldersOnly',
  synchronizeOnlyDefaultFolders: 'SOGoMailSynchronizeOnlyDefaultFolders',
  fetchAllUnseenCount: 'SOGoMailFetchAllUnseenCountFolders',
  sortByThreads: 'SOGoMailSortByThreads',
  displayFullEmail: 'SOGoMailDisplayFullEmail',
  hideInlineAttachments: 'SOGoMailHideInlineAttachments',
  attachmentsAbove: 'SOGoMailDisplayAttachmentAbove',
  useSignatureOnNew: 'SOGoMailUseSignatureOnNew',
  useSignatureOnReply: 'SOGoMailUseSignatureOnReply',
  useSignatureOnForward: 'SOGoMailUseSignatureOnForward',
  addOutgoingAddresses: 'SOGoMailAddOutgoingAddresses',
};
const CHOICE_KEYS = {
  messageForwarding: ['SOGoMailMessageForwarding', 'inline'],
  replyPlacement: ['SOGoMailReplyPlacement', 'below'],
  signaturePlacement: ['SOGoMailSignaturePlacement', 'below'],
  composeMessageType: ['SOGoMailComposeMessageType', 'html'],
  remoteInlineImages: ['SOGoMailDisplayRemoteInlineImages', 'never'],
  selectedAddressBook: ['SOGoSelectedAddressBook', 'personal'],
};

/** @returns the editable mail model */
export function buildMailModel(defaults) {
  const model = {};
  for (const [field, key] of Object.entries(FLAG_KEYS)) model[field] = truthy(defaults[key]);
  for (const [field, [key, fallback]] of Object.entries(CHOICE_KEYS)) model[field] = defaults[key] ?? fallback;

  const delay = toInt(defaults.SOGoMailAutoMarkAsReadDelay, 0);
  model.autoMarkRead = {
    enabled: delay >= 0,
    mode: delay > 0 ? 'delay' : 'immediate',
    delay: delay > 0 ? delay : DEFAULT_AUTO_MARK_SECONDS,
  };
  const composeWindow = defaults.SOGoMailComposeWindow;
  model.composeWindowEnabled = composeWindow !== undefined && composeWindow !== null && composeWindow !== '';
  model.composeWindow = model.composeWindowEnabled ? composeWindow : 'popup';
  const fontSize = toInt(defaults.SOGoMailComposeFontSize, 0);
  model.fontSizeEnabled = fontSize > 0;
  model.fontSize = fontSize > 0 ? String(fontSize) : '';
  model.autoSaveMinutes = Math.max(0, toInt(defaults.SOGoMailAutoSave, 0));
  return model;
}

/** Writes the mail model into a copy of the defaults. `features.eas` gates the EAS-only option. */
export function applyMail(defaults, model, features) {
  for (const [field, key] of Object.entries(FLAG_KEYS)) {
    if (field === 'synchronizeOnlyDefaultFolders' && !features.eas) continue;
    defaults[key] = flag(model[field]);
  }
  for (const [field, [key]] of Object.entries(CHOICE_KEYS)) defaults[key] = model[field];

  const auto = model.autoMarkRead;
  if (!auto.enabled) defaults.SOGoMailAutoMarkAsReadDelay = AUTO_MARK_DISABLED;
  else defaults.SOGoMailAutoMarkAsReadDelay = auto.mode === 'immediate' ? AUTO_MARK_IMMEDIATE : Math.max(1, toInt(auto.delay, 1));

  if (model.composeWindowEnabled) defaults.SOGoMailComposeWindow = model.composeWindow;
  else delete defaults.SOGoMailComposeWindow;
  defaults.SOGoMailComposeFontSize = model.fontSizeEnabled ? toInt(model.fontSize, 0) : 0;
  defaults.SOGoMailAutoSave = model.autoSaveMinutes;
}

/** @returns {Record<string,string>} path to message */
export function validateMail(model) {
  const errors = {};
  if (model.autoMarkRead.enabled && model.autoMarkRead.mode === 'delay' && toInt(model.autoMarkRead.delay, 0) < 1) {
    errors['autoMarkRead.delay'] = 'Enter 1 second or more.';
  }
  if (model.fontSizeEnabled && model.fontSize === '') errors.fontSize = 'Choose a font size.';
  if (!Number.isInteger(model.autoSaveMinutes) || model.autoSaveMinutes < 0) errors.autoSaveMinutes = 'Enter 0 or a whole number of minutes.';
  return errors;
}
