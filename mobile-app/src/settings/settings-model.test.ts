import { darkPalette } from '@/theme/tokens';
import {
  parseUndoSeconds,
  serverHost,
  swipeLabel,
  swipeSummary,
  toneColors,
  undoDescription,
  undoShortLabel,
  undoSummary,
  withAlpha,
} from './settings-model';

describe('swipe words', () => {
  it('names each action and summarises both directions', () => {
    expect(swipeLabel('read')).toBe('Read or unread');
    expect(swipeLabel('none')).toBe('Nothing');
    expect(swipeSummary('trash', 'archive')).toBe('Swipe left: Trash. Swipe right: Archive.');
  });
});

describe('undo send choices', () => {
  it('words the delay', () => {
    expect(undoShortLabel(0)).toBe('Off');
    expect(undoShortLabel(20)).toBe('20 s');
    expect(undoSummary(5)).toBe('5 seconds');
    expect(undoDescription(0)).toContain('as soon as');
    expect(undoDescription(10)).toContain('10 seconds');
  });

  it('accepts only the offered delays', () => {
    expect(parseUndoSeconds('0')).toBe(0);
    expect(parseUndoSeconds('30')).toBe(30);
    expect(parseUndoSeconds('15')).toBeNull();
    expect(parseUndoSeconds('')).toBeNull();
  });
});

describe('serverHost', () => {
  it('shows the host of the address', () => {
    expect(serverHost('https://mail.example.com/')).toBe('mail.example.com');
    expect(serverHost('http://10.0.0.5:3000')).toBe('10.0.0.5:3000');
    expect(serverHost(null)).toBe('');
    expect(serverHost('not a url')).toBe('not a url');
  });
});

describe('status colors', () => {
  it('adds opacity to hex colors only', () => {
    expect(withAlpha('#ff8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)');
    expect(withAlpha('rgba(1, 2, 3, 0.4)', 0.5)).toBe('rgba(1, 2, 3, 0.4)');
  });

  it('maps tones of the models onto the palette', () => {
    expect(toneColors('green', darkPalette).fg).toBe(darkPalette.green);
    expect(toneColors('amber', darkPalette).fg).toBe(darkPalette.orange);
    expect(toneColors('red', darkPalette).fg).toBe(darkPalette.danger);
    expect(toneColors('blue', darkPalette).fg).toBe(darkPalette.accent);
    expect(toneColors('purple', darkPalette).fg).toBe(darkPalette.accent);
    expect(toneColors('gray', darkPalette).fg).toBe(darkPalette.text2);
    expect(toneColors('green', darkPalette).bg).toMatch(/^rgba\(/);
  });
});
