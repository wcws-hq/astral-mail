import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ConfigError } from './config.ts';
import { isValidEncryptionKey } from './schedule-crypto.ts';

const DEFAULT_RESUME_DAYS = 30;
const MAX_RESUME_DAYS = 90;
const MAX_FINGERPRINTS = 8;
const DEFAULT_MAX_IMAP_CONNECTIONS = 64;
const DEFAULT_CONCURRENT_POLLS = 3;
const APNS_KEY_ID = /^[A-Z0-9]{10}$/;
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
// eslint-disable-next-line security/detect-unsafe-regex -- a fixed-length pattern of 32 byte pairs; no input can make it backtrack
const SHA256_FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

/** The environment variables of the phone app support. They are spread into the main schema in config.ts. */
export const mobileShape = {
  MOBILE_DEVICE_STORE_PATH: z.string().min(1).optional(),
  MOBILE_PUSH_ENABLED: flag,
  MOBILE_MAX_IMAP_CONNECTIONS: z.coerce.number().int().positive().default(DEFAULT_MAX_IMAP_CONNECTIONS),
  MOBILE_MAX_CONCURRENT_POLLS: z.coerce.number().int().positive().optional(),
  APNS_KEY_ID: z.string().regex(APNS_KEY_ID, 'must be the 10 character key id from your Apple developer account').optional(),
  APNS_TEAM_ID: z.string().regex(APNS_KEY_ID, 'must be the 10 character team id from your Apple developer account').optional(),
  APNS_BUNDLE_ID: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/, 'must be the bundle id of the iOS app')
    .optional(),
  APNS_KEY: z.string().optional(),
  APNS_KEY_FILE: z.string().optional(),
  APNS_ENVIRONMENT: z.enum(['production', 'sandbox']).default('production'),
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
  FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
  MOBILE_IOS_APP_ID: z
    .string()
    .regex(/^[A-Z0-9]{10}\.[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/, 'must be the team id, a dot and the bundle id, for example ABCDE12345.com.example.mail')
    .optional(),
  MOBILE_ANDROID_PACKAGE: z
    .string()
    .max(155)
    .refine(
      (name) => name.includes('.') && name.split('.').every((part) => /^[A-Za-z][A-Za-z0-9_]*$/.test(part)),
      'must be the Android application id, for example com.example.mail',
    )
    .optional(),
  MOBILE_ANDROID_SHA256_FINGERPRINTS: z.string().optional(),
  MOBILE_RESUME_STORE_PATH: z.string().min(1).optional(),
  MOBILE_RESUME_ENCRYPTION_KEY: z.string().refine(isValidEncryptionKey, 'must be base64 of exactly 32 bytes (openssl rand -base64 32)').optional(),
  MOBILE_RESUME_DAYS: z.coerce.number().int().min(1).max(MAX_RESUME_DAYS).default(DEFAULT_RESUME_DAYS),
};

export type MobileValues = z.infer<z.ZodObject<typeof mobileShape>>;

/** The token based APNs key and where to send. The key never leaves the server: do not log or return it. */
export interface ApnsConfig {
  readonly keyId: string;
  readonly teamId: string;
  readonly bundleId: string;
  readonly key: string;
  readonly environment: 'production' | 'sandbox';
}

/** A Google service account that may send through FCM HTTP v1. The private key never leaves the server. */
export interface FcmConfig {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly privateKeyId: string | undefined;
  readonly tokenUri: string;
}

export interface AssociationConfig {
  /** TEAMID.bundleid of the iOS app, or undefined. */
  readonly iosAppId: string | undefined;
  readonly androidPackage: string | undefined;
  /** Upper case, colon separated SHA-256 fingerprints of the app's signing certificates. */
  readonly androidFingerprints: readonly string[];
}

