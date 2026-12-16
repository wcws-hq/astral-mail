import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type VerifiedRegistrationResponse,
} from '@simplewebauthn/server';
import type { Config, PasskeyConfig } from './config.ts';
import {
  MAX_PASSKEYS_PER_USER,
  newPasskeyId,
  newUserHandle,
  normalizeEmail,
  type PasskeyStore,
  type StoredPasskey,
} from './passkey-store.ts';
import { clientKey, LoginThrottle } from './throttle.ts';

const RP_NAME = 'Astral Mail';
const ES256 = -7;
const RS256 = -257;
const SUPPORTED_ALGORITHMS = [ES256, RS256];
const AUTH_TTL_MS = 120_000;
const REGISTER_TTL_MS = 300_000;
const MAX_CHALLENGES = 2000;
const MAX_CHALLENGES_PER_CLIENT = 20;
const DEFAULT_NAME = 'Passkey';

type EnabledConfig = Extract<PasskeyConfig, { enabled: true }>;

interface ChallengeRecord {
  readonly kind: 'auth' | 'register';
  readonly email: string;
  /** The client address that asked for the challenge; only that address may answer it. */
  readonly ip: string;
  readonly expiresAt: number;
  /** Registration only: the signed-in session that asked, and what the new passkey refreshes or is bound to. */
  readonly sessionId?: string;
  readonly userHandle?: string;
  readonly replacePid?: string;
}

export interface AuthOptionsResult {
  readonly available: boolean;
  readonly options?: PublicKeyCredentialRequestOptionsJSON;
  /** Per-credential PRF salts (base64url). Not secret: the PRF output is what the authenticator keeps. */
  readonly salts?: Readonly<Record<string, string>>;
}

export type AuthenticateResult =
  | { readonly ok: true; readonly wrapped: string }
  | { readonly ok: false; readonly reason: 'failed' }
  | { readonly ok: false; readonly reason: 'throttled'; readonly retryAfterSeconds: number }
  | { readonly ok: false; readonly reason: 'unavailable' };

export type RegisterOptionsResult =
  | { readonly ok: true; readonly options: PublicKeyCredentialCreationOptionsJSON }
  | { readonly ok: false; readonly reason: 'limit' | 'unknown_passkey' };

export type RegisterResult =
  | { readonly ok: true; readonly passkey: PublicPasskey }
  | { readonly ok: false; readonly reason: 'expired' | 'invalid' | 'limit' | 'duplicate' | 'unavailable' };

export interface PublicPasskey {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export interface RegistrationInput {
  readonly challenge: string;
  readonly response: RegistrationResponseJSON;
  readonly salt: string;
  readonly wrapped: string;
  readonly name: string | undefined;
}

function toPublic(passkey: StoredPasskey): PublicPasskey {
  return { id: passkey.pid, name: passkey.name, createdAt: passkey.createdAt, lastUsedAt: passkey.lastUsedAt };
}

/**
 * Passkey sign-in and enrollment. A passkey never replaces the password: it unlocks a copy of the mailbox password that the
 * browser encrypted with a key only the authenticator can recreate (WebAuthn PRF). The server keeps and returns that
 * ciphertext but cannot read it, and every sign-in still ends in the normal password login.
 *
 * Challenges are random, single-use, short lived, bound to the client address (and, for enrollment, to the signed-in
 * session) and held in a bounded table.
 */
export class PasskeyService {
  private readonly config: EnabledConfig;
  private readonly store: PasskeyStore;
  /** The origins a response may name: the site itself and, when configured, the native apps (PASSKEY_EXTRA_ORIGINS). */
  private readonly origins: string[];
  private readonly now: () => number;
  private readonly challenges = new Map<string, ChallengeRecord>();
  /** Counts failed passkey sign-ins. Separate from the password throttle, which protects mailcow's fail2ban budget. */
  private readonly failures: LoginThrottle;

