import { base64ToBytes, bytesToBase64url, toBase64url } from '@/lib/base64';
import { deriveWrappingKey, normalizeEmail, unwrapPassword, wrapPassword } from './passkey-codec';

/** Produced by web/js/core/passkey-codec.js (WebCrypto) in Node, so the port is checked against the browser's output. */
const WEB_FIXTURE = {
  secret: [
    3, 10, 17, 24, 31, 38, 45, 52, 59, 66, 73, 80, 87, 94, 101, 108, 115, 122, 129, 136, 143, 150, 157, 164, 171, 178,
    185, 192, 199, 206, 213, 220,
  ],
  context: { email: 'Demo@Example.test', credentialId: 'cred-id_123' },
  wrapped:
    'cogNhOPaw7dnTlpZyBkLnPa-kz5US1TKT9D-k6pEkt9zb8J8_MWnvzeZocupLwOEhHKrVpNJyEd_pEhm-XBDo-G8v2iIlKZJZ5xB9bWEZtev7i0yn9LrNRO8FPk',
  password: 'p\u00e4ssw\u00f6rd-\u2713 123',
};

const fixedRandom = (length: number): Uint8Array => Uint8Array.from({ length }, (_, index) => index + 1);

describe('passkey codec', () => {
  const key = deriveWrappingKey(Uint8Array.from(WEB_FIXTURE.secret));

  it('unwraps a password wrapped by the web app', () => {
    expect(unwrapPassword(key, WEB_FIXTURE.wrapped, WEB_FIXTURE.context)).toBe(WEB_FIXTURE.password);
  });

  it('normalizes the address the same way for binding', () => {
    expect(unwrapPassword(key, WEB_FIXTURE.wrapped, { ...WEB_FIXTURE.context, email: '  demo@example.TEST ' })).toBe(
      WEB_FIXTURE.password,
    );
    expect(normalizeEmail(' A@B.c ')).toBe('a@b.c');
  });

  it('round trips and pads to a multiple of 64 bytes', () => {
    const wrapped = wrapPassword(key, 'short', WEB_FIXTURE.context, fixedRandom);
    expect(unwrapPassword(key, wrapped, WEB_FIXTURE.context)).toBe('short');
    // 12 byte IV + 64 byte block + 16 byte tag
    expect(base64ToBytes(wrapped)).toHaveLength(12 + 64 + 16);
    expect(base64ToBytes(wrapPassword(key, 'x'.repeat(63), WEB_FIXTURE.context, fixedRandom))).toHaveLength(
      12 + 128 + 16,
    );
  });

  it('refuses a different account, passkey, key or altered data', () => {
    expect(() =>
      unwrapPassword(key, WEB_FIXTURE.wrapped, { ...WEB_FIXTURE.context, email: 'other@example.test' }),
    ).toThrow();
    expect(() => unwrapPassword(key, WEB_FIXTURE.wrapped, { ...WEB_FIXTURE.context, credentialId: 'other' })).toThrow();
    expect(() =>
      unwrapPassword(deriveWrappingKey(new Uint8Array(32)), WEB_FIXTURE.wrapped, WEB_FIXTURE.context),
    ).toThrow();
    const bytes = base64ToBytes(WEB_FIXTURE.wrapped);
    bytes[20] = (bytes[20] ?? 0) ^ 1;
    expect(() => unwrapPassword(key, bytesToBase64url(bytes), WEB_FIXTURE.context)).toThrow();
    expect(() => unwrapPassword(key, 'AAAA', WEB_FIXTURE.context)).toThrow(RangeError);
  });

  it('rejects empty and oversized passwords', () => {
    expect(() => wrapPassword(key, '', WEB_FIXTURE.context, fixedRandom)).toThrow(RangeError);
    expect(() => wrapPassword(key, 'a'.repeat(1025), WEB_FIXTURE.context, fixedRandom)).toThrow(RangeError);
  });
});

describe('base64', () => {
  it('reads standard and url alphabets with or without padding', () => {
    expect(Array.from(base64ToBytes('+/8='))).toEqual([251, 255]);
    expect(Array.from(base64ToBytes('-_8'))).toEqual([251, 255]);
    expect(toBase64url('Be3rf7AK8fwisd9vO13uqaP92XA24jKMSUaEaMclWIk=')).toBe(
      'Be3rf7AK8fwisd9vO13uqaP92XA24jKMSUaEaMclWIk',
    );
  });
  it('round trips every length', () => {
    for (let length = 0; length < 20; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 255);
      expect(Array.from(base64ToBytes(bytesToBase64url(bytes)))).toEqual(Array.from(bytes));
    }
  });
  it('rejects text that is not base64', () => {
    expect(() => base64ToBytes('a b')).toThrow(TypeError);
    expect(() => base64ToBytes('abcde')).toThrow(TypeError);
  });
});
