/**
 * Watches a page for the things every scenario must be free of: uncaught page errors, console errors, failed requests to
 * the app itself and a page wider than its window.
 */

/**
 * Console errors that are not defects. Keep this list short and say why for each entry.
 *  - "Failed to load resource: ..." is Chrome's own echo of a request that failed or was answered with a status of 400 or
 *    more. Those requests are judged below with their address and status (and must be allowed by name when a scenario
 *    expects one), so the echo would only count the same event twice, without saying which request it was.
 */
const CONSOLE_ALLOWLIST = [/^Failed to load resource: /];

/** A request the page cancelled itself (a reload, leaving the page, an aborted search): not a failure. */
const ABORTED = 'net::ERR_ABORTED';
const HTTP_ERROR = 400;
/** scrollWidth and clientWidth are whole numbers of a width that need not be one. */
const OVERFLOW_TOLERANCE_PX = 1;

/**
 * @param {import('puppeteer-core').Page} page
 * @param {string} origin The app's origin; only requests to it are judged.
 */
export function watchPage(page, origin) {
  const problems = [];
  const log = [];
  const allowed = [];
  const external = [];
  /** The URL of every request the page made to the app, in order, as "METHOD /path?query". */
  const requests = [];

  const note = (line, isProblem) => {
    log.push(line);
    if (isProblem) problems.push(line);
  };
  const local = (url) => url.startsWith(`${origin}/`);
  const describe = (request, outcome) => `${request.method()} ${request.url().slice(origin.length)} -> ${outcome}`;
  const expected = (line) => allowed.some((pattern) => pattern.test(line));

  page.on('pageerror', (error) => {
    note(`[page error] ${error?.stack ?? String(error)}`, true);
  });
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() !== 'error') {
      if (message.type() === 'warn') log.push(`[console warning] ${text}`);
      return;
    }
    note(`[console error] ${text} (${message.location()?.url ?? 'no source'})`, !CONSOLE_ALLOWLIST.some((pattern) => pattern.test(text)));
  });
  page.on('request', (request) => {
    const url = request.url();
    if (local(url)) requests.push(`${request.method()} ${url.slice(origin.length)}`);
    else if (/^https?:/.test(url)) external.push(url);
  });
  page.on('response', (response) => {
    if (response.status() < HTTP_ERROR || !local(response.url())) return;
    const line = describe(response.request(), response.status());
    note(`[request] ${line}`, !expected(line));
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'failed';
    if (!local(request.url()) || reason === ABORTED) return;
    const line = describe(request, reason);
    note(`[request] ${line}`, !expected(line));
  });

  return {
    /**
     * Declares a failing request this scenario expects. The pattern is tested against "METHOD /path?query -> outcome",
     * where the outcome is the HTTP status or Chrome's network error, for example /POST \/api\/auth\/login -> 401/.
     * @param {RegExp} pattern
     */
    allow(pattern) {
      allowed.push(pattern);
    },
    /** Everything that went wrong so far and was not allowed. */
    problems: () => [...problems],
    /** Every console error and failed request seen, allowed or not (for the failure report). */
    log: () => [...log],
    /** Addresses outside the app that the page asked for (remote images and the like). */
    external: () => [...external],
    requests: () => [...requests],
    /** A page wider than its window scrolls sideways; resolves to a description of the overflow, or null. */
    async overflow() {
      if (page.isClosed()) return null;
      return page.evaluate((tolerance) => {
        const root = document.scrollingElement ?? document.documentElement;
        if (root.scrollWidth - root.clientWidth <= tolerance) return null;
        // Name what sticks out, so the report says more than two numbers.
        const limit = root.clientWidth + tolerance;
        const wide = [...document.querySelectorAll('body *')].filter((element) => element.getBoundingClientRect().right > limit && element.getClientRects().length > 0).slice(0, 5);
        const names = wide.map((element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.classList.length > 0 ? `.${[...element.classList].join('.')}` : ''}`);
        return `the page scrolls sideways at ${window.location.hash || window.location.pathname}: content is ${root.scrollWidth}px wide in a ${root.clientWidth}px window (${names.join(', ')})`;
      }, OVERFLOW_TOLERANCE_PX);
    },
  };
}
