/**
 * Mail accounts and identities. Derived from UIxPreferences.m (_extractMainAccountSettings,
 * _validateAccount, _validateAccountIdentities, _updateAuxiliaryAccount), SoObjects/SOGo/SOGoUser.m
 * (_appendSystemMailAccountWithDelegatedIdentities builds AuxiliaryMailAccounts[0]), Account.service.js ($omit)
 * and AccountDialogController.js.
 *
 * AuxiliaryMailAccounts[0] is the system account (identities, force default identity, receipts, S/MIME options; its
 * delegates are read by the Sharing and delegation page); the other entries are external IMAP accounts.
 */
import { clone, flag, isEmail, toInt, truthy } from './util.js';

export const IDENTITY_KEYS = ['email', 'fullName', 'replyTo', 'signature', 'isDefault'];
export const RECEIPT_ACTIONS = ['ignore', 'send', 'ask'];
export const ENCRYPTIONS = ['none', 'ssl', 'tls'];
const DEFAULT_IMAP_PORT = { none: 143, ssl: 993, tls: 143 };
const DEFAULT_SMTP_PORT = { none: 25, ssl: 465, tls: 465 };

/** Identity as shown in the form; read-only identities (extra aliases, delegators) are not editable. */
function identityModel(identity) {
  return {
    fullName: identity.fullName ?? '',
    email: identity.email ?? '',
    replyTo: identity.replyTo ?? '',
    signature: identity.signature ?? '',
    isDefault: truthy(identity.isDefault),
  };
}

function receiptsModel(receipts) {
  const source = receipts ?? {};
  return {
    allow: source.receiptAction === 'allow',
    receiptNonRecipientAction: source.receiptNonRecipientAction ?? 'ignore',
    receiptOutsideDomainAction: source.receiptOutsideDomainAction ?? 'ignore',
    receiptAnyAction: source.receiptAnyAction ?? 'ignore',
  };
}

function receiptsPayload(model) {
  return {
    receiptAction: model.allow ? 'allow' : 'ignore',
    receiptNonRecipientAction: model.receiptNonRecipientAction,
    receiptOutsideDomainAction: model.receiptOutsideDomainAction,
    receiptAnyAction: model.receiptAnyAction,
  };
}

/** Main (system) account: identities, receipts and S/MIME behaviour. */
export function buildMainAccountModel(defaults) {
  const account = (defaults.AuxiliaryMailAccounts ?? [])[0] ?? {};
  const identities = Array.isArray(account.identities) ? account.identities : [];
  return {
    name: account.name ?? '',
    identities: identities.filter((identity) => !identity.isReadOnly).map(identityModel),
    readOnlyIdentityCount: identities.filter((identity) => identity.isReadOnly).length,
    forceDefaultIdentity: truthy(account.forceDefaultIdentity),
    receipts: receiptsModel(account.receipts),
    security: account.security ? { alwaysSign: truthy(account.security.alwaysSign), alwaysEncrypt: truthy(account.security.alwaysEncrypt) } : null,
  };
}

/** Identities as sent to the server (Account.$omit): only the known keys, only editable ones. */
function identitiesPayload(identities) {
  return identities.map((identity) => {
    const out = { email: identity.email.trim(), fullName: identity.fullName.trim(), signature: identity.signature };
    if (identity.replyTo.trim() !== '') out.replyTo = identity.replyTo.trim();
    if (identity.isDefault) out.isDefault = true;
    return out;
  });
}

function withoutForce(account, identities, force) {
  if (force && identities.some((identity) => identity.isDefault)) account.forceDefaultIdentity = true;
  else delete account.forceDefaultIdentity;
}

/**
 * Raw editable identities of an account object are replaced; read-only identities are dropped exactly like
 * Account.$omit does (the server re-adds the system identities).
 */
export function applyMainAccount(defaults, model) {
  const accounts = Array.isArray(defaults.AuxiliaryMailAccounts) ? defaults.AuxiliaryMailAccounts : [{}];
  const account = accounts[0] ?? {};
  account.identities = identitiesPayload(model.identities);
  withoutForce(account, model.identities, model.forceDefaultIdentity);
  account.receipts = receiptsPayload(model.receipts);
  if (model.security) {
    account.security = { ...account.security, alwaysSign: flag(model.security.alwaysSign), alwaysEncrypt: flag(model.security.alwaysEncrypt) };
  }
  accounts[0] = account;
  defaults.AuxiliaryMailAccounts = accounts;
}

/** A blank external account, as PreferencesController.addMailAccount creates it. */
export function newExternalAccount() {
  return {
    name: '',
    serverName: '',
    port: '',
    encryption: 'none',
    smtpServerName: '',
    smtpPort: '',
    smtpEncryption: 'none',
    smtpAuth: false,
    userName: '',
    password: '',
    passwordStored: false,
    originalServerName: '',
    originalUserName: '',
    identities: [{ fullName: '', email: '', replyTo: '', signature: '', isDefault: false }],
    forceDefaultIdentity: false,
    receipts: receiptsModel(null),
    readOnly: false,
    isNew: true,
    extra: {},
  };
}

const EXTERNAL_KNOWN = new Set([
  'id', 'name', 'serverName', 'port', 'smtpServerName', 'smtpPort', 'smtpEncryption', 'smtpAuth', 'userName', 'password',
  'encryption', 'replyTo', 'identities', 'mailboxes', 'forceDefaultIdentity', 'receipts', 'security', 'isNew', 'readOnly',
]);

function portText(value) {
  const port = toInt(value, 0);
  return port > 0 ? String(port) : '';
}

