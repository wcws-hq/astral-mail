/**
 * What the identity scenarios share: giving the demo user background access the way the page does it (the app password
 * the fake mail server accepts, dev/stack.ts), and getting through the "Verify this address" step of the identity dialog
 * by reading the code out of the message the fake mail server received.
 */
import assert from 'node:assert/strict';

/** The fake mail server accepts this as the demo user's app password. */
const APP_PASSWORD = 'demo-app-password';
const CODE_MAIL_SUBJECT = 'Confirm this address for Astral Mail';
const DIALOG = '#modalRoot .modal-panel';

/** Calls the app's own API from the signed-in page, with the CSRF token the session gave it. */
function call(page, method, url, body) {
  return page.evaluate(
    async (verb, address, payload) => {
      const session = await (await fetch('/api/auth/session', { credentials: 'same-origin' })).json();
      const response = await fetch(address, {
        method: verb,
        credentials: 'same-origin',
        headers: { ...(payload === undefined ? {} : { 'content-type': 'application/json' }), 'x-csrf-token': session.csrfToken },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      return response.status;
    },
    method,
    url,
    body,
  );
}

/** Stores the app password for scheduled send, which is what lets the server email a code from the person's mailbox. */
export async function storeAppPassword(page) {
  assert.equal(await call(page, 'POST', '/api/scheduled/credential', { password: APP_PASSWORD }), 200, 'the fake mail server accepted the app password');
}

/** Takes the app password away again, so a later scenario starts from "not set up". */
export async function removeAppPassword(page) {
  assert.equal(await call(page, 'DELETE', '/api/scheduled/credential'), 200);
}

/** The six digits of the newest code mailed to `address`, once the fake mail server has it. */
async function emailedCode(mock, address) {
  const delivery = await mock.waitFor('mailServer', (state) => state.smtp.deliveries.findLast((entry) => entry.subject === CODE_MAIL_SUBJECT && entry.recipients.includes(address)), { message: `no code was mailed to ${address}` });
  const code = /verification code is (\d{6})/.exec(delivery.source)?.[1];
  assert.ok(code, 'the message carries a six-digit code');
  return code;
}

const COOLDOWN_MS = 61_000;

/**
 * In the open identity dialog, with `address` already typed: sends the code, reads it from the mail the fake server
 * received, types it and waits for "Verified". Needs the app password (storeAppPassword). The server gives one code a
 * minute to a person, so when an earlier scenario just asked for one, this waits that minute out and asks again.
 */
export async function verifyAddress(page, mock, address) {
  const codeBox = `${DIALOG} [data-verify-code]`;
  await page.locator(`${DIALOG} [data-verify-send]`).click();
  const answered = () => page.waitForFunction((box, error) => document.querySelector(box) !== null || document.querySelector(error) !== null, {}, codeBox, `${DIALOG} .verify-box .field-error`);
  await answered();
  if ((await page.$(codeBox)) === null) {
    await new Promise((resolve) => {
      setTimeout(resolve, COOLDOWN_MS);
    });
    await page.locator(`${DIALOG} [data-verify-send]`).click();
    await page.waitForSelector(codeBox);
  }
  const code = await emailedCode(mock, address);
  await page.type(codeBox, code);
  await page.locator(`${DIALOG} [data-verify-confirm]`).click();
  await page.waitForSelector(`${DIALOG} .verify-done`);
  return code;
}
