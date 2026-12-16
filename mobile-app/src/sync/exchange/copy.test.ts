import { EXCHANGE_COPY, PROFILE_NAME } from './copy';

function allStrings(): string[] {
  const fixed = Object.values(EXCHANGE_COPY).flatMap((value) => {
    if (typeof value === 'function') return [];
    return typeof value === 'string' ? [value] : [...value];
  });
  return [...fixed, EXCHANGE_COPY.limit(5), EXCHANGE_COPY.host('mail.example.com')];
}

describe('exchange words', () => {
  it('names the two iOS confirmations and keeps Mail off', () => {
    expect(EXCHANGE_COPY.steps.join(' ')).toContain('Safari asks to allow a configuration profile: tap Allow.');
    expect(EXCHANGE_COPY.steps.join(' ')).toContain(
      'Profile Downloaded near the top, then Install, and enter your passcode',
    );
    expect(EXCHANGE_COPY.steps.join(' ')).toContain('Not Signed: that is expected');
    expect(EXCHANGE_COPY.mailOff).toContain('Mail is already switched off for this account');
  });

  it('says what is created and where the password lives', () => {
    expect(EXCHANGE_COPY.consent).toContain('limited to Exchange');
    expect(EXCHANGE_COPY.consent).toContain('shown nowhere');
    expect(EXCHANGE_COPY.consent).toContain('inside the profile');
    expect(EXCHANGE_COPY.consent).toContain('remove it at any time here');
  });

  it('tells where the installed profile is removed, with the equivalent place for other iOS versions', () => {
    const remove = EXCHANGE_COPY.remove.join(' ');
    expect(remove).toContain(`Settings, General, VPN and Device Management, ${PROFILE_NAME}, Remove Profile`);
    expect(remove).toContain('equivalent place');
    expect(remove).toContain('stops working even before the profile is removed');
  });

  it('uses no dashes and no emojis in any string', () => {
    const strings = allStrings();
    expect(strings.length).toBeGreaterThan(20);
    for (const text of strings) {
      expect(text).not.toMatch(/[\u2012-\u2015\u2212]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
