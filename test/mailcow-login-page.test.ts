import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asksToWait, classifyLoginPage, parseAlerts, parseCsrfToken } from '../server/mailcow-login-page.ts';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const FORM = '<form method="post"><input name="login_user" id="login_user" type="text"><input name="pass_user" type="password" id="pass_user"></form>';
const SCRIPT = (token: string): string => `<script>$('<input type="hidden" value="${token}">').attr('name', 'csrf_token').appendTo('form');</script>`;

function totpEntry(id: string, name: string): string {
  return `<a href="#" class="list-group-item totp-authenticator-selection">\n  <i class="bi bi-key-fill"></i>\n  <span>${name}</span>\n  <input type="hidden" value="${id}" />\n</a>`;
}

const MODAL = (entries: string): string => `<div class="modal fade" id="ConfirmTFAModal" tabindex="-1">${entries}</div>`;
const LOGIC_JS = `<script>$(".totp-authenticator-selection").click(function(){ var id = $(this).children('input').first().val(); });</script>`;

describe('parseCsrfToken', () => {
  it('reads the token from the inline script mailcow adds to every form', () => {
    assert.equal(parseCsrfToken(`<html>${FORM}${SCRIPT(TOKEN)}</html>`), TOKEN);
  });

  it('copes with double quotes, extra spaces and line breaks in the script', () => {
    const html = `<script>\n  $( "<input type=\\"hidden\\" value=\\"${TOKEN}\\">" )\n    .attr( "name" , "csrf_token" )\n    .appendTo("form");\n</script>`;
    assert.equal(parseCsrfToken(html), TOKEN);
  });

  it('reads a plain hidden input in either attribute order', () => {
    assert.equal(parseCsrfToken(`<input type="hidden" name="csrf_token" value="${TOKEN}">`), TOKEN);
    assert.equal(parseCsrfToken(`<input value='${TOKEN}' type='hidden' name='csrf_token'>`), TOKEN);
  });

  it('finds nothing when the page has no token, or something that is not one', () => {
    assert.equal(parseCsrfToken(FORM), undefined);
    assert.equal(parseCsrfToken(SCRIPT('not-a-token')), undefined);
    assert.equal(parseCsrfToken(SCRIPT('abc123')), undefined, 'too short');
    assert.equal(parseCsrfToken(`$('<input type="hidden" value="${TOKEN}">').attr('name', 'other').appendTo('form');`), undefined, 'a different field');
  });
});

describe('classifyLoginPage', () => {
  it('recognises the login form and its token', () => {
    assert.deepEqual(classifyLoginPage(`${FORM}${SCRIPT(TOKEN)}`), { kind: 'login', csrfToken: TOKEN, alerts: [] });
  });

  it('collects danger alerts, decoding the JavaScript escapes twig adds', () => {
    const alert = `<script>mailcow_alert_box('Login\\x20failed', 'danger'); mailcow_alert_box('Welcome\\u0020back', 'success'); mailcow_alert_box('Can\\u0027t', 'danger');</script>`;
    const page = classifyLoginPage(`${FORM}${alert}${SCRIPT(TOKEN)}`);
    assert.equal(page.kind, 'login');
    assert.deepEqual(page.kind === 'login' ? page.alerts : [], ['Login failed', "Can't"]);
  });

  it('recognises the second step and lists the time-based authenticators', () => {
    const page = classifyLoginPage(`${FORM}${MODAL(totpEntry('7', 'Phone'))}${LOGIC_JS}${SCRIPT(TOKEN)}`);
    assert.deepEqual(page, { kind: 'second_step', csrfToken: TOKEN, totpIds: ['7'], alerts: [] });
  });

  it('lists several time-based authenticators in order, each once, at most three', () => {
    const entries = ['5', '6', '6', '8', '9'].map((id) => totpEntry(id, `Key ${id}`)).join('');
    const page = classifyLoginPage(MODAL(entries));
    assert.deepEqual(page.kind === 'second_step' ? page.totpIds : [], ['5', '6', '8']);
  });

  it('does not take the page script for an authenticator', () => {
    const page = classifyLoginPage(`${MODAL('<a href="#" class="list-group-item webauthn-authenticator-selection"><input type="hidden" value="3" /></a>')}${LOGIC_JS}<a href="/x">x</a>`);
    assert.deepEqual(page.kind === 'second_step' ? page.totpIds : ['wrong'], []);
  });

  it('sees a second step without any usable authenticator (security key only)', () => {
    const modal = MODAL('<a href="#" class="list-group-item webauthn-authenticator-selection"><span>Key</span><input type="hidden" value="3" /></a>');
    assert.deepEqual(classifyLoginPage(`${FORM}${modal}`), { kind: 'second_step', csrfToken: undefined, totpIds: [], alerts: [] });
  });

  it('calls anything else unknown: maintenance pages, challenges, an empty answer', () => {
    assert.deepEqual(classifyLoginPage('<h1>Maintenance</h1>'), { kind: 'unknown' });
    assert.deepEqual(classifyLoginPage(''), { kind: 'unknown' });
    assert.deepEqual(classifyLoginPage('<input name="login_user">'), { kind: 'unknown' }, 'a form without a password field');
  });
});

