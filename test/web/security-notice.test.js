import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { dismissSignInAlert } from '../../web/js/core/security-notice.js';

describe('dismissing the new sign-in notice', () => {
  let requests;
  let status;

  beforeEach(() => {
    requests = [];
    status = 204;
    globalThis.fetch = async (url, init) => {
      requests.push(`${init.method} ${url}`);
      return new Response(status === 204 ? null : JSON.stringify({ error: 'forbidden', message: 'Not allowed.' }), { status });
    };
  });

  afterEach(() => {
    delete globalThis.fetch;
  });

  it('tells the server this session has seen the notice', async () => {
    await dismissSignInAlert();
    assert.deepEqual(requests, ['POST /api/security/alert/dismiss']);
  });

  it('reports a dismissal the server refused', async () => {
    status = 403;
    await assert.rejects(dismissSignInAlert(), /Not allowed\./);
  });
});
