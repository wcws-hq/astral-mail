import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  const wide = Buffer.alloc(3);
  wide[0] = (major << 5) | 25;
  wide.writeUInt16BE(value, 1);
  return wide;
}

/** The small subset of CBOR a "none" attestation and a COSE key need. */
function cbor(value: Cbor): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item)])]);
}

const sha256 = (data: Uint8Array): Buffer => createHash('sha256').update(data).digest();
const b64 = (data: Uint8Array): string => Buffer.from(data).toString('base64url');

export type KeyKind = 'es256' | 'rs256' | 'eddsa';

export interface AssertOptions {
  readonly origin?: string;
  readonly userVerified?: boolean;
  /** Overrides the sign counter the authenticator reports. */
  readonly counter?: number;
  /** Signs with a different key, to produce a bad signature. */
  readonly wrongKey?: boolean;
}

/** A software authenticator: just enough of CTAP and WebAuthn to produce responses the server must verify. */
export class SoftAuthenticator {
  public readonly credentialId = randomBytes(32);
  public counter = 0;
  private readonly privateKey: KeyObject;
  private readonly coseKey: Buffer;

  public constructor(kind: KeyKind = 'es256') {
    if (kind === 'es256') {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = publicKey.export({ format: 'jwk' });
      this.privateKey = privateKey;
      this.coseKey = cbor(
        new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x ?? '', 'base64url')], [-3, Buffer.from(jwk.y ?? '', 'base64url')]]),
      );
    } else if (kind === 'rs256') {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const jwk = publicKey.export({ format: 'jwk' });
      this.privateKey = privateKey;
      this.coseKey = cbor(new Map<Cbor, Cbor>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n ?? '', 'base64url')], [-2, Buffer.from(jwk.e ?? '', 'base64url')]]));
    } else {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const jwk = publicKey.export({ format: 'jwk' });
      this.privateKey = privateKey;
      this.coseKey = cbor(new Map<Cbor, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x ?? '', 'base64url')]]));
    }
  }

  public get id(): string {
    return b64(this.credentialId);
  }

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  private authData(rpId: string, flags: number, counter: number, attested: boolean): Buffer {
    const fixed = Buffer.alloc(5);
    fixed[0] = flags;
    fixed.writeUInt32BE(counter, 1);
    const parts = [sha256(Buffer.from(rpId)), fixed];
    if (attested) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), length, this.credentialId, this.coseKey);
    }
    return Buffer.concat(parts);
  }

  public register(options: PublicKeyCredentialCreationOptionsJSON, extra: { origin?: string; userVerified?: boolean } = {}): RegistrationResponseJSON {
    const origin = extra.origin ?? '';
    const flags = 0x01 | 0x40 | (extra.userVerified === false ? 0 : 0x04);
    const authData = this.authData(options.rp.id ?? '', flags, this.counter, true);
    const attestationObject = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.clientData('webauthn.create', options.challenge, origin)),
        attestationObject: b64(attestationObject),
        transports: ['internal'],
      },
    };
  }

  public assert(options: PublicKeyCredentialRequestOptionsJSON, extra: AssertOptions = {}): AuthenticationResponseJSON {
    const counter = extra.counter ?? ++this.counter;
    const flags = 0x01 | (extra.userVerified === false ? 0 : 0x04);
    const authData = this.authData(options.rpId ?? '', flags, counter, false);
    const clientData = this.clientData('webauthn.get', options.challenge, extra.origin ?? '');
    const signedData = Buffer.concat([authData, sha256(clientData)]);
    const key = extra.wrongKey ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey : this.privateKey;
    const signature = key.asymmetricKeyType === 'ed25519' ? sign(null, signedData, key) : sign('sha256', signedData, { key, dsaEncoding: 'der' });
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature) },
    };
  }
}
