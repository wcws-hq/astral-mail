import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID_BYTES = 4;
const FORMAT_VERSION = 1;
const HEADER_BYTES = 1 + KEY_ID_BYTES + NONCE_BYTES;
const ALGORITHM = 'aes-256-gcm';
/** Distinct HKDF label, so a key derived from SESSION_SECRET for this store is never the key used for anything else. */
const HKDF_INFO = 'astral-mail/schedule-store/v1';
const HKDF_SALT = 'astral-mail';
const KEY_ID_LABEL = 'astral-mail/schedule-store/key-id';
const AAD_PREFIX = 'astral-mail/schedule-store/v1/';

export class DecryptError extends Error {
  public constructor() {
    super('The stored record could not be decrypted');
    this.name = 'DecryptError';
  }
}

/** True when `text` is canonical base64 of exactly 32 bytes (`openssl rand -base64 32`). */
export function isValidEncryptionKey(text: string): boolean {
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES && key.toString('base64') === text;
}

/**
 * Seals and opens records for the scheduled-send store with AES-256-GCM.
 *
 * Envelope layout: version (1 byte) | key id (4 bytes) | random nonce (12 bytes) | ciphertext | tag (16 bytes). The
 * version, key id and a caller supplied context (what kind of record, which id and owner) are authenticated, so a record
 * cannot be changed, moved to another record or opened under the wrong key without the tag check failing. Every record
 * gets its own random nonce. Opening fails closed with DecryptError and never says why.
 */
export class ScheduleCrypto {
  private readonly key: Buffer;
  private readonly keyId: Buffer;

  public constructor(key: Buffer) {
    if (key.length !== KEY_BYTES) throw new RangeError('encryption key must be 32 bytes');
    this.key = Buffer.from(key);
    this.keyId = createHmac('sha256', this.key).update(KEY_ID_LABEL).digest().subarray(0, KEY_ID_BYTES);
  }

  /**
   * The key from SCHEDULE_ENCRYPTION_KEY (base64, 32 bytes) when given. Otherwise a key derived from SESSION_SECRET with
   * HKDF-SHA256 and a label of its own, which means rotating SESSION_SECRET then also changes this key.
   */
  public static fromEnvironment(options: { readonly encryptionKey: string | undefined; readonly sessionSecret: string }): ScheduleCrypto {
    if (options.encryptionKey !== undefined) return new ScheduleCrypto(Buffer.from(options.encryptionKey, 'base64'));
    return new ScheduleCrypto(Buffer.from(hkdfSync('sha256', options.sessionSecret, HKDF_SALT, HKDF_INFO, KEY_BYTES)));
  }

  public seal(plaintext: Buffer | string, context: string): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const header = Buffer.concat([Buffer.of(FORMAT_VERSION), this.keyId, nonce]);
    const cipher = createCipheriv(ALGORITHM, this.key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(additionalData(header, context));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([header, body, cipher.getAuthTag()]);
  }

  /** @throws DecryptError when the record is damaged, was sealed with another key, or belongs to another context. */
  public open(envelope: Buffer, context: string): Buffer {
    if (envelope.length < HEADER_BYTES + TAG_BYTES || envelope[0] !== FORMAT_VERSION) throw new DecryptError();
    if (!this.hasKeyOf(envelope)) throw new DecryptError();
    const header = envelope.subarray(0, HEADER_BYTES);
    const nonce = header.subarray(1 + KEY_ID_BYTES);
    const tag = envelope.subarray(envelope.length - TAG_BYTES);
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(additionalData(header, context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(envelope.subarray(HEADER_BYTES, envelope.length - TAG_BYTES)), decipher.final()]);
    } catch {
      throw new DecryptError();
    }
  }

  /** Whether the envelope names this key. A cheap pre-check; open() still authenticates everything. */
  public hasKeyOf(envelope: Buffer): boolean {
    return envelope.length >= HEADER_BYTES && envelope.subarray(1, 1 + KEY_ID_BYTES).equals(this.keyId);
  }
}

function additionalData(header: Buffer, context: string): Buffer {
  return Buffer.concat([header, Buffer.from(`${AAD_PREFIX}${context}`)]);
}
