/** The sign-in page's markup, for what must hold even when its script never runs. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

describe('sign-in page markup', () => {
  it('submits by POST without the script, so a password never lands in the address bar, the history or a log', async () => {
    const page = await readFile(new URL('../../web/login.html', import.meta.url), 'utf8');
    const form = /<form\b[^>]*\bid="loginForm"[^>]*>/.exec(page)?.[0];
    assert.ok(form, 'the sign-in form is there');
    assert.match(form, /\smethod="post"/);
    assert.doesNotMatch(form, /\saction=/, 'it posts to its own address, nowhere else');
  });
});