  public constructor(config: EnabledConfig, store: PasskeyStore, login: Config['login'], now: () => number = Date.now) {
    this.origins = [config.origin, ...config.extraOrigins];
    this.config = config;
    this.store = store;
    this.now = now;
    // No global limit: a failed passkey check never reaches mailcow, so one noisy client must not pause everyone.
    // The per-account bucket is keyed by account and client together (see authenticate), so it cannot be used to lock a
    // person out from elsewhere.
    this.failures = new LoginThrottle({ ...login, maxGlobal: Number.POSITIVE_INFINITY }, now);
  }

  public list(email: string): readonly PublicPasskey[] {
    return this.store.list(email).map(toPublic);
  }

  public rename(email: string, id: string, name: string): Promise<boolean> {
    return this.store.rename(email, id, name);
  }

  public remove(email: string, id: string): Promise<boolean> {
    return this.store.remove(email, id);
  }

  // ---------- Sign-in ----------

  /**
   * Answers whether the account has passkeys and, if so, what the browser needs to ask for one. An unknown address
   * gets the same work done and a `{available: false}` answer. The difference is deliberate (see docs/reference.md, account
   * enumeration); the only protection is the per-address request limit on the route.
   */
  public async authOptions(rawEmail: string, ip: string): Promise<AuthOptionsResult> {
    const email = normalizeEmail(rawEmail);
    const passkeys = this.store.list(email);
    const options = await generateAuthenticationOptions({
      rpID: this.config.rpId,
      allowCredentials: passkeys.map((passkey) => ({ id: passkey.credentialId, transports: [...passkey.transports] })),
      userVerification: 'required',
      timeout: AUTH_TTL_MS,
    });
    if (passkeys.length === 0) return { available: false };
    this.remember(options.challenge, { kind: 'auth', email, ip, expiresAt: this.now() + AUTH_TTL_MS });
    return { available: true, options, salts: Object.fromEntries(passkeys.map((passkey) => [passkey.credentialId, passkey.salt])) };
  }

