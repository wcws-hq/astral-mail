import type {
  PasskeyCreateRequest,
  PasskeyCreateResult,
  PasskeyGetRequest,
  PasskeyGetResult,
} from 'react-native-passkey';
import { bytesToBase64, bytesToBase64url } from '@/lib/base64';
import { deriveWrappingKey, unwrapPassword, wrapPassword } from './passkey-codec';
import {
  PasskeyError,
  assertionToServerJson,
  createEnrollment,
  getAssertion,
  registrationToServerJson,
  type AuthOffer,
  type PasskeyPort,
} from './passkey';

const SECRET = Uint8Array.from({ length: 32 }, (_, index) => index * 5 + 1);
const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';
const random = (length: number): Uint8Array => Uint8Array.from({ length }, (_, index) => (index + 3) & 255);

const offer: AuthOffer = {
  email: 'demo@example.test',
  options: {
    challenge: 'Y2hhbGxlbmdl',
    rpId: 'mail.example.test',
    timeout: 120000,
    allowCredentials: [{ id: CREDENTIAL, transports: ['internal'] }],
  },
  salts: { [CREDENTIAL]: bytesToBase64url(random(32)) },
};

function assertion(prfFirst: string | undefined): PasskeyGetResult {
  return {
    id: CREDENTIAL,
    rawId: CREDENTIAL,
    authenticatorAttachment: 'platform',
    response: { authenticatorData: 'YXV0aA==', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: 'dXNlcg==' },
    clientExtensionResults: prfFirst ? { prf: { enabled: true, results: { first: prfFirst } } } : {},
  };
}

function port(overrides: Partial<PasskeyPort>): PasskeyPort {
  return {
    isSupported: () => true,
    get: () => Promise.reject(new Error('unexpected get')),
    create: () => Promise.reject(new Error('unexpected create')),
    ...overrides,
  };
}

describe('getAssertion', () => {
  it('asks for PRF per credential and unwraps what the server stored', async () => {
    let seen: PasskeyGetRequest | undefined;
    const fake = port({
      get: (request) => {
        seen = request;
        // The platform answers in standard base64 with padding.
        return Promise.resolve(assertion(bytesToBase64(SECRET)));
      },
    });
    const result = await getAssertion(offer, fake);
    expect(seen?.rpId).toBe('mail.example.test');
    expect(seen?.userVerification).toBe('required');
    expect(seen?.extensions?.prf?.evalByCredential).toEqual({ [CREDENTIAL]: { first: offer.salts[CREDENTIAL] } });
    expect(result.response).toMatchObject({
      id: CREDENTIAL,
      type: 'public-key',
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    });
    expect(JSON.stringify(result.response)).not.toContain(bytesToBase64url(SECRET));

    const wrapped = wrapPassword(
      deriveWrappingKey(SECRET),
      'mailbox-password',
      { email: offer.email, credentialId: CREDENTIAL },
      random,
    );
    expect(result.unlock(wrapped)).toBe('mailbox-password');
    const other = wrapPassword(
      deriveWrappingKey(SECRET),
      'x',
      { email: 'other@example.test', credentialId: CREDENTIAL },
      random,
    );
    expect(() => result.unlock(other)).toThrow();
  });

  it('explains a passkey without PRF', async () => {
    const fake = port({ get: () => Promise.resolve(assertion(undefined)) });
    await expect(getAssertion(offer, fake)).rejects.toMatchObject({ code: 'prf_unsupported' });
  });

  it('maps a cancelled dialog and an unsupported phone', async () => {
    await expect(
      getAssertion(offer, port({ get: () => Promise.reject(new Error('UserCancelled')) })),
    ).rejects.toMatchObject({ code: 'cancelled' });
    await expect(getAssertion(offer, port({ isSupported: () => false }))).rejects.toBeInstanceOf(PasskeyError);
  });
});

