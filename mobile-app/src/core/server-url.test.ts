import { normalizeServerUrl } from './server-url';

describe('normalizeServerUrl', () => {
  it('adds https and keeps only the origin', () => {
    expect(normalizeServerUrl('mail.example.com')).toEqual({ ok: true, url: 'https://mail.example.com' });
    expect(normalizeServerUrl('  https://Mail.Example.com/login?x=1#top ')).toEqual({
      ok: true,
      url: 'https://mail.example.com',
    });
    expect(normalizeServerUrl('https://mail.example.com:8443/')).toEqual({
      ok: true,
      url: 'https://mail.example.com:8443',
    });
  });
  it('rejects empty and malformed input', () => {
    expect(normalizeServerUrl('   ')).toEqual({ ok: false, problem: 'empty' });
    expect(normalizeServerUrl('not a url')).toEqual({ ok: false, problem: 'invalid' });
    expect(normalizeServerUrl('ftp://mail.example.com')).toEqual({ ok: false, problem: 'invalid' });
    expect(normalizeServerUrl('https://user:secret@mail.example.com')).toEqual({ ok: false, problem: 'invalid' });
  });
  it('allows plain http only for a local server in development', () => {
    expect(normalizeServerUrl('http://localhost:4800', { allowInsecureLocal: true })).toEqual({
      ok: true,
      url: 'http://localhost:4800',
    });
    expect(normalizeServerUrl('http://127.0.0.1:4800', { allowInsecureLocal: true })).toEqual({
      ok: true,
      url: 'http://127.0.0.1:4800',
    });
    expect(normalizeServerUrl('http://10.0.2.2:4800', { allowInsecureLocal: true })).toEqual({
      ok: true,
      url: 'http://10.0.2.2:4800',
    });
    expect(normalizeServerUrl('http://localhost:4800', { allowInsecureLocal: false })).toEqual({
      ok: false,
      problem: 'insecure',
    });
    expect(normalizeServerUrl('http://mail.example.com', { allowInsecureLocal: true })).toEqual({
      ok: false,
      problem: 'insecure',
    });
  });
});
