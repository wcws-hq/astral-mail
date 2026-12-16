/**
 * Runs the browser end-to-end suite: `npm run e2e`.
 *
 *   npm run e2e                          every file under e2e/ named *.e2e.js
 *   npm run e2e -- auth compose          only files whose name contains one of these words
 *   npm run e2e -- --grep "wrong password"   only scenarios whose name matches
 *   npm run e2e -- --concurrency 2       files run side by side (default 4), each with its own dev stack and Chrome
 *
 * Each file starts its own dev stack on free ports and stops it. The exit code is 1 when a scenario failed. A failed
 * scenario leaves screenshots and a log under the directory printed at the end.
 * Environment: CHROME_PATH (the browser to drive), E2E_HEADFUL=1 (show it), E2E_ARTIFACTS (where failures are saved).
 */
import { mkdtemp, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { parseArgs } from 'node:util';

const DEFAULT_CONCURRENCY = 4;
const directory = import.meta.dirname;

const { values, positionals } = parseArgs({ options: { grep: { type: 'string' }, concurrency: { type: 'string' } }, allowPositionals: true });
const names = (await readdir(directory)).filter((name) => name.endsWith('.e2e.js')).sort();
const files = names.filter((name) => positionals.length === 0 || positionals.some((word) => name.includes(word))).map((name) => path.join(directory, name));
if (files.length === 0) {
  console.error(`No end-to-end file matches ${positionals.join(', ')}. Files: ${names.join(', ')}`);
  process.exit(1);
}

const artifacts = process.env['E2E_ARTIFACTS'] ?? (await mkdtemp(path.join(os.tmpdir(), 'astral-mail-e2e-')));
// The test files run in child processes, which inherit this.
process.env['E2E_ARTIFACTS'] = artifacts;

let failed = 0;
const stream = run({
  files,
  concurrency: Number(values.concurrency) || DEFAULT_CONCURRENCY,
  ...(values.grep === undefined ? {} : { testNamePatterns: [new RegExp(values.grep, 'i')] }),
});
stream.on('test:fail', () => {
  failed += 1;
});
stream.compose(spec).pipe(process.stdout);
stream.once('end', () => {
  if (failed === 0) return;
  console.error(`\nFailed scenarios left screenshots and logs in ${artifacts}`);
  process.exitCode = 1;
});
