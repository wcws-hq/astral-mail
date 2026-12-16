import { isIP } from 'node:net';
import { z } from 'zod';
import { mobileShape, resolveMobile, type MobileConfig } from './mobile-config.ts';
import { isValidEncryptionKey } from './schedule-crypto.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const SECOND_MS = 1_000;
const MEGABYTE = 1_048_576;
const MIN_SECRET_LENGTH = 32;
const MAX_SCHEDULE_HOURS = 720;
const MAX_PORT = 65_535;
const MAX_HOST_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const flag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

/** A DNS host name: dot-separated labels of letters, digits and inner hyphens. */
function isHostName(value: string): boolean {
  return (
    value.length <= MAX_HOST_LENGTH &&
    value.split('.').every((label) => label.length > 0 && label.length <= MAX_LABEL_LENGTH && /^[A-Za-z0-9-]+$/.test(label) && !label.startsWith('-') && !label.endsWith('-'))
  );
}

const portNumber = (fallback: number) => z.coerce.number().int().min(1).max(MAX_PORT).default(fallback);
const mailHost = z.string().refine((value) => isIP(value) !== 0 || isHostName(value), 'must be a host name or IP address, without a scheme or port');
const tlsMode = z.enum(['auto', 'implicit', 'starttls']).default('auto');

