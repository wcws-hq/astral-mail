/**
 * Reads the cards of a message on a thread of its own, never on the thread that serves requests.
 *
 * A message is whatever a stranger chose to send, and a small crafted one can keep the parsers it goes through (MIME, HTML,
 * JSON-LD, Microdata, iCalendar) busy for a very long time: misnested HTML costs the tree builder quadratic time (seconds
 * for a megabyte), and an invitation that brings a time zone of its own can make the rule expansion run for minutes and
 * use up the memory. On the main thread that stops every request of every user, and running out of memory there ends the
 * process with every session in it.
 *
 * So one worker thread does the reading, one message at a time. A read that passes the deadline, or needs more memory than
 * the thread is allowed, ends that thread (the next read starts a fresh one) and the message has no cards. The server keeps
 * answering throughout.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Card } from './model.ts';

/** One message to read: its source, whose mailbox it is in, and what the image addresses are signed with. */
export interface ReadJob {
  readonly source: Uint8Array;
  readonly selfEmail: string;
  readonly secret: string;
  readonly now: number;
}

export interface CardReaderOptions {
  /** How long one message may take, counted from the moment the thread gets it. */
  readonly deadlineMs?: number;
  /** The most memory the thread's heap may grow to. */
  readonly maxHeapMb?: number;
}

/** Honest mail is read in well under a second (8 MB of it in about one); nothing is worth waiting longer than this for. */
const DEADLINE_MS = 4_000;
const MAX_HEAP_MB = 128;
/** The thread's file sits next to this one with the same extension: .ts when Node runs the sources, .js when it runs the build. */
const THREAD_FILE = new URL(`./reader-thread${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url);

interface Thread {
  readonly worker: Worker;
  /** Settles when the thread has loaded the parsers (true) or ended before it could (false). */
  readonly ready: Promise<boolean>;
}

export class CardReader {
  private readonly deadlineMs: number;
  private readonly maxHeapMb: number;
  private thread: Thread | undefined;
  /** The read before the next one: reads run one after another. */
  private last: Promise<unknown> = Promise.resolve();

  public constructor(options: CardReaderOptions = {}) {
    this.deadlineMs = options.deadlineMs ?? DEADLINE_MS;
    this.maxHeapMb = options.maxHeapMb ?? MAX_HEAP_MB;
  }

  /** The cards of the message, or undefined when reading it took too long or too much memory. Never rejects. */
  public read(job: ReadJob): Promise<readonly Card[] | undefined> {
    const result = this.last.then(() => this.run(job));
    this.last = result;
    return result;
  }

  /** Ends the thread. A later read starts a new one. */
  public async close(): Promise<void> {
    const thread = this.thread;
    this.thread = undefined;
    await thread?.worker.terminate();
  }

  private start(): Thread {
    const worker = new Worker(THREAD_FILE, { resourceLimits: { maxOldGenerationSizeMb: this.maxHeapMb } });
    // The thread never keeps the process alive: it only works while a request waits for it.
    worker.unref();
    // Out of memory, or a fault inside a parser: the exit that follows is what a read reacts to.
    worker.on('error', () => undefined);
    const ready = new Promise<boolean>((resolve) => {
      worker.once('message', () => {
        resolve(true);
      });
      worker.once('exit', () => {
        resolve(false);
        if (this.thread?.worker === worker) this.thread = undefined;
      });
    });
    return { worker, ready };
  }

  private async run(job: ReadJob): Promise<readonly Card[] | undefined> {
    const thread = (this.thread ??= this.start());
    if (!(await thread.ready)) return undefined;
    const { worker } = thread;
    return new Promise((resolve) => {
      const settle = (cards: readonly Card[] | undefined): void => {
        clearTimeout(deadline);
        worker.off('message', settle);
        worker.off('exit', gone);
        resolve(cards);
      };
      const gone = (): void => {
        settle(undefined);
      };
      const deadline = setTimeout(() => void worker.terminate(), this.deadlineMs);
      worker.once('message', settle);
      worker.once('exit', gone);
      worker.postMessage(job);
    });
  }
}
