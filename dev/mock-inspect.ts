/**
 * Development-only window into the mock's in-memory state, for the browser end-to-end suite (e2e/). It lives in the mock
 * and nowhere else: the app has no route for it, never calls it, and nothing in server/ or web/ knows it exists.
 *
 * dev/mock-sogo.ts serves it on the mock's own port, outside /SOGo and without a session:
 *   GET  /__mock/state            everything the mock modules expose (mail, preferences, calendar, contacts, mailcow sessions),
 *                                 plus `mailServer` (fake SMTP, IMAP and mailcow API, see dev/mock-mail.ts) when that is running
 *   GET  /__mock/state?part=mail  one part only
 *   POST /__mock/<action>         an action a module registered (for example `deliver` puts new mail in the inbox), with a JSON body
 *
 * A module joins by calling exposeState() and exposeAction() when it is loaded.
 */

type Reader = () => unknown;
type Action = (body: Record<string, unknown>) => unknown;

const readers = new Map<string, Reader>();
const actions = new Map<string, Action>();

export function exposeState(name: string, read: Reader): void {
  readers.set(name, read);
}

export function exposeAction(name: string, run: Action): void {
  actions.set(name, run);
}

/** Maps and Sets are what the mocks keep their state in; JSON has neither. */
function plain(_key: string, value: unknown): unknown {
  if (value instanceof Map) return Object.fromEntries(value);
  if (value instanceof Set) return [...value];
  return value;
}

/** The exposed state as JSON text: every part, or the one asked for (undefined when no module exposes it). */
export function stateJson(part: string | null, extra: Record<string, unknown> = {}): string | undefined {
  if (part !== null) {
    const read = readers.get(part);
    if (read) return JSON.stringify(read(), plain);
    return Object.hasOwn(extra, part) ? JSON.stringify(extra[part], plain) : undefined;
  }
  const state: Record<string, unknown> = { ...extra };
  for (const [name, read] of readers) state[name] = read();
  return JSON.stringify(state, plain);
}

/** Runs a registered action; undefined when there is none of that name. */
export function runAction(name: string, body: Record<string, unknown>): { result: unknown } | undefined {
  const run = actions.get(name);
  return run ? { result: run(body) } : undefined;
}
