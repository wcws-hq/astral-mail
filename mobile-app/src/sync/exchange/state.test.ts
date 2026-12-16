import { kv } from '@/core/kv';
import { DEFAULT_EXCHANGE_STATE, exchangeStage, readSavedExchange, useExchangeState } from './state';

const KEY = 'sync.exchange.v1';
const START = { passwordId: 8, name: 'astral-mail phone sync 2026-11-16', startedAt: 1_000, done: false };

beforeEach(() => {
  kv.clearAll();
  useExchangeState.getState().reset();
});

describe('exchange state', () => {
  it('starts with nothing set up and no notes', () => {
    expect(useExchangeState.getState()).toMatchObject(DEFAULT_EXCHANGE_STATE);
    expect(kv.get(KEY)).toBeNull();
  });

  it('saves the password id, its name and the start time, and nothing secret', () => {
    useExchangeState.getState().set({ started: START });
    expect(kv.getJson(KEY, null)).toEqual({ started: START, noLocalSource: false, duplicateNoticeSeen: false });
    expect(readSavedExchange().started).toEqual(START);
  });

  it('keeps the flags next to the start', () => {
    useExchangeState.getState().set({ noLocalSource: true });
    useExchangeState.getState().set({ duplicateNoticeSeen: true, started: START });
    expect(readSavedExchange()).toEqual({ started: START, noLocalSource: true, duplicateNoticeSeen: true });
  });

  it('forgets everything on reset', () => {
    useExchangeState.getState().set({ started: START, noLocalSource: true });
    useExchangeState.getState().reset();
    expect(kv.get(KEY)).toBeNull();
    expect(useExchangeState.getState()).toMatchObject(DEFAULT_EXCHANGE_STATE);
  });

  it.each([
    ['text that is not JSON', 'nope'],
    ['an array', '[1]'],
    ['a start without a password id', JSON.stringify({ started: { name: 'x', startedAt: 1 } })],
    ['a start with a text password id', JSON.stringify({ started: { passwordId: '8', name: 'x', startedAt: 1 } })],
  ])('falls back to nothing set up for %s', (_label, raw) => {
    kv.set(KEY, raw);
    expect(readSavedExchange()).toEqual(DEFAULT_EXCHANGE_STATE);
  });

  it('reads a saved start that has no done flag as not done', () => {
    kv.set(KEY, JSON.stringify({ started: { passwordId: 8, name: 'x', startedAt: 1 } }));
    expect(readSavedExchange().started?.done).toBe(false);
  });
});

describe('exchangeStage', () => {
  it('tells the three states apart', () => {
    expect(exchangeStage(null)).toBe('none');
    expect(exchangeStage(START)).toBe('waiting');
    expect(exchangeStage({ ...START, done: true })).toBe('done');
  });
});