/** External accounts (AuxiliaryMailAccounts[1..]) as editable models. */
export function buildExternalAccounts(defaults) {
  return (defaults.AuxiliaryMailAccounts ?? []).slice(1).map((raw) => ({
    ...newExternalAccount(),
    name: raw.name ?? '',
    serverName: raw.serverName ?? '',
    port: portText(raw.port),
    encryption: raw.encryption ?? 'none',
    smtpServerName: raw.smtpServerName ?? '',
    smtpPort: portText(raw.smtpPort),
    smtpEncryption: raw.smtpEncryption ?? 'none',
    smtpAuth: truthy(raw.smtpAuth),
    userName: raw.userName ?? '',
    password: typeof raw.password === 'string' ? raw.password : '',
    passwordStored: raw.password !== undefined && raw.password !== null && raw.password !== '',
    originalServerName: raw.serverName ?? '',
    originalUserName: raw.userName ?? '',
    identities: (Array.isArray(raw.identities) ? raw.identities : []).filter((identity) => !identity.isReadOnly).map(identityModel),
    forceDefaultIdentity: truthy(raw.forceDefaultIdentity),
    receipts: receiptsModel(raw.receipts),
    readOnly: truthy(raw.readOnly),
    isNew: false,
    extra: clone(Object.fromEntries(Object.entries(raw).filter(([key]) => !EXTERNAL_KNOWN.has(key)))),
    security: raw.security ?? null,
  }));
}

/**
 * Account as sent to the server. A password the person did not retype is left out so the server keeps the stored
 * one (UIxPreferences.m _updateAuxiliaryAccount "Use previous password if none is provided").
 */
export function externalAccountPayload(account) {
  const out = {
    ...account.extra,
    name: account.name.trim(),
    serverName: account.serverName.trim(),
    port: account.port === '' ? null : toInt(account.port, 0),
    encryption: account.encryption,
    smtpServerName: account.smtpServerName.trim(),
    smtpPort: account.smtpPort === '' ? null : toInt(account.smtpPort, 0),
    smtpEncryption: account.smtpEncryption,
    smtpAuth: flag(account.smtpAuth),
    userName: account.userName.trim(),
    identities: identitiesPayload(account.identities),
    receipts: receiptsPayload(account.receipts),
  };
  if (account.readOnly) out.readOnly = true;
  if (account.password !== '') out.password = account.password;
  if (account.security) out.security = account.security;
  withoutForce(out, account.identities, account.forceDefaultIdentity);
  return out;
}

/** Writes the external accounts after the (already applied) main account. */
export function applyExternalAccounts(defaults, accounts) {
  const main = Array.isArray(defaults.AuxiliaryMailAccounts) ? defaults.AuxiliaryMailAccounts[0] : undefined;
  defaults.AuxiliaryMailAccounts = [main ?? {}, ...accounts.map(externalAccountPayload)];
}

/** Size check from AccountDialogController.save(): the stored profile has a size limit (CDefaultsSize). */
export function accountTooLarge(account, maxSize) {
  return Number(maxSize) > 0 && JSON.stringify(externalAccountPayload(account)).length > Number(maxSize);
}

/**
 * Identity rules of UIxPreferences.m _validateAccountIdentities: name and email are required. `customFrom`
 * is false when the server forbids custom From addresses (then only the user's own addresses are allowed).
 */
export function validateIdentities(identities, { customFrom, allowedEmails, prefix }) {
  const errors = {};
  if (identities.length === 0) errors[`${prefix}.identities`] = 'Add at least one identity.';
  identities.forEach((identity, index) => {
    const at = `${prefix}.identities.${index}`;
    if (identity.fullName.trim() === '') errors[`${at}.fullName`] = 'Enter a name.';
    if (!isEmail(identity.email)) errors[`${at}.email`] = 'Enter a valid email address.';
    else if (!customFrom && allowedEmails.length > 0 && !allowedEmails.some((address) => address.toLowerCase() === identity.email.trim().toLowerCase())) {
      errors[`${at}.email`] = 'The server only allows your own addresses here.';
    }
    if (identity.replyTo.trim() !== '' && !isEmail(identity.replyTo)) errors[`${at}.replyTo`] = 'Enter a valid email address.';
  });
  return errors;
}

/** Rules of UIxPreferences.m _validateAccount plus the port range of the dialog. */
export function validateExternalAccount(account, customFrom, allowedEmails) {
  const errors = {};
  if (account.name.trim() === '') errors.name = 'Enter an account name.';
  if (account.serverName.trim() === '') errors.serverName = 'Enter the server name.';
  if (account.userName.trim() === '') errors.userName = 'Enter the user name.';
  for (const field of ['port', 'smtpPort']) {
    const value = account[field];
    if (value !== '' && !(Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 65535)) errors[field] = 'Enter a port from 1 to 65535.';
  }
  const credentialsChanged = account.serverName.trim() !== account.originalServerName || account.userName.trim() !== account.originalUserName;
  if (!account.isNew && account.passwordStored && credentialsChanged && account.password === '') {
    errors.password = 'Enter the password again: the stored one only applies to the same server and user name.';
  }
  Object.assign(errors, validateIdentities(account.identities, { customFrom, allowedEmails, prefix: 'account' }));
  return errors;
}

/** Default port placeholder for an encryption choice. */
export function defaultPort(kind, encryption) {
  return (kind === 'smtp' ? DEFAULT_SMTP_PORT : DEFAULT_IMAP_PORT)[encryption] ?? DEFAULT_IMAP_PORT.none;
}

/** Marks one identity as the default (or clears it) and clears the others, like setDefaultIdentity(). */
export function toggleDefaultIdentity(identities, index) {
  identities.forEach((identity, position) => {
    identity.isDefault = position === index ? !identity.isDefault : false;
  });
}
