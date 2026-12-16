import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Session } from '../server/sessions.ts';
import { SogoClient } from '../server/sogo.ts';

const session = { id: 's', username: 'user@example.test', displayName: 'User', cookies: new Map<string, string>(), createdAt: 0, lastSeenAt: 0 } as Session;

async function agentFor(method: string, path: string): Promise<string> {
  let seen = '';
  const fetchImpl: typeof fetch = (_url, init) => {
    seen = new Headers(init?.headers).get('User-Agent') ?? '';
    return Promise.resolve(new Response('ok'));
  };
  await new SogoClient('http://mailcow.invalid', 1_000, fetchImpl).request(session, { method, path });
  return seen;
}

describe('User-Agent sent to SOGo', () => {
  it('looks like a supported browser for SOGo pages, because SOGo answers other agents with a "browser not supported" page', async () => {
    for (const module of ['Preferences', 'Mail', 'Calendar', 'Contacts']) {
      const agent = await agentFor('GET', `/SOGo/so/user%40example.test/${module}`);
      assert.match(agent, /Chrome\/\d+/, module);
      assert.match(agent, /AstralMail\/1\.0$/, module);
    }
  });

  it('names only this app for JSON calls, posts and sub-paths', async () => {
    assert.equal(await agentFor('GET', '/SOGo/so/user%40example.test/Preferences/jsonDefaults'), 'AstralMail/1.0');
    assert.equal(await agentFor('POST', '/SOGo/so/user%40example.test/Preferences'), 'AstralMail/1.0');
  });
});