describe('createEnrollment', () => {
  const options = {
    challenge: 'Y2hhbGxlbmdl',
    rp: { id: 'mail.example.test', name: 'Astral Mail' },
    user: { id: 'dXNlcg', name: 'demo@example.test', displayName: 'Demo' },
    pubKeyCredParams: [{ type: 'public-key' as const, alg: -7 }],
  };
  const created = (prfFirst?: string): PasskeyCreateResult => ({
    id: CREDENTIAL,
    rawId: CREDENTIAL,
    response: { clientDataJSON: 'Y2xpZW50', attestationObject: 'YXR0' },
    clientExtensionResults: { prf: { enabled: true, ...(prfFirst ? { results: { first: prfFirst } } : {}) } },
  });

  it('wraps the password with the secret returned at creation', async () => {
    let request: PasskeyCreateRequest | undefined;
    const fake = port({
      create: (value) => {
        request = value;
        return Promise.resolve(created(bytesToBase64url(SECRET)));
      },
    });
    const enrollment = await createEnrollment(
      { options, email: 'Demo@Example.test', password: 'mailbox-password', randomBytes: random },
      fake,
    );
    expect(request?.attestation).toBe('none');
    expect(request?.extensions?.prf?.eval?.first).toBe(enrollment.salt);
    expect(
      unwrapPassword(deriveWrappingKey(SECRET), enrollment.wrapped, {
        email: 'demo@example.test',
        credentialId: CREDENTIAL,
      }),
    ).toBe('mailbox-password');
    expect(enrollment.response).toMatchObject({ id: CREDENTIAL, type: 'public-key', clientExtensionResults: {} });
  });

  it('asks once more when only signing in evaluates PRF', async () => {
    let asserted = 0;
    const fake = port({
      create: () => Promise.resolve(created()),
      get: () => {
        asserted += 1;
        return Promise.resolve(assertion(bytesToBase64url(SECRET)));
      },
    });
    const enrollment = await createEnrollment(
      { options, email: 'demo@example.test', password: 'pw-123456', randomBytes: random },
      fake,
    );
    expect(asserted).toBe(1);
    expect(
      unwrapPassword(deriveWrappingKey(SECRET), enrollment.wrapped, {
        email: 'demo@example.test',
        credentialId: CREDENTIAL,
      }),
    ).toBe('pw-123456');
  });

  it('refuses when the authenticator has no PRF at all', async () => {
    const fake = port({ create: () => Promise.resolve({ ...created(), clientExtensionResults: {} }) });
    await expect(
      createEnrollment({ options, email: 'demo@example.test', password: 'pw-123456', randomBytes: random }, fake),
    ).rejects.toMatchObject({ code: 'prf_unsupported' });
  });
});

describe('server JSON', () => {
  it('uses unpadded base64url everywhere and leaves out empty fields', () => {
    const json = assertionToServerJson({
      ...assertion(undefined),
      id: 'a+b/',
      rawId: 'a+b/',
      response: { authenticatorData: 'YQ==', clientDataJSON: 'Yg==', signature: 'Yw==' },
    });
    expect(json.id).toBe('a-b_');
    expect(json.response).toEqual({ authenticatorData: 'YQ', clientDataJSON: 'Yg', signature: 'Yw' });
    const registration = registrationToServerJson({
      id: 'YQ==',
      rawId: 'YQ==',
      response: { clientDataJSON: 'Yg==', attestationObject: 'Yw==', transports: [] },
    });
    expect(registration.response.attestationObject).toBe('Yw');
  });
});

describe('what the platform says when it refuses', () => {
  // react-native-passkey rejects with a plain { error, message } object, not an Error.
  const refuse = (error: string, message: string): PasskeyPort =>
    port({
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the library rejects with a plain object
      get: () => Promise.reject({ error, message }),
    });

  it('explains a missing link between the app and the server', async () => {
    const failure = await getAssertion(offer, refuse('BadConfiguration', 'RP ID cannot be validated.')).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: 'not_linked' });
    expect((failure as PasskeyError).message).toMatch(/apple-app-site-association/);
  });

  it('says when there is no passkey on the phone for the account', async () => {
    await expect(getAssertion(offer, refuse('NoCredentials', 'No viable credential'))).rejects.toMatchObject({
      code: 'no_passkey',
    });
  });

  it('treats a cancel or a timeout as the person backing out', async () => {
    await expect(getAssertion(offer, refuse('UserCancelled', 'The user cancelled'))).rejects.toMatchObject({
      code: 'cancelled',
    });
    await expect(getAssertion(offer, refuse('TimedOut', 'The operation timed out.'))).rejects.toMatchObject({
      code: 'cancelled',
    });
  });

  it('says when the phone does not support passkeys at all', async () => {
    await expect(getAssertion(offer, refuse('NotSupported', 'iOS 15 or Android SDK 28'))).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('keeps a plain Error working', async () => {
    await expect(
      getAssertion(offer, port({ get: () => Promise.reject(new Error('The request timed out')) })),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });
});
