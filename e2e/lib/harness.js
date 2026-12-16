/**
 * The frame every end-to-end file uses. A suite owns one dev stack and one Chrome; each scenario gets a fresh browser
 * context (its own cookies and storage) and is checked afterwards for page errors, console errors, failed requests to the
 * app and sideways scrolling. A failing scenario leaves screenshots and a log in the artifacts directory.
 *
 *   suite('Sign-in', { env: { MOCK_TOTP: '1' } }, (scenario) => {
 *     scenario('asks for the code', { signedIn: false }, async ({ page, stack, guard, mock }) => { ... });
 *   });
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import puppeteer from 'puppeteer-core';
import { appReady, openRoute, signIn } from './app.js';
import { watchPage } from './guard.js';
import { startStack } from './stack.js';
import { until } from './wait.js';

export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

const SCENARIO_TIMEOUT_MS = 90_000;
const SETUP_TIMEOUT_MS = 180_000;
const STACK_OUTPUT_KEPT = 6_000;
const ARTIFACTS = process.env['E2E_ARTIFACTS'] ?? path.join(os.tmpdir(), 'astral-mail-e2e');
const CHROME_CANDIDATES = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
};

function launch() {
  return puppeteer.launch({
    executablePath: process.env['CHROME_PATH'] ?? CHROME_CANDIDATES[process.platform]?.[0],
    headless: process.env['E2E_HEADFUL'] !== '1',
    args: [
      '--no-first-run',
      '--disable-background-networking',
      '--disable-component-update',
      // Nothing outside this machine is ever contacted: every other name fails to resolve, at once and the same way everywhere.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
    ],
  });
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

/** Reads the mock's recorded state and runs its dev-only actions (dev/mock-inspect.ts). */
function mockClient(mockUrl) {
  const state = async (part) => {
    const response = await fetch(`${mockUrl}/__mock/state${part === undefined ? '' : `?part=${encodeURIComponent(part)}`}`);
    assert.equal(response.status, 200, `mock state ${part ?? ''}`);
    return response.json();
  };
  return {
    /** The whole state, or one part: 'mail', 'preferences', 'calendar', 'contacts', 'mailcow', 'mailServer'. */
    state,
    /** POST /__mock/<name>: 'deliver', 'revoke-sessions', 'mailcow-mode'. Resolves to the action's result. */
    async action(name, body = {}) {
      const response = await fetch(`${mockUrl}/__mock/${name}`, { method: 'POST', body: JSON.stringify(body) });
      assert.equal(response.status, 200, `mock action ${name}`);
      return (await response.json()).result;
    },
    /** The messages the mock holds, optionally of one folder ("INBOX", "Projects/Astral"). */
    async messages(folder) {
      const { messages } = await state('mail');
      return folder === undefined ? messages : messages.filter((message) => message.folder === folder);
    },
    /** Polls one part of the state until `predicate(part)` is truthy and resolves to that value. */
    waitFor: (part, predicate, options) => until(async () => predicate(await state(part)), { message: `the mock's ${part} state did not get there`, ...options }),
  };
}

/**
 * @typedef {object} Scenario
 * @property {import('puppeteer-core').Page} page A page in a fresh browser context; signed in and showing the inbox unless the scenario says `signedIn: false`.
 * @property {import('puppeteer-core').BrowserContext} context
 * @property {ReturnType<typeof watchPage>} guard The checks of `page`; `guard.allow(/.../)` declares an expected failing request.
 * @property {{baseUrl: string, mockUrl: string}} stack
 * @property {ReturnType<typeof mockClient>} mock
 * @property {(hash: string) => Promise<void>} open Goes to a route such as "#/settings/display" and waits for it.
 * @property {() => Promise<void>} checkLayout Fails when the page scrolls sideways right now (also checked when the scenario ends).
 * @property {(options?: {viewport?: object, signedIn?: boolean, context?: 'same' | 'new'}) => Promise<{page: import('puppeteer-core').Page, guard: ReturnType<typeof watchPage>}>} newPage Another checked page: in this context, or in a second one (another browser of the same person).
 */

/**
 * Declares a suite: `define` receives `scenario(name, [options], body)`.
 * Suite options: `env` (extra environment for dev/stack.ts, such as mock flags) and `viewport` (default for its scenarios).
 * Scenario options: `signedIn` (default true), `viewport`, `route` (opened after signing in), `timeout`, and `allow`
 * (patterns for failing requests the scenario expects from the moment its pages open, as for `guard.allow`).
 * @param {string} title
 * @param {{env?: Record<string, string>, viewport?: object}} options
 * @param {(scenario: (name: string, optionsOrBody: object | ((scenario: Scenario) => Promise<void>), body?: (scenario: Scenario) => Promise<void>) => void) => void} define
 */
