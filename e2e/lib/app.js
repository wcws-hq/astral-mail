/** Steps every scenario needs: signing in through the real sign-in page and waiting for the app to be usable. */

export const DEMO_USER = 'demo@example.test';
export const DEMO_PASSWORD = 'demo-password';
/** The code the mock asks for when the stack runs with MOCK_TOTP=1. */
export const DEMO_TOTP = '123456';

const READY_TIMEOUT_MS = 20_000;

/**
 * Resolves when the signed-in app has drawn its sidebar and the current view (no "Opening your mailbox" spinner left).
 * @param {import('puppeteer-core').Page} page
 */
export async function appReady(page) {
  await page.waitForFunction(
    () => {
      const view = document.querySelector('#view');
      return document.querySelector('#mailFolders a') !== null && view !== null && view.childElementCount > 0 && view.querySelector(':scope > .state-block[role="status"]') === null;
    },
    { timeout: READY_TIMEOUT_MS },
  );
}

/**
 * Fills in the sign-in form and submits it. It does not wait for the outcome: a scenario waits for what it expects
 * (the app, an error, the verification code field).
 * @param {import('puppeteer-core').Page} page
 * @param {{user?: string, password?: string, code?: string}} [credentials]
 */
export async function submitSignIn(page, { user = DEMO_USER, password = DEMO_PASSWORD, code } = {}) {
  const fill = async (selector, value) => {
    await page.$eval(selector, (input) => {
      input.value = '';
    });
    await page.type(selector, value);
  };
  await fill('#loginEmail', user);
  await fill('#loginPassword', password);
  if (code !== undefined) await fill('#loginCode', code);
  await page.click('#loginSubmit');
}

/**
 * Signs in through the sign-in page and waits for the app.
 * @param {import('puppeteer-core').Page} page
 * @param {string} baseUrl
 * @param {{user?: string, password?: string}} [credentials]
 */
export async function signIn(page, baseUrl, credentials) {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'load' });
  await page.waitForSelector('#loginSubmit');
  await submitSignIn(page, credentials);
  await page.waitForFunction(() => window.location.pathname === '/', { timeout: READY_TIMEOUT_MS });
  await appReady(page);
}

/**
 * Goes to a route of the signed-in app ("#/settings/display") and waits for it to be drawn. Going to another area
 * (mail, calendar, settings...) replaces the view, and this waits for that; within one area the app only updates what is
 * there, so wait for the content you expect afterwards.
 * @param {import('puppeteer-core').Page} page
 * @param {string} hash
 */
export async function openRoute(page, hash) {
  await page.evaluate(async (target) => {
    if (window.location.hash === target) return;
    const areaOf = (value) => value.replace(/^#\/?/, '').split(/[/?]/)[0] || 'mail';
    const view = document.querySelector('#view');
    const replaced =
      areaOf(window.location.hash) === areaOf(target)
        ? Promise.resolve()
        : new Promise((resolve) => {
            new MutationObserver((_records, observer) => {
              observer.disconnect();
              resolve();
            }).observe(view, { childList: true });
          });
    const routed = new Promise((resolve) => {
      window.addEventListener('hashchange', resolve, { once: true });
    });
    window.location.hash = target;
    await routed;
    await replaced;
  }, hash);
  await appReady(page);
}

/**
 * Waits for a toast whose text contains `text` (or matches it) and resolves to its text.
 * @param {import('puppeteer-core').Page} page
 * @param {string | RegExp} text
 */
export async function waitForToast(page, text, timeout = 10_000) {
  const source = text instanceof RegExp ? text.source : null;
  const flags = text instanceof RegExp ? text.flags : '';
  const handle = await page.waitForFunction(
    (literal, pattern, patternFlags) => {
      const matcher = pattern === null ? null : new RegExp(pattern, patternFlags);
      for (const node of document.querySelectorAll('#toastStack .toast')) {
        const content = node.textContent.trim();
        if (matcher ? matcher.test(content) : content.includes(literal)) return content;
      }
      return false;
    },
    { timeout },
    source === null ? text : '',
    source,
    flags,
  );
  return handle.jsonValue();
}