  /** Checks the assertion and, only if it is genuine, hands back the wrapped password for that passkey. */
  public async authenticate(challenge: string, response: AuthenticationResponseJSON, ip: string): Promise<AuthenticateResult> {
    const record = this.take(challenge, 'auth', ip);
    // Account and client together: someone else burning failures for an address must not block that person's own sign-in.
    const reservation = this.failures.reserve(ip, `${record?.email ?? ''}\n${clientKey(ip)}`);
    if (!reservation.allowed) return { ok: false, reason: 'throttled', retryAfterSeconds: reservation.retryAfterSeconds };
    const passkey = record ? this.store.find(record.email, response.id) : undefined;
    if (!record || !passkey) return { ok: false, reason: 'failed' };
    let newCounter: number;
    try {
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origins,
        expectedRPID: this.config.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64url')),
          counter: passkey.counter,
          transports: [...passkey.transports],
        },
      });
      if (!result.verified || !result.authenticationInfo.userVerified) return { ok: false, reason: 'failed' };
      newCounter = result.authenticationInfo.newCounter;
    } catch {
      // Bad signature, wrong origin or relying party, user not verified, counter regression, malformed data.
      return { ok: false, reason: 'failed' };
    }
    try {
      await this.store.recordUse(record.email, passkey.credentialId, newCounter, this.now());
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    reservation.release();
    return { ok: true, wrapped: passkey.wrapped };
  }

  // ---------- Enrollment ----------

  public async registerOptions(
    session: { readonly id: string; readonly username: string; readonly displayName: string },
    ip: string,
    replacePid: string | undefined,
  ): Promise<RegisterOptionsResult> {
    const email = normalizeEmail(session.username);
    const existing = this.store.list(email);
    const replaced = replacePid === undefined ? undefined : existing.find((passkey) => passkey.pid === replacePid);
    if (replacePid !== undefined && !replaced) return { ok: false, reason: 'unknown_passkey' };
    if (existing.length >= MAX_PASSKEYS_PER_USER && !replaced) return { ok: false, reason: 'limit' };
    const userHandle = this.store.userHandle(email) ?? newUserHandle();
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: this.config.rpId,
      userName: email,
      userDisplayName: session.displayName,
      userID: new Uint8Array(Buffer.from(userHandle, 'base64url')),
      timeout: REGISTER_TTL_MS,
      attestationType: 'none',
      excludeCredentials: existing
        .filter((passkey) => passkey !== replaced)
        .map((passkey) => ({ id: passkey.credentialId, transports: [...passkey.transports] })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
    });
    // One pending enrollment per session: a new request replaces the old one.
    for (const [key, record] of this.challenges) {
      if (record.kind === 'register' && record.sessionId === session.id) this.challenges.delete(key);
    }
    this.remember(options.challenge, {
      kind: 'register',
      email,
      ip,
      expiresAt: this.now() + REGISTER_TTL_MS,
      sessionId: session.id,
      userHandle,
      ...(replacePid === undefined ? {} : { replacePid }),
    });
    return { ok: true, options };
  }

  public async register(sessionId: string, ip: string, input: RegistrationInput): Promise<RegisterResult> {
    const record = this.take(input.challenge, 'register', ip);
    if (record?.sessionId !== sessionId || record.userHandle === undefined) return { ok: false, reason: 'expired' };
    let verified: VerifiedRegistrationResponse;
    try {
      verified = await verifyRegistrationResponse({
        response: input.response,
        expectedChallenge: input.challenge,
        expectedOrigin: this.origins,
        expectedRPID: this.config.rpId,
        requireUserPresence: true,
        requireUserVerification: true,
        supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
      });
    } catch {
      return { ok: false, reason: 'invalid' };
    }
    if (!verified.verified) return { ok: false, reason: 'invalid' };
    const { credential } = verified.registrationInfo;
    const passkey: StoredPasskey = {
      pid: newPasskeyId(),
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (credential.transports ?? []).slice(0, 8),
      salt: input.salt,
      wrapped: input.wrapped,
      name: input.name ?? DEFAULT_NAME,
      createdAt: this.now(),
      lastUsedAt: null,
    };
    try {
      const added = await this.store.add(record.email, passkey, record.userHandle, record.replacePid);
      if (added === 'user_limit' || added === 'total_limit') return { ok: false, reason: 'limit' };
      if (added === 'duplicate') return { ok: false, reason: 'duplicate' };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, passkey: toPublic(passkey) };
  }

  // ---------- Challenges ----------

  private remember(challenge: string, record: ChallengeRecord): void {
    const now = this.now();
    const client = clientKey(record.ip);
    const own: string[] = [];
    for (const [key, value] of this.challenges) {
      if (value.expiresAt <= now) this.challenges.delete(key);
      else if (clientKey(value.ip) === client) own.push(key);
    }
    // A client that asks for many challenges replaces its own oldest ones instead of pushing out other people's.
    for (const key of own.slice(0, Math.max(0, own.length - MAX_CHALLENGES_PER_CLIENT + 1))) this.challenges.delete(key);
    // Still full (many clients at once): drop the oldest, which are the closest to expiring.
    while (this.challenges.size >= MAX_CHALLENGES) {
      const oldest = this.challenges.keys().next().value;
      if (oldest === undefined) break;
      this.challenges.delete(oldest);
    }
    this.challenges.set(challenge, record);
  }

  /** Removes and returns the challenge if it is of this kind, not expired and was issued to this client address. */
  private take(challenge: string, kind: ChallengeRecord['kind'], ip: string): ChallengeRecord | undefined {
    const record = this.challenges.get(challenge);
    if (!record) return undefined;
    this.challenges.delete(challenge);
    return record.kind === kind && record.ip === ip && record.expiresAt > this.now() ? record : undefined;
  }
}