const schema = z.object({
  MAILCOW_URL: z.url(),
  MAILCOW_UI_URL: z.url().optional(),
  SESSION_SECRET: z.string().min(MIN_SECRET_LENGTH),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  PORT: positiveInt(3000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  COOKIE_SECURE: flag('true'),
  SESSION_IDLE_MINUTES: positiveInt(60),
  SESSION_MAX_HOURS: positiveInt(12),
  UPSTREAM_TIMEOUT_SECONDS: positiveInt(60),
  MAX_UPLOAD_MB: positiveInt(25),
  LOGIN_WINDOW_SECONDS: positiveInt(600),
  LOGIN_MAX_FAILURES_PER_IP: positiveInt(5),
  LOGIN_MAX_FAILURES_PER_USER: positiveInt(5),
  LOGIN_MAX_FAILURES_GLOBAL: positiveInt(6),
  SCHEDULED_SEND_ENABLED: flag('false'),
  SCHEDULE_MAX_HOURS: z.coerce.number().int().min(1).max(MAX_SCHEDULE_HOURS).default(168),
  SCHEDULE_STORE_PATH: z.string().optional(),
  SCHEDULE_ENCRYPTION_KEY: z.string().refine(isValidEncryptionKey, 'must be base64 of exactly 32 bytes (openssl rand -base64 32)').optional(),
  SCHEDULE_MAX_PENDING_PER_USER: positiveInt(20),
  SCHEDULE_MAX_MESSAGE_MB: positiveInt(25),
  SCHEDULE_MAX_TOTAL_MB: positiveInt(500),
  SMTP_HOST: mailHost.optional(),
  SMTP_PORT: portNumber(587),
  SMTP_SECURE: tlsMode,
  SMTP_TLS_REJECT_UNAUTHORIZED: flag('true'),
  IMAP_HOST: mailHost.optional(),
  IMAP_PORT: portNumber(993),
  IMAP_SECURE: tlsMode,
  IMAP_TLS_REJECT_UNAUTHORIZED: flag('true'),
  BACKGROUND_ACCESS_AUTO_SETUP: flag('false'),
  OFFLINE_AUTO_ENABLE: flag('false'),
  PASSKEYS_ENABLED: flag('false'),
  PASSKEY_STORE_PATH: z.string().optional(),
  PUBLIC_URL: z.url().optional(),
  PASSKEY_ORIGIN: z.url().optional(),
  PASSKEY_RP_ID: z.string().optional(),
  PASSKEY_EXTRA_ORIGINS: z.string().optional(),
  AUDIT_STORE_PATH: z.string().optional(),
  SIGNATURE_IMAGE_PATH: z.string().trim().min(1).optional(),
  MAILCOW_API_KEY: z
    .string()
    .regex(/^[A-Za-z0-9-]{16,128}$/, 'must be a mailcow API key (letters, digits and hyphens, 16 to 128 characters)')
    .optional(),
  MOBILE_EAS_HOST: z
    .string()
    .trim()
    .refine((value) => isIP(value) === 4 || isHostName(value), 'must be a plain host name or IPv4 address, without a scheme, port or brackets')
    .optional(),
  MOBILE_EAS_SSL: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  IMPORT_DEV_TARGETS: z.string().trim().optional(),
  ...mobileShape,
});

export interface Config {
  readonly mailcowOrigin: string;
  readonly mailcowUiUrl: string;
  readonly sessionSecret: string;
  readonly isProduction: boolean;
  readonly port: number;
  readonly trustProxyHops: number;
  readonly cookieSecure: boolean;
  readonly sessionIdleMs: number;
  readonly sessionMaxMs: number;
  readonly upstreamTimeoutMs: number;
  readonly maxUploadBytes: number;
  readonly login: {
    readonly windowMs: number;
    readonly maxPerIp: number;
    readonly maxPerUser: number;
    readonly maxGlobal: number;
  };
  readonly scheduledSend: ScheduledSendConfig;
  /** Public hosting of the images in email signatures. Off unless SIGNATURE_IMAGE_PATH is set. */
  readonly signatureImages: SignatureImagesConfig;
  /**
   * The https address of this site from PUBLIC_URL, the address mail programs fetch signature pictures from. Undefined when
   * PUBLIC_URL is not set or is not https; the web page then uses the address it was loaded from.
   */
  readonly publicOrigin: string | undefined;
  /**
   * mailcow API key (read-write) that lets this server create and delete the app passwords of the users who ask. Undefined
   * when MAILCOW_API_KEY is not set, which leaves the integration off. It never leaves the server: do not log or return it.
   */
  readonly mailcowApiKey: string | undefined;
  /**
   * What the iPhone profile for calendar and contacts (Exchange ActiveSync) points at, when MOBILE_EAS_HOST or MOBILE_EAS_SSL
   * say so: the host (lower case) and whether TLS is used. Undefined fields fall back to the host and scheme of MAILCOW_URL.
   */
  readonly easEndpoint: { readonly host: string | undefined; readonly ssl: boolean | undefined };
  /** The mail import (Settings, Import). It needs MAILCOW_API_KEY; the only setting of its own is for development. */
  readonly mailImport: {
    /** Where the import may connect although it is not a public IMAP server (IMPORT_DEV_TARGETS): a named host and port that a fake IMAP server of the dev stack answers instead. Always empty in production. */
    readonly devTargets: readonly { readonly host: string; readonly port: number; readonly connectHost: string; readonly connectPort: number }[];
  };
  /**
   * Whether signing in also sets up the person's app password in the background (BACKGROUND_ACCESS_AUTO_SETUP). True only
   * when it is asked for and both things it needs exist: scheduled send and a mailcow API key. Otherwise it is false, whatever
   * the variable says.
   */
  readonly backgroundAccessAutoSetup: boolean;
  /**
   * Whether a person who has never chosen turns on offline reading and Open mail faster for themselves on first sign-in in a
   * browser (OFFLINE_AUTO_ENABLE, off by default: the operator decides). A person's own choice, off included, is never overridden.
   */
  readonly offlineAutoEnable: boolean;
  readonly passkeys: PasskeyConfig;
  /** Phone app support: the device registry, push notifications, the change watcher and the files that tie the app to this site. */
  readonly mobile: MobileConfig;
  readonly audit: {
    /** JSON file for the sign-in log, on a volume that survives restarts. Without it the log is kept in memory only. */
    readonly storePath: string | undefined;
  };
}

type SignatureImagesConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      /** Directory on a volume that survives restarts; sent mail refers to the files in it for good. */
      readonly directory: string;
    };

