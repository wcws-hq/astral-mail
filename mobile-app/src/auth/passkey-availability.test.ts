import { checkPasskeyAvailability, type AvailabilityInput } from './passkey-availability';

const ready: AvailabilityInput = {
  platform: 'ios',
  osVersion: '18.2',
  supported: true,
  serverUrl: 'https://mail.example.com',
  associatedDomains: ['webcredentials:mail.example.com'],
};

const check = (patch: Partial<AvailabilityInput>) => checkPasskeyAvailability({ ...ready, ...patch });

describe('checkPasskeyAvailability', () => {
  it('is usable when the phone, the address and the build all fit', () => {
    expect(check({})).toEqual({ usable: true, reason: '' });
  });

  it('says what the phone lacks', () => {
    expect(check({ supported: false }).reason).toMatch(/iOS 15 or later, and iOS 18/);
    expect(check({ supported: false, platform: 'android', osVersion: 27 }).reason).toMatch(/Android 9/);
  });

  it('needs iOS 18 for the key that unlocks the password', () => {
    const result = check({ osVersion: '17.6.1' });
    expect(result.usable).toBe(false);
    expect(result.reason).toBe(
      'Signing in with a passkey needs iOS 18 or later. This iPhone has iOS 17. Use your password.',
    );
  });

  it('does not apply the iOS version to Android', () => {
    expect(check({ platform: 'android', osVersion: 34, associatedDomains: undefined }).usable).toBe(true);
  });

  it('needs a server with a domain name and https', () => {
    for (const serverUrl of [
      'http://127.0.0.1:4811',
      'https://192.168.1.4',
      'http://mail.example.com',
      'https://localhost',
    ]) {
      const result = check({ serverUrl });
      expect(result.usable).toBe(false);
      expect(result.reason).toMatch(/domain name and https/);
    }
  });

  it('names the host when the iOS build was made for another server', () => {
    const result = check({ associatedDomains: ['webcredentials:other.example.com'] });
    expect(result.usable).toBe(false);
    expect(result.reason).toContain('webcredentials:mail.example.com');
    expect(result.reason).toMatch(/Apple Developer Program/);
    expect(check({ associatedDomains: undefined }).usable).toBe(false);
  });

  it('is usable before a server is chosen', () => {
    expect(check({ serverUrl: null }).usable).toBe(true);
  });
});