export function suite(title, options, define) {
  describe(title, { concurrency: false }, () => {
    const shared = { stack: null, browser: null, cookies: null };

    before(
      async () => {
        [shared.stack, shared.browser] = await Promise.all([startStack(options.env), launch()]);
      },
      { timeout: SETUP_TIMEOUT_MS },
    );
    after(async () => {
      await Promise.allSettled([shared.browser?.close(), shared.stack?.stop()]);
    });

    define((name, optionsOrBody, maybeBody) => {
      const body = typeof optionsOrBody === 'function' ? optionsOrBody : maybeBody;
      const settings = typeof optionsOrBody === 'function' ? {} : optionsOrBody;
      it(name, { timeout: settings.timeout ?? SCENARIO_TIMEOUT_MS, skip: settings.skip }, (test) => run(shared, { suite: title, name, viewport: options.viewport, ...settings }, body, test));
    });
  });
}

/** Scenarios run so far in this process: each gets its own client address (see run). */
let scenarioCount = 0;

async function run(shared, settings, body, test) {
  const { stack, browser } = shared;
  const contexts = [await browser.createBrowserContext()];
  const watched = [];
  // The app counts requests per client address (600 a minute for /api/) and every scenario would otherwise come from
  // 127.0.0.1, so a quick run of a long suite could hit that limit. Behind its reverse proxy the app reads the client
  // from X-Forwarded-For (TRUST_PROXY_HOPS is 1, also in the dev stack), so each scenario is its own client, as in production.
  scenarioCount += 1;
  const clientAddress = `10.20.${Math.floor(scenarioCount / 250)}.${(scenarioCount % 250) + 1}`;

  /** The first sign-in of a suite goes through the sign-in page; later pages reuse its session cookie, which keeps suites fast and inside the sign-in rate limit. */
  const enter = async (page, context) => {
    if (shared.cookies === null) {
      await signIn(page, stack.baseUrl);
      shared.cookies = await context.cookies();
    } else {
      await context.setCookie(...shared.cookies);
      await page.goto(`${stack.baseUrl}/`, { waitUntil: 'load' });
      await appReady(page);
    }
  };
  const openPage = async (context, { viewport = settings.viewport ?? DESKTOP, signedIn = true } = {}) => {
    const page = await context.newPage();
    await page.setViewport(viewport);
    await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientAddress });
    const guard = watchPage(page, stack.baseUrl);
    for (const pattern of settings.allow ?? []) guard.allow(pattern);
    watched.push({ page, guard });
    if (signedIn) await enter(page, context);
    return { page, guard };
  };

  try {
    const { page, guard } = await openPage(contexts[0], { signedIn: settings.signedIn !== false });
    if (settings.route !== undefined) await openRoute(page, settings.route);
    await body({
      page,
      guard,
      context: contexts[0],
      stack,
      mock: mockClient(stack.mockUrl),
      open: (hash) => openRoute(page, hash),
      checkLayout: async () => {
        assert.equal(await guard.overflow(), null);
      },
      newPage: async ({ context = 'same', ...pageOptions } = {}) => {
        if (context === 'new') contexts.push(await browser.createBrowserContext());
        return openPage(context === 'new' ? contexts.at(-1) : contexts[0], pageOptions);
      },
    });
    const problems = [];
    for (const { guard: checks } of watched) {
      problems.push(...checks.problems());
      const overflow = await checks.overflow();
      if (overflow !== null) problems.push(overflow);
    }
    assert.deepEqual(problems, [], 'the scenario finished, but the page reported problems');
  } catch (error) {
    const directory = path.join(ARTIFACTS, slug(settings.suite), slug(settings.name));
    await report(directory, watched, stack).catch(() => undefined);
    test.diagnostic(`screenshots and log: ${directory}`);
    throw error;
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
}

/** Saves what a failed scenario looked like: a screenshot of every open page, their console and request log, and the end of the stack's output. */
async function report(directory, watched, stack) {
  await mkdir(directory, { recursive: true });
  const lines = [];
  for (const [index, { page, guard }] of watched.entries()) {
    lines.push(`--- page ${index}: ${page.isClosed() ? 'closed' : page.url()}`, ...guard.log());
    if (!page.isClosed()) await page.screenshot({ path: path.join(directory, `page-${index}.png`) }).catch(() => undefined);
  }
  lines.push('--- dev stack output (end)', stack.output().slice(-STACK_OUTPUT_KEPT));
  await writeFile(path.join(directory, 'log.txt'), `${lines.join('\n')}\n`);
}
