/**
 * Signs in to the running dev stack and screenshots a route, for visual checks with a real browser.
 *   node dev/shot.ts '#/mail/INBOX' /tmp/inbox.png [width=1440] [height=900] [full]
 * Needs `node dev/stack.ts` running. Environment: BASE_URL, CHROME_PATH, DEMO_USER, DEMO_PASSWORD.
 * Prints browser console errors and failed requests so broken views are easy to spot.
 */
import puppeteer from 'puppeteer-core';

const [, , hash = '#/mail/INBOX', output = '/tmp/shot.png', width = '1440', height = '900', mode = ''] = process.argv;
const baseUrl = process.env['BASE_URL'] ?? 'http://127.0.0.1:3917';
const chrome = process.env['CHROME_PATH'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: Number(width), height: Number(height) });
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`[console.error] ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    console.log(`[pageerror] ${String(error)}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) console.log(`[http ${response.status()}] ${response.url()}`);
  });

  await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle0' });
  await page.type('#loginEmail', process.env['DEMO_USER'] ?? 'demo@example.test');
  await page.type('#loginPassword', process.env['DEMO_PASSWORD'] ?? 'demo-password');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('#loginSubmit')]);

  await page.goto(`${baseUrl}/${hash}`, { waitUntil: 'networkidle0' });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.screenshot({ path: output, fullPage: mode === 'full' });
  console.log(`saved ${output}`);
} finally {
  await browser.close();
}