/**
 * Passkey sign-in. When enabled, the origin and relying party id always come from the environment and never from
 * request headers, because they decide which pages a passkey may be used on.
 */
export type PasskeyConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      /** JSON file that holds the enrolled passkeys; must be on a volume that survives restarts. */
      readonly storePath: string;
      /** The one origin passkeys are created and used on, for example https://mail.example.com */
      readonly origin: string;
      /** WebAuthn relying party id: the origin's host name, or a parent domain of it. */
      readonly rpId: string;
      /**
       * Further origins a passkey response may name (PASSKEY_EXTRA_ORIGINS): the signing origin of a native app, written as
       * android:apk-key-hash:<base64url>, or another https origin on the relying party domain. Empty by default.
       */
      readonly extraOrigins: readonly string[];
    };

export class ConfigError extends Error {}

/** Treat empty strings (common in orchestrator UIs) as "not set". */
function withoutEmptyValues(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value !== '') cleaned[key] = value;
  }
  return cleaned;
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const parsed = schema.safeParse(withoutEmptyValues(env));
  if (!parsed.success) {
    // Report variable names and reasons only, never the values (SESSION_SECRET must not leak).
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new ConfigError(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  const values = parsed.data;
  const upstream = new URL(values.MAILCOW_URL);
  const isProduction = values.NODE_ENV === 'production';
  if (isProduction && upstream.protocol !== 'https:') {
    throw new ConfigError('Invalid configuration:\n  MAILCOW_URL: must use https in production');
  }
  if (isProduction && !values.COOKIE_SECURE) {
    throw new ConfigError('Invalid configuration:\n  COOKIE_SECURE: must be true in production');
  }
  const scheduledSend = scheduledSendConfig(values, isProduction);
  if (values.MAILCOW_API_KEY !== undefined && !scheduledSend.enabled) {
    throw invalid('MAILCOW_API_KEY', 'only used to set up the app password for scheduled send, so it needs SCHEDULED_SEND_ENABLED=true; remove it otherwise');
  }
  if ((values.MOBILE_EAS_HOST !== undefined || values.MOBILE_EAS_SSL !== undefined) && values.MAILCOW_API_KEY === undefined) {
    throw invalid(values.MOBILE_EAS_HOST === undefined ? 'MOBILE_EAS_SSL' : 'MOBILE_EAS_HOST', 'only used by the iPhone calendar and contacts profile, which needs MAILCOW_API_KEY; remove it otherwise');
  }
  const importDevTargets = devTargetsOf(values.IMPORT_DEV_TARGETS, isProduction, values.MAILCOW_API_KEY !== undefined);
  const mobile = resolveMobile(values, {
    isProduction,
    scheduledSendEnabled: scheduledSend.enabled,
    imapConfigured: scheduledSend.enabled && scheduledSend.imap !== undefined,
    encryptionKey: values.SCHEDULE_ENCRYPTION_KEY,
    maxLoginFailuresGlobal: values.LOGIN_MAX_FAILURES_GLOBAL,
    fail: invalid,
  });
  return {
    mailcowOrigin: upstream.origin,
    mailcowUiUrl: new URL(values.MAILCOW_UI_URL ?? upstream.origin).origin,
    sessionSecret: values.SESSION_SECRET,
    isProduction,
    port: values.PORT,
    trustProxyHops: values.TRUST_PROXY_HOPS,
    cookieSecure: values.COOKIE_SECURE,
    sessionIdleMs: values.SESSION_IDLE_MINUTES * MINUTE_MS,
    sessionMaxMs: values.SESSION_MAX_HOURS * HOUR_MS,
    upstreamTimeoutMs: values.UPSTREAM_TIMEOUT_SECONDS * SECOND_MS,
    maxUploadBytes: values.MAX_UPLOAD_MB * MEGABYTE,
    login: {
      windowMs: values.LOGIN_WINDOW_SECONDS * SECOND_MS,
      maxPerIp: values.LOGIN_MAX_FAILURES_PER_IP,
      maxPerUser: values.LOGIN_MAX_FAILURES_PER_USER,
      maxGlobal: values.LOGIN_MAX_FAILURES_GLOBAL,
    },
    scheduledSend,
    mailcowApiKey: values.MAILCOW_API_KEY,
    easEndpoint: { host: values.MOBILE_EAS_HOST?.toLowerCase(), ssl: values.MOBILE_EAS_SSL },
    mailImport: { devTargets: importDevTargets },
    backgroundAccessAutoSetup: values.BACKGROUND_ACCESS_AUTO_SETUP && scheduledSend.enabled && values.MAILCOW_API_KEY !== undefined,
    offlineAutoEnable: values.OFFLINE_AUTO_ENABLE,
    passkeys: passkeyConfig(values, isProduction),
    mobile,
    signatureImages: values.SIGNATURE_IMAGE_PATH === undefined ? { enabled: false } : { enabled: true, directory: values.SIGNATURE_IMAGE_PATH },
    publicOrigin: values.PUBLIC_URL !== undefined && new URL(values.PUBLIC_URL).protocol === 'https:' ? new URL(values.PUBLIC_URL).origin : undefined,
    audit: { storePath: values.AUDIT_STORE_PATH },
  };
}

type Values = z.infer<typeof schema>;

function invalid(variable: string, reason: string): ConfigError {
  return new ConfigError(`Invalid configuration:\n  ${variable}: ${reason}`);
}

/** `host:port` of a development target: a host name or IP address and a port, or undefined when the text is not that. */
function hostAndPort(text: string): { readonly host: string; readonly port: number } | undefined {
  const separator = text.lastIndexOf(':');
  const host = text.slice(0, separator).trim().toLowerCase();
  const port = Number(text.slice(separator + 1));
  return separator >= 1 && (isIP(host) !== 0 || isHostName(host)) && Number.isInteger(port) && port >= 1 && port <= MAX_PORT ? { host, port } : undefined;
}

/**
 * The development targets of the mail import: comma separated entries of `host:port`, or `host:port=connectHost:connectPort` to
 * have a provider's name answered by a fake server on this machine. The import then connects there, without the public address
 * rules and without certificate checks. Refused in production.
 */
function devTargetsOf(raw: string | undefined, isProduction: boolean, hasApiKey: boolean): { readonly host: string; readonly port: number; readonly connectHost: string; readonly connectPort: number }[] {
  if (raw === undefined) return [];
  if (isProduction) throw invalid('IMPORT_DEV_TARGETS', 'is for development only and is not allowed in production; remove it');
  if (!hasApiKey) throw invalid('IMPORT_DEV_TARGETS', 'only used by the mail import, which needs MAILCOW_API_KEY; remove it otherwise');
  return raw.split(',').map((entry) => {
    const [named = '', actual = named, ...extra] = entry.split('=');
    const from = hostAndPort(named);
    const to = hostAndPort(actual);
    if (!from || !to || extra.length > 0) {
      throw invalid('IMPORT_DEV_TARGETS', 'each entry must be host:port or host:port=connectHost:connectPort, separated by commas');
    }
    return { host: from.host, port: from.port, connectHost: to.host, connectPort: to.port };
  });
}

/** Resolves the passkey settings. Passkeys that are switched on but cannot be set up safely stop the server from starting. */
function passkeyConfig(values: Values, isProduction: boolean): PasskeyConfig {
  if (!values.PASSKEYS_ENABLED) {
    if (values.PASSKEY_EXTRA_ORIGINS !== undefined) throw invalid('PASSKEY_EXTRA_ORIGINS', 'only used when PASSKEYS_ENABLED=true; remove it otherwise');
    return { enabled: false };
  }
  if (values.PASSKEY_STORE_PATH === undefined) {
    throw invalid('PASSKEY_STORE_PATH', 'required when PASSKEYS_ENABLED=true (a file on a persistent volume, for example /data/passkeys.json)');
  }
  const source = values.PASSKEY_ORIGIN === undefined ? 'PUBLIC_URL' : 'PASSKEY_ORIGIN';
  const given = values.PASSKEY_ORIGIN ?? values.PUBLIC_URL;
  if (given === undefined) {
    throw invalid('PUBLIC_URL', 'required when PASSKEYS_ENABLED=true (or set PASSKEY_ORIGIN), for example https://mail.example.com');
  }
  const url = new URL(given);
  if (isProduction && url.protocol !== 'https:') throw invalid(source, 'must use https in production');
  const rpId = (values.PASSKEY_RP_ID ?? url.hostname).toLowerCase();
  if (isIP(rpId.replace(/^\[|\]$/g, '')) !== 0) {
    throw invalid(values.PASSKEY_RP_ID === undefined ? source : 'PASSKEY_RP_ID', 'must be a domain name; browsers do not allow passkeys on an IP address');
  }
  if (rpId !== 'localhost' && !rpId.includes('.')) {
    throw invalid('PASSKEY_RP_ID', 'must be a full domain name such as example.com');
  }
  if (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`)) {
    throw invalid('PASSKEY_RP_ID', `must be the host of ${source} or a parent domain of it`);
  }
  return { enabled: true, storePath: values.PASSKEY_STORE_PATH, origin: url.origin, rpId, extraOrigins: extraOrigins(values.PASSKEY_EXTRA_ORIGINS, { rpId, primary: url.origin, isProduction }) };
}

const MAX_EXTRA_ORIGINS = 10;
/** What Android's Credential Manager reports for a native app: the base64url of the SHA-256 hash of its signing certificate (43 characters). */
const ANDROID_ORIGIN = /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/;

/**
 * The additional origins a passkey response may name. An entry is either an Android app origin
 * (android:apk-key-hash:<base64url>) or a web origin (scheme, host and optional port, nothing else) whose host is the relying
 * party id or a subdomain of it, which is the only kind of origin WebAuthn allows for that id. There are no wildcards.
 */
function extraOrigins(raw: string | undefined, context: { readonly rpId: string; readonly primary: string; readonly isProduction: boolean }): string[] {
  const origins: string[] = [];
  for (const part of (raw ?? '').split(',')) {
    const entry = part.trim();
    if (entry === '' || entry === context.primary || origins.includes(entry)) continue;
    if (!ANDROID_ORIGIN.test(entry) && !isRelyingPartyOrigin(entry, context)) {
      throw invalid('PASSKEY_EXTRA_ORIGINS', 'each entry must be android:apk-key-hash:<base64url SHA-256 of the app signing certificate> or an https origin (no path) on the PASSKEY_RP_ID domain, separated by commas');
    }
    origins.push(entry);
  }
  if (origins.length > MAX_EXTRA_ORIGINS) throw invalid('PASSKEY_EXTRA_ORIGINS', `at most ${MAX_EXTRA_ORIGINS} entries`);
  return origins;
}

function isRelyingPartyOrigin(entry: string, context: { readonly rpId: string; readonly isProduction: boolean }): boolean {
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return false;
  }
  const schemeAllowed = url.protocol === 'https:' || (url.protocol === 'http:' && !context.isProduction);
  return schemeAllowed && url.origin === entry && (url.hostname === context.rpId || url.hostname.endsWith(`.${context.rpId}`));
}

/** A mail server this app logs in to for scheduled sending. TLS is always required: there is no plain-text option. */
interface MailEndpoint {
  readonly host: string;
  readonly port: number;
  /** `implicit`: TLS from the first byte. `starttls`: the connection must upgrade to TLS or the attempt fails. */
  readonly security: 'implicit' | 'starttls';
  /** Check the server certificate. False only through the development escape hatch (never allowed in production). */
  readonly rejectUnauthorized: boolean;
}

type ScheduledSendConfig =
  | {
      readonly enabled: false;
      /** How far ahead a send may be scheduled. */
      readonly maxMs: number;
    }
  | {
      readonly enabled: true;
      readonly maxMs: number;
      /** Directory on a persistent volume that holds the encrypted queue. */
      readonly storePath: string;
      /** Base64 key from SCHEDULE_ENCRYPTION_KEY; undefined only outside production, where the key is derived from SESSION_SECRET. */
      readonly encryptionKey: string | undefined;
      readonly limits: { readonly maxPendingPerUser: number; readonly maxMessageBytes: number; readonly maxTotalBytes: number };
      readonly smtp: MailEndpoint;
      /** Present when IMAP_HOST is set: scheduled messages can then be filed in the Sent folder. */
      readonly imap: MailEndpoint | undefined;
    };

function endpoint(values: Values, kind: 'SMTP' | 'IMAP', isProduction: boolean): MailEndpoint | undefined {
  const host = kind === 'SMTP' ? values.SMTP_HOST : values.IMAP_HOST;
  if (host === undefined) return undefined;
  const port = kind === 'SMTP' ? values.SMTP_PORT : values.IMAP_PORT;
  const mode = kind === 'SMTP' ? values.SMTP_SECURE : values.IMAP_SECURE;
  const rejectUnauthorized = kind === 'SMTP' ? values.SMTP_TLS_REJECT_UNAUTHORIZED : values.IMAP_TLS_REJECT_UNAUTHORIZED;
  if (isProduction && !rejectUnauthorized) throw invalid(`${kind}_TLS_REJECT_UNAUTHORIZED`, 'must be true in production');
  const implicitPort = kind === 'SMTP' ? 465 : 993;
  return { host, port, security: mode === 'implicit' || (mode === 'auto' && port === implicitPort) ? 'implicit' : 'starttls', rejectUnauthorized };
}

/** Resolves the scheduled-send settings. Scheduled send that is switched on but cannot be set up safely stops the server from starting. */
function scheduledSendConfig(values: Values, isProduction: boolean): ScheduledSendConfig {
  const maxMs = values.SCHEDULE_MAX_HOURS * HOUR_MS;
  if (!values.SCHEDULED_SEND_ENABLED) return { enabled: false, maxMs };
  if (values.SCHEDULE_STORE_PATH === undefined) {
    throw invalid('SCHEDULE_STORE_PATH', 'required when SCHEDULED_SEND_ENABLED=true (a directory on a persistent volume, for example /data/schedule)');
  }
  const smtp = endpoint(values, 'SMTP', isProduction);
  if (smtp === undefined) throw invalid('SMTP_HOST', 'required when SCHEDULED_SEND_ENABLED=true (the mail server users submit mail to, for example mail.example.com)');
  if (isProduction && values.SCHEDULE_ENCRYPTION_KEY === undefined) {
    throw invalid('SCHEDULE_ENCRYPTION_KEY', 'required in production when SCHEDULED_SEND_ENABLED=true (openssl rand -base64 32); a key derived from a password-like SESSION_SECRET is too easy to test offline');
  }
  if (values.SCHEDULE_MAX_MESSAGE_MB > values.SCHEDULE_MAX_TOTAL_MB) {
    throw invalid('SCHEDULE_MAX_MESSAGE_MB', 'must not be larger than SCHEDULE_MAX_TOTAL_MB');
  }
  return {
    enabled: true,
    maxMs,
    storePath: values.SCHEDULE_STORE_PATH,
    encryptionKey: values.SCHEDULE_ENCRYPTION_KEY,
    limits: {
      maxPendingPerUser: values.SCHEDULE_MAX_PENDING_PER_USER,
      maxMessageBytes: values.SCHEDULE_MAX_MESSAGE_MB * MEGABYTE,
      maxTotalBytes: values.SCHEDULE_MAX_TOTAL_MB * MEGABYTE,
    },
    smtp,
    imap: endpoint(values, 'IMAP', isProduction),
  };
}

export function loadConfigFromProcess(): Config {
  return loadConfig(process.env);
}
