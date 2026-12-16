/** Which notices sit above a message, in which order, and what they say. Pure. */
import { hasFindings, type ScanResult } from '../trackers';

export type BannerId = 'receipt' | 'remote' | 'trackers' | 'signed' | 'encrypted';

export interface BannerInput {
  /** SOGo says the sender asked for a read receipt. */
  shouldAskReceipt: boolean;
  receiptAnswered: boolean;
  /** Remote items the sanitiser held back. */
  blocked: number;
  allowRemote: boolean;
  trackers: ScanResult;
  signed: { valid: boolean; message: string } | null;
  encrypted: { decrypted: boolean } | null;
}

export function bannerPlan(input: BannerInput): BannerId[] {
  const plan: BannerId[] = [];
  if (input.shouldAskReceipt && !input.receiptAnswered) plan.push('receipt');
  if (input.blocked > 0 && !input.allowRemote) plan.push('remote');
  if (hasFindings(input.trackers)) plan.push('trackers');
  if (input.signed) plan.push('signed');
  if (input.encrypted) plan.push('encrypted');
  return plan;
}

export const RECEIPT_TEXT = 'The sender asked to be told when you read this message.';
export const REMOTE_TEXT =
  'Images and other remote content are hidden. Loading them tells the sender that you opened this message, when, and your IP address.';

export function signedNotice(signed: { valid: boolean; message: string }): {
  text: string;
  tone: 'neutral' | 'warning';
} {
  if (signed.valid) return { text: 'This message is signed and the signature is valid.', tone: 'neutral' };
  return { text: signed.message || 'The signature of this message could not be verified.', tone: 'warning' };
}

export function encryptedNotice(encrypted: { decrypted: boolean }): { text: string; tone: 'neutral' | 'warning' } {
  if (encrypted.decrypted) return { text: 'This message is encrypted.', tone: 'neutral' };
  return {
    text: 'This message is encrypted and could not be decrypted. Upload your S/MIME certificate in settings.',
    tone: 'warning',
  };
}

const KIND_LABELS = { known: 'Known tracker', pixel: 'Tracking pixel (1 by 1)', hidden: 'Hidden image' } as const;
const MAX_LISTED = 12;

export interface TrackerRow {
  title: string;
  detail: string;
  state: 'Loaded' | 'Not loaded' | '';
}

export interface TrackerDetails {
  pixels: TrackerRow[];
  morePixels: number;
  clicks: TrackerRow[];
  params: string[];
  notes: string[];
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The rows of the tracker details sheet. */
export function trackerDetails(scan: ScanResult, loaded: boolean): TrackerDetails {
  const shown = scan.pixels.slice(0, MAX_LISTED);
  const total = scan.pixels.length + scan.extraPixels;
  const notes: string[] = [];
  if (total > 0 && !loaded)
    notes.push(
      'If you load images, each of these tells its sender that you opened this message, when, your IP address (which shows roughly where you are) and what device and mail app you use.',
    );
  notes.push(
    loaded
      ? 'You chose to load remote images for this message, so the images above were requested and their senders could see the details listed here.'
      : 'Nothing listed here was loaded or contacted. This check ran on your phone and nothing was sent anywhere.',
  );
  notes.push('Links keep their text. Tracking parameters are removed from the address behind them.');
  return {
    pixels: shown.map((pixel) => ({
      title: pixel.name ? `${pixel.name} (${pixel.domain})` : pixel.domain,
      detail: `${KIND_LABELS[pixel.kind]}: ${pixel.url}`,
      state: pixel.loaded ? 'Loaded' : 'Not loaded',
    })),
    morePixels: total - shown.length,
    clicks: scan.clicks.map((click) => ({
      title: click.name ? `${click.name} (${click.domain})` : click.domain,
      detail: `${plural(click.links, 'link', 'links')} record${click.links === 1 ? 's' : ''} that you clicked`,
      state: '',
    })),
    params: scan.params
      .slice(0, MAX_LISTED)
      .map((param) => (param.count > 1 ? `${param.name} x${param.count}` : param.name)),
    notes,
  };
}
