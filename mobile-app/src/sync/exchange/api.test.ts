import { ApiError, NetworkError, SessionEndedError, TimeoutError } from '@/core/errors';
import { ExchangeError, createExchangeProfile, fetchExchangeStatus, revokeExchangePassword } from './api';

const mockRequest = jest.fn();
jest.mock('@/core/runtime', () => ({ getApi: () => ({ request: mockRequest }) }));

const STATUS = {
  available: true,
  host: 'mail.example.com',
  ssl: true,
  passwords: [{ id: 7, name: 'astral-mail phone sync 2026-11-16' }],
  max: 5,
};
const PROFILE = {
  path: '/api/mobile/exchange-profile/abc/astral-mail.mobileconfig',
  expiresInSeconds: 120,
  password: { id: 8, name: 'astral-mail phone sync 2026-11-16' },
};

beforeEach(() => {
  mockRequest.mockReset();
});

describe('fetchExchangeStatus', () => {
  it('reads the host, the limit and the phone sync passwords', async () => {
    mockRequest.mockResolvedValue(STATUS);
    expect(await fetchExchangeStatus()).toEqual({
      host: 'mail.example.com',
      ssl: true,
      max: 5,
      passwords: [{ id: 7, name: 'astral-mail phone sync 2026-11-16' }],
    });
    expect(mockRequest).toHaveBeenCalledWith('/api/mobile/exchange-profile');
  });

  it.each([
    ['no answer body', null],
    ['a missing host', { ...STATUS, host: undefined }],
    ['a password without an id', { ...STATUS, passwords: [{ name: 'x' }] }],
    ['passwords that are not a list', { ...STATUS, passwords: 'none' }],
  ])('refuses %s', async (_label, body) => {
    mockRequest.mockResolvedValue(body);
    await expect(fetchExchangeStatus()).rejects.toMatchObject({ kind: 'other' });
  });

  it('drops any field it does not know, so nothing extra is passed on', async () => {
    mockRequest.mockResolvedValue({ ...STATUS, passwords: [{ id: 7, name: 'n', secret: 'x' }] });
    expect((await fetchExchangeStatus()).passwords).toEqual([{ id: 7, name: 'n' }]);
  });
});

describe('createExchangeProfile', () => {
  it('posts without a body and returns the download path and the password id', async () => {
    mockRequest.mockResolvedValue(PROFILE);
    expect(await createExchangeProfile()).toEqual(PROFILE);
    expect(mockRequest).toHaveBeenCalledWith('/api/mobile/exchange-profile', { method: 'POST' });
  });

  it('refuses a path that is not on the server', async () => {
    mockRequest.mockResolvedValue({ ...PROFILE, path: 'https://elsewhere.example/profile' });
    await expect(createExchangeProfile()).rejects.toMatchObject({ kind: 'other' });
  });

  it('refuses an answer without the password record', async () => {
    mockRequest.mockResolvedValue({ path: PROFILE.path, expiresInSeconds: 120 });
    await expect(createExchangeProfile()).rejects.toMatchObject({ kind: 'other' });
  });
});

describe('revokeExchangePassword', () => {
  it('deletes the password by id', async () => {
    mockRequest.mockResolvedValue(null);
    await revokeExchangePassword(7);
    expect(mockRequest).toHaveBeenCalledWith('/api/mobile/exchange-profile/7', { method: 'DELETE' });
  });

  it('says not-found for a password that is already gone', async () => {
    mockRequest.mockRejectedValue(new ApiError(404, 'not_found', 'Not found.'));
    await expect(revokeExchangePassword(7)).rejects.toMatchObject({ kind: 'not-found' });
  });
});

describe('failures', () => {
  const cases: [string, unknown, string, RegExp][] = [
    ['the limit', new ApiError(409, 'exchange_limit', 'server words'), 'limit', /as many phone sync accounts/],
    ['the hourly limit', new ApiError(429, 'rate_limited', 'server words'), 'rate-limited', /Too many tries/],
    ['a refused key', new ApiError(503, 'mailcow_key_refused', 'server words'), 'key-refused', /administrator/],
    ['a read only key', new ApiError(503, 'mailcow_key_read_only', 'server words'), 'key-refused', /administrator/],
    [
      'mailcow not answering',
      new ApiError(502, 'mailcow_unavailable', 'server words'),
      'unavailable',
      /did not answer/,
    ],
    ['mailcow refusing', new ApiError(502, 'mailcow_refused', 'server words'), 'unavailable', /did not create/],
    ['a server without the feature', new ApiError(404, 'not_found', 'server words'), 'unsupported', /does not offer/],
    ['a server that does not implement it', new ApiError(501, 'x', 'server words'), 'unsupported', /does not offer/],
    ['no connection', new NetworkError(), 'offline', /could not be reached/],
    ['a timeout', new TimeoutError(), 'offline', /could not be reached/],
  ];

  it.each(cases)('words %s in plain language', async (_label, error, kind, words) => {
    mockRequest.mockRejectedValue(error);
    const failure: unknown = await createExchangeProfile().catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(ExchangeError);
    expect(failure).toMatchObject({ kind });
    expect((failure as Error).message).toMatch(words);
    expect((failure as Error).message).not.toContain('server words');
  });

  it('keeps the server message for a refusal it has no words for', async () => {
    mockRequest.mockRejectedValue(new ApiError(400, 'bad_request', 'Something specific.'));
    await expect(fetchExchangeStatus()).rejects.toMatchObject({ kind: 'other', message: 'Something specific.' });
  });

  it('leaves a session that ended to the app', async () => {
    mockRequest.mockRejectedValue(new SessionEndedError());
    await expect(fetchExchangeStatus()).rejects.toBeInstanceOf(SessionEndedError);
  });
});
