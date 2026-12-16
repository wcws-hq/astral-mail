import { mapsHref, smsHref, telHref } from './phone';

describe('phone links', () => {
  it('keeps only dialable characters in tel links', () => {
    expect(telHref('+1 (555) 010-0100')).toBe('tel:+15550100100');
    expect(telHref('555 0100,12#')).toBe('tel:5550100,12#');
    expect(telHref('call me')).toBe('');
  });

  it('builds sms links without pauses', () => {
    expect(smsHref('+49 170 1234567')).toBe('sms:+491701234567');
    expect(smsHref('555,12;3')).toBe('sms:555123');
    expect(smsHref('')).toBe('');
  });

  it('builds a maps query from the filled address parts', () => {
    expect(mapsHref({ street: '1 Main St', postalcode: '12345', locality: 'Springfield', country: 'US' })).toBe(
      `https://maps.apple.com/?q=${encodeURIComponent('1 Main St, 12345 Springfield, US')}`,
    );
    expect(mapsHref({ street: '  ' })).toBe('');
    expect(mapsHref({})).toBe('');
  });
});
