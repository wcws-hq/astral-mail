/**
 * The worker thread behind reader.ts. It reads one message at a time and answers with its cards, keeps nothing between
 * messages, and may be ended by its parent at any moment (a message that takes too long or too much memory).
 */
import { parentPort } from 'node:worker_threads';
import { imageProxyPath } from './image-sign.ts';
import { buildCards } from './pipeline.ts';
import type { ReadJob } from './reader.ts';
import { loadNormalizers } from './registry.ts';

if (!parentPort) throw new Error('reader-thread.ts only runs as a worker thread');
const port = parentPort;

async function answer(job: ReadJob): Promise<void> {
  port.postMessage(await buildCards(job.source, { selfEmail: job.selfEmail, proxyImage: (url) => imageProxyPath(job.secret, job.selfEmail, url), now: job.now }));
}

port.on('message', (job: ReadJob) => void answer(job));
// Everything a read needs is loaded before the first message may come, so the deadline only ever measures the reading.
await loadNormalizers();
port.postMessage('ready');
