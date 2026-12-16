import { readFileSync } from 'node:fs';

const DAY_MS = 86_400_000;
const FIXTURES = new URL('./', import.meta.url);

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * A sample message from this folder. `{{date:+3}}` becomes the date three days after `now` as 2026-11-17 and `{{day:+3}}` as
 * 20261117 (UTC), so invitations stay in the future whenever the file is read.
 */
export function loadFixture(name: string, now: number): string {
  const text = readFileSync(new URL(name, FIXTURES), 'utf8');
  return text.replace(/\{\{(date|day):([+-]\d+)\}\}/g, (_whole, kind: string, offset: string) => {
    const date = new Date(now + Number(offset) * DAY_MS);
    const [y, m, d] = [date.getUTCFullYear(), pad(date.getUTCMonth() + 1), pad(date.getUTCDate())];
    return kind === 'date' ? `${y}-${m}-${d}` : `${y}${m}${d}`;
  });
}