export interface MobileConfig {
  /** File that holds the registered phones. Without it there are no device routes. */
  readonly storePath: string | undefined;
  /** SCHEDULE_ENCRYPTION_KEY, the key that seals push tokens in the device file. */
  readonly encryptionKey: string | undefined;
  /** MOBILE_PUSH_ENABLED was set. */
  readonly pushRequested: boolean;
  readonly apns: ApnsConfig | undefined;
  readonly fcm: FcmConfig | undefined;
  /** Push was asked for and at least one provider is configured: the change watcher runs and notifications are sent. */
  readonly pushActive: boolean;
  readonly limits: {
    /** Most IMAP connections the watcher holds open at once, idle and polling together. */
    readonly maxImapConnections: number;
    /** Most mailbox or DAV checks that run at the same time. */
    readonly maxConcurrentPolls: number;
  };
  readonly association: AssociationConfig;
  /** Phones that stay signed in (resumable sessions); undefined when MOBILE_RESUME_STORE_PATH and MOBILE_RESUME_ENCRYPTION_KEY are not both set. */
  readonly resume: ResumeConfig | undefined;
}

/** The sealed store behind "stay signed in on this phone". The key never leaves the server: do not log or return it. */
interface ResumeConfig {
  readonly storePath: string;
  /** Base64 of 32 bytes. */
  readonly encryptionKey: string;
  /** A phone that is not used for this long must sign in again. Every use starts the period again, up to 180 days in all. */
  readonly days: number;
}

export interface MobileContext {
  readonly isProduction: boolean;
  readonly scheduledSendEnabled: boolean;
  readonly imapConfigured: boolean;
  /** SCHEDULE_ENCRYPTION_KEY, already checked. */
  readonly encryptionKey: string | undefined;
  readonly maxLoginFailuresGlobal: number;
  readonly fail: (variable: string, reason: string) => ConfigError;
}

/** Text of a secret file or variable, with the error naming the variable and never the content. */
function secretText(inline: string | undefined, inlineName: string, file: string | undefined, fileName: string, fail: MobileContext['fail']): string | undefined {
  if (inline !== undefined && file !== undefined) throw fail(fileName, `set either ${inlineName} or ${fileName}, not both`);
  if (file === undefined) return inline;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
    return readFileSync(file, 'utf8');
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown';
    throw fail(fileName, `cannot read the file (${code})`);
  }
}

function apnsConfig(values: MobileValues, context: MobileContext): ApnsConfig | undefined {
  const { fail } = context;
  const pem = secretText(values.APNS_KEY, 'APNS_KEY', values.APNS_KEY_FILE, 'APNS_KEY_FILE', fail);
  const given = [values.APNS_KEY_ID, values.APNS_TEAM_ID, values.APNS_BUNDLE_ID, pem].filter((value) => value !== undefined).length;
  if (given === 0) return undefined;
  if (values.APNS_KEY_ID === undefined) throw fail('APNS_KEY_ID', 'required when any APNs setting is given');
  if (values.APNS_TEAM_ID === undefined) throw fail('APNS_TEAM_ID', 'required when any APNs setting is given');
  if (values.APNS_BUNDLE_ID === undefined) throw fail('APNS_BUNDLE_ID', 'required when any APNs setting is given');
  if (pem === undefined) throw fail('APNS_KEY', 'required when any APNs setting is given (the .p8 file as text, or APNS_KEY_FILE with its path)');
  const key = pem.replaceAll('\\n', '\n').trim();
  if (!isApplePushKey(key)) throw fail(values.APNS_KEY_FILE === undefined ? 'APNS_KEY' : 'APNS_KEY_FILE', 'must be the PKCS#8 PEM of an Apple push key (an ES256, P-256 private key)');
  return { keyId: values.APNS_KEY_ID, teamId: values.APNS_TEAM_ID, bundleId: values.APNS_BUNDLE_ID, key, environment: values.APNS_ENVIRONMENT };
}

function isApplePushKey(pem: string): boolean {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

function isRsaKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}

const serviceAccount = z.looseObject({
  type: z.literal('service_account'),
  project_id: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  client_email: z.email(),
  private_key: z.string().min(1),
  private_key_id: z.string().min(1).max(128).optional(),
  token_uri: z.url().default(GOOGLE_TOKEN_URI),
});

