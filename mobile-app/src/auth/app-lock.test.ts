import { shouldLock } from './app-lock';

describe('shouldLock', () => {
  it('does not lock when the app never left the foreground', () => {
    expect(shouldLock(null, 1_000_000, 60_000)).toBe(false);
  });
  it('locks only after the chosen time away', () => {
    expect(shouldLock(0, 59_999, 60_000)).toBe(false);
    expect(shouldLock(0, 60_000, 60_000)).toBe(true);
  });
  it('locks at once when the time is zero', () => {
    expect(shouldLock(5, 5, 0)).toBe(true);
  });
});