describe('parseAlerts and asksToWait', () => {
  it('ignores calls that are not literal messages', () => {
    assert.deepEqual(parseAlerts(`mailcow_alert_box(lang_fido2.fido2_validation_failed, "danger");`), []);
  });

  it('decodes both escape styles and escaped backslashes', () => {
    assert.deepEqual(parseAlerts(`mailcow_alert_box('A\\x2DB\\u002DC\\\\D', 'danger');`), ['A-B-C\\D']);
  });

  it('tells a request to wait from a wrong password', () => {
    assert.equal(asksToWait(['Login failed']), false);
    assert.equal(asksToWait(['TOTP verification failed']), false);
    assert.equal(asksToWait(['Too many failed two-factor logins, please try again later']), true);
    assert.equal(asksToWait(['The identity provider is not reachable, please try again later.']), true);
    assert.equal(asksToWait([]), false);
  });
});

describe('reading a page takes time in proportion to its size', () => {
  /** The largest page the sign-in reads, made of one piece repeated: the shapes that used to cost a pattern far more than one pass. */
  const megabyte = (unit: string, prefix = ''): string => prefix + unit.repeat(Math.ceil(1_048_576 / unit.length)).slice(0, 1_048_576 - prefix.length);
  const pages: Record<string, string> = {
    'an input tag that never ends': megabyte('<input '),
    'the token field named again and again': megabyte('<input name="csrf_token" '),
    'a value without its name': megabyte(`<input value="${TOKEN}" `),
    'the script call, opened only': megabyte(`$('<input `),
    'the script call without its end': megabyte(`$('<input value="${TOKEN}">').attr(`),
    'an alert that never closes': `mailcow_alert_box('${'a'.repeat(1_048_000)}`,
    'authenticator entries that never close': megabyte('<a class="totp-authenticator-selection">', '<div id="ConfirmTFAModal">'),
    'a class attribute that never closes': megabyte('<a class="x ', '<div id="ConfirmTFAModal">'),
    'hidden inputs without a value': megabyte('<input type="hidden" ', '<div id="ConfirmTFAModal"><a class="totp-authenticator-selection">'),
    'nothing but opening brackets': '<'.repeat(1_048_576),
  };

  it('answers within a second for a megabyte of any of the shapes that are hard on a pattern', () => {
    for (const [name, html] of Object.entries(pages)) {
      const started = performance.now();
      classifyLoginPage(html);
      parseCsrfToken(html);
      asksToWait(parseAlerts(html));
      const took = performance.now() - started;
      assert.ok(took < 1_000, `${name}: ${took.toFixed(0)} ms`);
    }
  });

  it('still finds the token and the fields behind a megabyte of such noise', () => {
    const noise = megabyte('<input name="csrf_token" ').slice(0, 900_000);
    assert.deepEqual(classifyLoginPage(`${noise}>${FORM}${SCRIPT(TOKEN)}`), { kind: 'login', csrfToken: TOKEN, alerts: [] });
  });
});