function fcmConfig(values: MobileValues, context: MobileContext): FcmConfig | undefined {
  const { fail } = context;
  const text = secretText(values.FCM_SERVICE_ACCOUNT_JSON, 'FCM_SERVICE_ACCOUNT_JSON', values.FCM_SERVICE_ACCOUNT_FILE, 'FCM_SERVICE_ACCOUNT_FILE', fail);
  if (text === undefined) return undefined;
  const variable = values.FCM_SERVICE_ACCOUNT_FILE === undefined ? 'FCM_SERVICE_ACCOUNT_JSON' : 'FCM_SERVICE_ACCOUNT_FILE';
  let parsed: z.infer<typeof serviceAccount>;
  try {
    parsed = serviceAccount.parse(JSON.parse(text));
  } catch {
    throw fail(variable, 'must be the JSON key file of a Google service account (type, project_id, client_email and private_key)');
  }
  if (!isRsaKey(parsed.private_key)) throw fail(variable, 'private_key must be the RSA private key of the service account');
  if (context.isProduction && !parsed.token_uri.startsWith('https://')) throw fail(variable, 'token_uri must use https in production');
  return { projectId: parsed.project_id, clientEmail: parsed.client_email, privateKey: parsed.private_key, privateKeyId: parsed.private_key_id, tokenUri: parsed.token_uri };
}

function associationConfig(values: MobileValues, fail: MobileContext['fail']): AssociationConfig {
  const fingerprints: string[] = [];
  for (const raw of (values.MOBILE_ANDROID_SHA256_FINGERPRINTS ?? '').split(',')) {
    const entry = raw.trim().toUpperCase();
    if (entry === '') continue;
    if (!SHA256_FINGERPRINT.test(entry)) throw fail('MOBILE_ANDROID_SHA256_FINGERPRINTS', 'each entry must be a SHA-256 certificate fingerprint of 32 colon separated hex bytes, entries separated by commas');
    if (!fingerprints.includes(entry)) fingerprints.push(entry);
  }
  if (fingerprints.length > MAX_FINGERPRINTS) throw fail('MOBILE_ANDROID_SHA256_FINGERPRINTS', `at most ${MAX_FINGERPRINTS} fingerprints`);
  if (values.MOBILE_ANDROID_PACKAGE !== undefined && fingerprints.length === 0) {
    throw fail('MOBILE_ANDROID_SHA256_FINGERPRINTS', 'required when MOBILE_ANDROID_PACKAGE is set (Android only trusts the app for the fingerprints named here)');
  }
  if (values.MOBILE_ANDROID_PACKAGE === undefined && fingerprints.length > 0) {
    throw fail('MOBILE_ANDROID_PACKAGE', 'required when MOBILE_ANDROID_SHA256_FINGERPRINTS is set');
  }
  return { iosAppId: values.MOBILE_IOS_APP_ID, androidPackage: values.MOBILE_ANDROID_PACKAGE, androidFingerprints: fingerprints };
}

/**
 * Resolves the phone app settings. Settings that are switched on but cannot work safely stop the server from starting, and the
 * error names the variable, never its value. Push that is asked for without a provider is not an error: the routes work,
 * nothing is sent, and the status route says so.
 */
