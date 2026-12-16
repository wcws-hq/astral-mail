/** Pure view-model of the Settings screens: the choices, their words, and how a job tone becomes colors. */
import type { Appearance, Preferences, SwipeAction } from './preferences';
import type { Palette } from '@/theme/tokens';

export const APPEARANCE_OPTIONS: readonly { value: Appearance; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

export const APPEARANCE_HINTS: Record<Appearance, string> = {
  system: 'Follows the light or dark setting of your phone.',
  dark: 'Always dark, also when the phone is set to light.',
  light: 'Always light, also when the phone is set to dark.',
};

export const TEXT_SIZE_NOTE =
  'Text follows the font size of your phone. Change it in the phone settings, under display or accessibility, and Astral Mail follows.';

export function appearanceLabel(value: Appearance): string {
  return APPEARANCE_OPTIONS.find((option) => option.value === value)?.label ?? 'System';
}

export const SWIPE_CHOICES: readonly { value: SwipeAction; label: string; description: string }[] = [
  { value: 'archive', label: 'Archive', description: 'Moves the message to your archive folder.' },
  { value: 'trash', label: 'Trash', description: 'Moves the message to the trash. You can undo it.' },
  { value: 'read', label: 'Read or unread', description: 'Marks the message as read, or as unread when it is read.' },
  { value: 'snooze', label: 'Snooze', description: 'Hides the message until a time you choose.' },
  { value: 'none', label: 'Nothing', description: 'Swiping this way does nothing.' },
];

export function swipeLabel(value: SwipeAction): string {
  return SWIPE_CHOICES.find((choice) => choice.value === value)?.label ?? 'Nothing';
}

export const swipeSummary = (left: SwipeAction, right: SwipeAction): string =>
  `Swipe left: ${swipeLabel(left)}. Swipe right: ${swipeLabel(right)}.`;

export const UNDO_SECONDS: readonly Preferences['undoSendSeconds'][] = [0, 5, 10, 20, 30];

export const undoShortLabel = (seconds: number): string => (seconds === 0 ? 'Off' : `${seconds} s`);

export const undoSummary = (seconds: number): string => (seconds === 0 ? 'Off' : `${seconds} seconds`);

export function undoDescription(seconds: number): string {
  return seconds === 0
    ? 'Messages are sent as soon as you choose Send.'
    : `After you choose Send, the message waits ${seconds} seconds so you can undo it.`;
}

/** The delay named by a control value, or null for something that is not offered. */
export function parseUndoSeconds(value: string): Preferences['undoSendSeconds'] | null {
  return UNDO_SECONDS.find((seconds) => String(seconds) === value) ?? null;
}

/** The host of the server address, or the address itself when it cannot be read. */
export function serverHost(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const HEX = /^#([0-9a-f]{6})$/i;

/** A palette color with an opacity; colors that are not #rrggbb are returned as they are. */
export function withAlpha(color: string, alpha: number): string {
  const match = HEX.exec(color);
  if (!match?.[1]) return color;
  const value = parseInt(match[1], 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** Text and fill of a status chip for a tone of the models (blue, purple, amber, green, red, gray). */
export function toneColors(tone: string, palette: Palette): { fg: string; bg: string } {
  const fg =
    tone === 'amber'
      ? palette.orange
      : tone === 'green'
        ? palette.green
        : tone === 'red'
          ? palette.danger
          : tone === 'gray'
            ? palette.text2
            : palette.accent;
  return { fg, bg: withAlpha(fg, 0.14) };
}
