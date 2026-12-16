import { createScan } from '../trackers';
import { bannerPlan, encryptedNotice, signedNotice, trackerDetails, type BannerInput } from './banners';

const quiet = createScan().result();

function trackedScan(loaded: boolean) {
  const scan = createScan();
  scan.image({ src: 'https://example.us1.list-manage.com/track/open.gif', width: '1', height: '1' }, loaded);
  scan.link('https://example.us1.list-manage.com/track/click?u=1&utm_source=x');
  return scan.result();
}

const base: BannerInput = {
  shouldAskReceipt: false,
  receiptAnswered: false,
  blocked: 0,
  allowRemote: false,
  trackers: quiet,
  signed: null,
  encrypted: null,
};

describe('bannerPlan', () => {
  it('shows nothing for a plain message', () => {
    expect(bannerPlan(base)).toEqual([]);
  });

  it('asks about a read receipt until it is answered', () => {
    expect(bannerPlan({ ...base, shouldAskReceipt: true })).toEqual(['receipt']);
    expect(bannerPlan({ ...base, shouldAskReceipt: true, receiptAnswered: true })).toEqual([]);
  });

  it('offers to load remote content only while something is blocked and it is not allowed', () => {
    expect(bannerPlan({ ...base, blocked: 3 })).toEqual(['remote']);
    expect(bannerPlan({ ...base, blocked: 3, allowRemote: true })).toEqual([]);
    expect(bannerPlan({ ...base, blocked: 0 })).toEqual([]);
  });

  it('keeps the tracker notice after loading, since it then says the trackers were loaded', () => {
    expect(bannerPlan({ ...base, blocked: 1, allowRemote: true, trackers: trackedScan(true) })).toEqual(['trackers']);
  });

  it('orders the notices and shows the signature and encryption state', () => {
    expect(
      bannerPlan({
        ...base,
        shouldAskReceipt: true,
        blocked: 1,
        trackers: trackedScan(false),
        signed: { valid: true, message: '' },
        encrypted: { decrypted: false },
      }),
    ).toEqual(['receipt', 'remote', 'trackers', 'signed', 'encrypted']);
  });
});

describe('notices', () => {
  it('words a valid and an invalid signature differently', () => {
    expect(signedNotice({ valid: true, message: '' }).tone).toBe('neutral');
    expect(signedNotice({ valid: false, message: 'Certificate expired.' })).toEqual({
      text: 'Certificate expired.',
      tone: 'warning',
    });
    expect(signedNotice({ valid: false, message: '' }).text).toMatch(/could not be verified/);
  });

  it('warns when a message could not be decrypted', () => {
    expect(encryptedNotice({ decrypted: true }).tone).toBe('neutral');
    expect(encryptedNotice({ decrypted: false })).toMatchObject({ tone: 'warning' });
  });
});

describe('trackerDetails', () => {
  it('lists what was found and that nothing was loaded', () => {
    const details = trackerDetails(trackedScan(false), false);
    expect(details.pixels).toHaveLength(1);
    expect(details.pixels[0]).toMatchObject({ state: 'Not loaded' });
    expect(details.clicks).toHaveLength(1);
    expect(details.notes.join(' ')).toMatch(/Nothing listed here was loaded/);
    expect(details.notes.join(' ')).toMatch(/If you load images/);
  });

  it('says so when the images were loaded', () => {
    const details = trackerDetails(trackedScan(true), true);
    expect(details.pixels[0]).toMatchObject({ state: 'Loaded' });
    expect(details.notes.join(' ')).toMatch(/You chose to load remote images/);
    expect(details.notes.join(' ')).not.toMatch(/If you load images/);
  });
});