export function resolveMobile(values: MobileValues, context: MobileContext): MobileConfig {
  const { fail } = context;
  const providerVariables = [
    'APNS_KEY_ID',
    'APNS_TEAM_ID',
    'APNS_BUNDLE_ID',
    'APNS_KEY',
    'APNS_KEY_FILE',
    'FCM_SERVICE_ACCOUNT_JSON',
    'FCM_SERVICE_ACCOUNT_FILE',
  ] as const;
  const association = associationConfig(values, fail);
  const resume = resumeConfig(values, fail);
  const pushRequested = values.MOBILE_PUSH_ENABLED;
  if (!pushRequested) {
    const stray = providerVariables.find((name) => values[name] !== undefined);
    if (stray !== undefined) throw fail(stray, 'only used when MOBILE_PUSH_ENABLED=true; remove it otherwise');
  }
  if (values.MOBILE_DEVICE_STORE_PATH === undefined && !pushRequested) {
    return { storePath: undefined, encryptionKey: context.encryptionKey, pushRequested, apns: undefined, fcm: undefined, pushActive: false, limits: limitsOf(values, context), association, resume };
  }
  if (values.MOBILE_DEVICE_STORE_PATH === undefined) {
    throw fail('MOBILE_DEVICE_STORE_PATH', 'required when MOBILE_PUSH_ENABLED=true (a file on a persistent volume, for example /data/mobile-devices.json)');
  }
  if (context.isProduction && context.encryptionKey === undefined) {
    throw fail('SCHEDULE_ENCRYPTION_KEY', 'required in production when MOBILE_DEVICE_STORE_PATH is set: it seals the push tokens (openssl rand -base64 32)');
  }
  if (pushRequested && !context.scheduledSendEnabled) {
    throw fail('MOBILE_PUSH_ENABLED', 'needs SCHEDULED_SEND_ENABLED=true: the change watcher uses the same background access app password');
  }
  if (pushRequested && !context.imapConfigured) {
    throw fail('IMAP_HOST', 'required when MOBILE_PUSH_ENABLED=true (the watcher listens to the mailbox over IMAP)');
  }
  const apns = pushRequested ? apnsConfig(values, context) : undefined;
  const fcm = pushRequested ? fcmConfig(values, context) : undefined;
  return {
    storePath: values.MOBILE_DEVICE_STORE_PATH,
    encryptionKey: context.encryptionKey,
    pushRequested,
    apns,
    fcm,
    pushActive: pushRequested && (apns !== undefined || fcm !== undefined),
    limits: limitsOf(values, context),
    association,
    resume,
  };
}

function resumeConfig(values: MobileValues, fail: MobileContext['fail']): ResumeConfig | undefined {
  const { MOBILE_RESUME_STORE_PATH: storePath, MOBILE_RESUME_ENCRYPTION_KEY: encryptionKey } = values;
  if (storePath === undefined && encryptionKey === undefined) return undefined;
  if (storePath === undefined) throw fail('MOBILE_RESUME_STORE_PATH', 'required when MOBILE_RESUME_ENCRYPTION_KEY is set (a file on a persistent volume, for example /data/mobile-resume.json)');
  if (encryptionKey === undefined) throw fail('MOBILE_RESUME_ENCRYPTION_KEY', 'required when MOBILE_RESUME_STORE_PATH is set (openssl rand -base64 32)');
  if (values.MOBILE_DEVICE_STORE_PATH === undefined) throw fail('MOBILE_DEVICE_STORE_PATH', 'required when staying signed in is configured (MOBILE_RESUME_*)');
  return { storePath, encryptionKey, days: values.MOBILE_RESUME_DAYS };
}

function limitsOf(values: MobileValues, context: MobileContext): MobileConfig['limits'] {
  // Every check logs in once, and the sign-in throttle counts a login as a failure until it succeeds. Keeping the checks that
  // run together below its global limit leaves room for people signing in.
  const ceiling = Math.max(1, context.maxLoginFailuresGlobal - 1);
  const maxConcurrentPolls = values.MOBILE_MAX_CONCURRENT_POLLS ?? Math.min(DEFAULT_CONCURRENT_POLLS, ceiling);
  if (maxConcurrentPolls > ceiling) {
    throw context.fail('MOBILE_MAX_CONCURRENT_POLLS', `must be below LOGIN_MAX_FAILURES_GLOBAL (at most ${ceiling} with the current settings), so background checks never use up the sign-in allowance`);
  }
  return { maxImapConnections: values.MOBILE_MAX_IMAP_CONNECTIONS, maxConcurrentPolls };
}
