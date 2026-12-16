/**
 * Starts and stops one dev stack (dev/stack.ts: mock mailcow and SOGo, fake SMTP, IMAP and mailcow API, and the app) on
 * free ports, with its own temporary directory, so several stacks can run side by side and nothing is left behind.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { until } from './wait.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const READY_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 5_000;
const START_ATTEMPTS = 3;
const OUTPUT_LIMIT = 200_000;

/** Process groups of the stacks this process started and has not stopped yet. */
const running = new Set();

function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

// A crash or Ctrl-C must not leave stacks behind: they are killed with the process that started them.
process.on('exit', () => {
  for (const pid of running) killGroup(pid, 'SIGKILL');
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

/** Asks the system for `count` different free ports. They are free when this returns; a stack that loses the race for one is started again. */
async function freePorts(count) {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    })),
  );
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

async function answers(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
}

async function attempt(env) {
  const [app, mock, smtp, imap, api, inspect, importSource] = await freePorts(7);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'astral-e2e-stack-'));
  const child = spawn(process.execPath, ['dev/stack.ts'], {
    cwd: ROOT,
    // Its own process group, so the three servers it starts can be stopped together.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      // dev/stack.ts keeps passkeys, the sign-in log and the schedule queue in the temporary directory, named after the port.
      TMPDIR: directory,
      APP_PORT: String(app),
      MOCK_PORT: String(mock),
      MOCK_SMTP_PORT: String(smtp),
      MOCK_IMAP_PORT: String(imap),
      MOCK_IMPORT_IMAP_PORT: String(importSource),
      MOCK_MAILCOW_API_PORT: String(api),
      MOCK_MAIL_INSPECT_PORT: String(inspect),
      // The mock's demo reminder pops up a minute after start, over whatever is on screen then; scenarios make their own.
      MOCK_NO_REMINDER_TEST: '1',
      ...env,
    },
  });
  running.add(child.pid);
  let output = '';
  const keep = (chunk) => {
    output = (output + chunk.toString('utf8')).slice(-OUTPUT_LIMIT);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  let exited = false;
  const gone = new Promise((resolve) => {
    child.once('exit', () => {
      exited = true;
      resolve();
    });
  });

  const stop = async () => {
    killGroup(child.pid, 'SIGTERM');
    const timer = setTimeout(() => killGroup(child.pid, 'SIGKILL'), STOP_GRACE_MS);
    await gone;
    clearTimeout(timer);
    // The servers shut down on their own a moment after the stack script; make sure none outlives it.
    killGroup(child.pid, 'SIGKILL');
    running.delete(child.pid);
    await rm(directory, { recursive: true, force: true });
  };

  const mockUrl = `http://127.0.0.1:${mock}`;
  try {
    const state = await until(
      async () => {
        if (exited) return 'exited';
        return (await answers(`http://127.0.0.1:${app}/readyz`)) && (await answers(`${mockUrl}/__mock/state?part=mailcow`)) && (await answers(`http://127.0.0.1:${inspect}/`));
      },
      { timeout: READY_TIMEOUT_MS, interval: 150, message: 'the dev stack did not become ready' },
    );
    if (state === 'exited') throw new Error('the dev stack exited while starting');
  } catch (error) {
    await stop();
    throw new Error(`${error.message}\n${output}`, { cause: error });
  }
  return {
    /** The app, on the origin passkeys need (browsers refuse them on an IP address). */
    baseUrl: `http://localhost:${app}`,
    mockUrl,
    /** What the stack's processes printed so far (the end of it). */
    output: () => output,
    stop,
  };
}

/**
 * Starts a stack. `env` adds mock flags and app settings, for example { MOCK_TOTP: '1' } or { LOGIN_MAX_FAILURES_PER_IP: '2' }.
 * @returns {Promise<{baseUrl: string, mockUrl: string, output: () => string, stop: () => Promise<void>}>}
 */
export async function startStack(env = {}) {
  let last;
  for (let tries = 0; tries < START_ATTEMPTS; tries += 1) {
    try {
      return await attempt(env);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
