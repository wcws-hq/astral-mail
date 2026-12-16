/* eslint-disable security/detect-non-literal-regexp, security/detect-possible-timing-attacks -- a development fake: the patterns are the ones the app built, and nothing here is secret */
/**
 * A development stand-in for mailcow's sync job API (imapsync), for the fake mailcow (dev/fake-mailcow.ts), written from the same
 * sources as the app's client (server/mailcow-syncjobs.ts): mailcow-dockerized 2026-10 (the legacy model, where the job carries
 * host1, port1 and enc1) and 2026-11 (sync sources, `source_id`, custom_params as {o, v} pairs). Either can be chosen.
 *
 *   GET  /api/v1/get/syncjob_source/all          404 `route not found` in the legacy model, as 2026-10 answers
 *   GET  /api/v1/get/syncjob_source/{id}
 *   POST /api/v1/add/syncjob_source              POST /api/v1/delete/syncjob_source
 *   POST /api/v1/add/syncjob                     POST /api/v1/delete/syncjob
 *   GET  /api/v1/get/syncjobs/{mailbox}[/no_log] GET  /api/v1/get/mailbox/{mailbox}
 *
 * It keeps mailcow's quirks: refusals are HTTP 200 with `type: danger`, an empty list is `{}`, the add answer carries no id, the
 * password is never returned, the exclude pattern is checked the way PHP does (`preg_match("/" . $exclude . "/")`, so an unescaped
 * slash is refused) and must fit 500 characters, a valid interval is 1 to 43800 minutes, and the log of a job exists only once its
 * run has ended (the runner stores imapsync's output when it finishes).
 *
 * Nothing is run. A job moves through time: it waits (`queueMs`), runs (`runMs`) while the number of messages in the mailbox grows,
 * then ends with a log in imapsync's real format (the lines of mailcow issue #3441 and imapsync discussion #463). What it copies is
 * what the fake remote account holds, less the folders its exclude pattern matches. An account whose name starts with `late-auth`
 * fails the run with a wrong-password log, `late-quota` with an over-quota one and `late-partial` with a run that ends with errors.
 * A job deleted while it runs still finishes (mailcow cannot stop a running imapsync), a job deleted before it starts never does.
 */

const IMAPSYNC_WHITELIST = ['maxbytesafter', 'maxsleep', 'gmail1', 'folder', 'folderfirst', 'folderlast', 'maxsize', 'minage'];
const OPTION_RULES: Readonly<Record<string, boolean | string>> = { maxbytesafter: '[0-9]+', maxsleep: '[0-9]+', gmail1: false, folder: true, folderfirst: true, folderlast: true, maxsize: '[0-9]+', minage: '[0-9]+' };
const MAX_EXCLUDE = 500;
const SOURCE_PREFIX = 'astral-mail import ';

export type FakeSyncModel = 'sources' | 'legacy';

export interface RemoteFolder {
  readonly path: string;
  readonly messages: number;
}

export interface FakeSyncJobsOptions {
  readonly model: FakeSyncModel;
  /** Mailboxes that exist, with the messages each holds before any copy. */
  readonly mailboxes: Readonly<Record<string, number>>;
  /** What the remote account holds, or undefined when there is no such account. */
  readonly remote: (host: string, user: string) => readonly RemoteFolder[] | undefined;
  /** How long a job waits before mailcow's runner starts it. */
  readonly queueMs?: number;
  /** How long the copy takes. */
  readonly runMs?: number;
  readonly now?: () => number;
}

export interface FakeSyncRequest {
  readonly method: string;
  readonly pathname: string;
  readonly body: string;
  readonly readOnly: boolean;
}

export interface FakeSyncAnswer {
  readonly status: number;
  readonly json: unknown;
}

interface Source {
  readonly id: number;
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly enc: string;
  readonly users: readonly string[];
}

interface Job {
  readonly id: number;
  readonly mailbox: string;
  readonly user: string;
  readonly password: string;
  readonly host: string;
  readonly port: number;
  readonly enc: string;
  readonly sourceId: number | undefined;
  readonly exclude: string;
  readonly maxAge: number;
  readonly skipCross: boolean;
  readonly bytesPerSecond: number;
  readonly customParams: unknown;
  readonly createdAt: number;
  readonly active: boolean;
  deletedAt: number | undefined;
}

export interface FakeSyncJobs {
  handle(request: FakeSyncRequest): FakeSyncAnswer | undefined;
  /** The jobs as mailcow lists them, without any password: for the end-to-end test. */
  jobs(): readonly Record<string, unknown>[];
  sources(): readonly Record<string, unknown>[];
  /** What was sent to add/syncjob, with the password replaced, for the test to check the mapping. */
  readonly added: Record<string, unknown>[];
  messages(mailbox: string): number;
}

type Plan = { readonly total: number; readonly folders: readonly RemoteFolder[]; readonly failure: 'auth' | 'quota' | 'partial' | 'unknown-account' | undefined };

const success = (msg: unknown): FakeSyncAnswer => ({ status: 200, json: [{ type: 'success', log: ['syncjob', 'x'], msg }] });
const danger = (msg: unknown): FakeSyncAnswer => ({ status: 200, json: [{ type: 'danger', log: ['syncjob', 'x'], msg }] });
const listed = (rows: readonly unknown[]): FakeSyncAnswer => ({ status: 200, json: rows.length === 0 ? {} : rows });

/** True when the pattern has a slash that is not escaped: PHP's preg_match("/" . $exclude . "/") would end the pattern there. */
function hasBareSlash(pattern: string): boolean {
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern[index] === '\\') index += 1;
    else if (pattern[index] === '/') return true;
  }
  return false;
}

function timestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** imapsync's output for a run, in the format of the real logs this was checked against. */
function logOf(job: Job, plan: Plan, endedAt: number): string {
  const header = [
    'Here is imapsync 2.314 on host mail.example.test, a linux system with 0.0/1.9 free GiB of RAM',
    'with Perl 5.28.1 and Mail::IMAPClient 3.42',
    `Transfer started at ${new Date(job.createdAt).toUTCString()}`,
    `Command line used, run by /usr/bin/perl:`,
    `/usr/local/bin/imapsync --tmpdir /tmp --nolog --nofoldersizes --addheader --exclude ${job.exclude} --automap --host1 ${job.host} --user1 ${job.user} --passfile1 /tmp/imapsync.Urh78rf --port1 ${job.port} --host2 localhost --user2 ${job.mailbox}*master --passfile2 /tmp/imapsync.It1aHDD --no-modulesversion --noreleasecheck`,
    '',
  ];
  if (plan.failure === 'auth') {
    return [
      ...header,
      `Host1: connecting and login on host1 [${job.host}] port [${job.port}] with user [${job.user}]`,
      `Host1 failure: Error login on [${job.host}] with user [${job.user}] auth [LOGIN]: 2 NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`,
      'Exiting with return value 161 (EXIT_AUTHENTICATION_FAILURE_USER1) 1/50 nb_errors/max_errors PID 17382',
      '',
    ].join('\n');
  }
  const lines = [...header, '++++ Listing folders', `Host1: found ${plan.folders.length} folders.`, `++++ Looping on each one of ${plan.folders.length} folders to sync`];
  const copyLimit = plan.failure === 'quota' ? Math.floor(plan.total * 0.4) : plan.failure === 'partial' ? Math.floor(plan.total * 0.9) : plan.total;
  let copied = 0;
  let bytes = 0;
  for (const [index, folder] of plan.folders.entries()) {
    lines.push(`Folder ${String(index + 1).padStart(5)}/${plan.folders.length} [${folder.path}]`.padEnd(40) + `-> [${folder.path}]`);
    lines.push(`Host1: folder [${folder.path}] has ${folder.messages} messages in total (mentioned by SELECT)`);
    for (let uid = 1; uid <= folder.messages && copied < copyLimit; uid += 1) {
      const size = 2_000 + ((uid * 7_919) % 60_000);
      copied += 1;
      bytes += size;
      lines.push(`msg ${folder.path}/${uid} {${size}}`.padEnd(30) + ` copied to ${folder.path}/${uid}`.padEnd(30) + ` ${(copied / 3).toFixed(2)} msgs/s  ${(bytes / 1024 / 9).toFixed(3)} KiB/s ${(bytes / 1024).toFixed(3)} KiB copied`);
    }
  }
  const seconds = Math.max(1, (endedAt - job.createdAt) / 1000);
  const exit = plan.failure === 'quota' ? '113 (EXIT_OVERQUOTA) 1/50' : plan.failure === 'partial' ? '111 (EXIT_WITH_ERRORS) 3/50' : '0 (EX_OK: successful termination) 0/50';
  lines.push(
    '++++ End looping on each folder',
    '++++ Statistics',
    `Transfer started on                     : ${new Date(job.createdAt).toUTCString()}`,
    `Transfer ended on                       : ${new Date(endedAt).toUTCString()}`,
    `Transfer time                           : ${seconds.toFixed(1)} sec`,
    `Folders synced                          : ${plan.folders.length}/${plan.folders.length} synced`,
    `Messages transferred                    : ${copied} `,
    'Messages skipped                        : 0',
    `Total bytes transferred                 : ${bytes} (${(bytes / 1024 / 1024).toFixed(3)} MiB)`,
    plan.failure === undefined ? 'Detected 0 errors' : 'Detected 3 errors',
    `Exiting with return value ${exit} nb_errors/max_errors PID 351`,
    '',
  );
  return lines.join('\n');
}

export function createFakeSyncJobs(options: FakeSyncJobsOptions): FakeSyncJobs {
  const now = options.now ?? Date.now;
  const queueMs = options.queueMs ?? 1_500;
  const runMs = options.runMs ?? 6_000;
  const legacy = options.model === 'legacy';
  const sources: Source[] = [];
  const all: Job[] = [];
  const added: Record<string, unknown>[] = [];
  let nextId = 1;

  const plans = new Map<number, Plan>();
  const planOf = (job: Job): Plan => {
    const known = plans.get(job.id);
    if (known) return known;
    const remote = options.remote(job.host, job.user);
    const matcher = job.exclude === '' ? undefined : new RegExp(job.exclude);
    const folders = (remote ?? []).filter((folder) => !matcher?.test(folder.path));
    const full = folders.reduce((total, folder) => total + folder.messages, 0);
    const failure = remote === undefined ? 'unknown-account' : job.user.startsWith('late-auth') ? 'auth' : job.user.startsWith('late-quota') ? 'quota' : job.user.startsWith('late-partial') ? 'partial' : undefined;
    const plan: Plan = { total: job.skipCross ? Math.floor(full * 0.8) : full, folders, failure: failure === 'unknown-account' ? 'auth' : failure };
    plans.set(job.id, plan);
    return plan;
  };

  const startAt = (job: Job): number => job.createdAt + queueMs;
  const endAt = (job: Job): number => startAt(job) + runMs;

  /** Messages the job has put into the mailbox by `at`. A job deleted before it started never does; one deleted while running goes on. */
  const copiedBy = (job: Job, at: number): number => {
    if (job.deletedAt !== undefined && job.deletedAt < startAt(job)) return 0;
    if (!job.active || at < startAt(job)) return 0;
    const plan = planOf(job);
    if (plan.failure === 'auth') return 0;
    const reachable = plan.failure === 'quota' ? Math.floor(plan.total * 0.4) : plan.failure === 'partial' ? Math.floor(plan.total * 0.9) : plan.total;
    return Math.min(reachable, Math.floor(reachable * Math.min(1, (at - startAt(job)) / runMs)));
  };

  const messages = (mailbox: string): number => {
    const at = now();
    return (options.mailboxes[mailbox] ?? 0) + all.filter((job) => job.mailbox === mailbox).reduce((total, job) => total + copiedBy(job, at), 0);
  };

  const row = (job: Job, withLog: boolean): Record<string, unknown> => {
    const at = now();
    const running = job.active && at >= startAt(job) && at < endAt(job);
    const ended = job.active && at >= endAt(job);
    const plan = planOf(job);
    const failed = ended && plan.failure !== undefined;
    const base: Record<string, unknown> = {
      id: job.id,
      user2: job.mailbox,
      user1: job.user,
      active: job.active ? '1' : '0',
      is_running: running ? 1 : 0,
      last_run: ended ? timestamp(endAt(job)) : null,
      success: ended ? (failed ? 0 : 1) : null,
      exit_status: ended ? (plan.failure === 'auth' ? 'EXIT_AUTHENTICATION_FAILURE_USER1' : plan.failure === 'quota' ? 'EXIT_OVERQUOTA' : plan.failure === 'partial' ? 'EXIT_WITH_ERRORS' : 'EX_OK') : null,
      exclude: job.exclude,
      maxage: job.maxAge,
      mins_interval: '43800',
      maxbytespersecond: String(job.bytesPerSecond),
      subfolder2: '',
      custom_params: legacy ? job.customParams : JSON.stringify(job.customParams),
      automap: 1,
      skipcrossduplicates: job.skipCross ? 1 : 0,
      delete1: 0,
      delete2: 0,
      delete2duplicates: 0,
      subscribeall: 1,
      dry: 0,
      created: timestamp(job.createdAt),
      log: withLog && ended ? logOf(job, plan, endAt(job)) : '',
    };
    if (legacy) return { ...base, host1: job.host, port1: job.port, enc1: job.enc, authmech1: 'PLAIN' };
    const source = sources.find((candidate) => candidate.id === job.sourceId);
    return { ...base, source_id: job.sourceId, source_name: source?.name, source_host: source?.host, source_port: source?.port, source_enc: source?.enc };
  };

  const visible = (mailbox?: string): Job[] => all.filter((job) => job.deletedAt === undefined && (mailbox === undefined || job.mailbox === mailbox));

  const customParamsError = (raw: unknown): string | undefined => {
    if (legacy) {
      if (typeof raw !== 'string') return 'bad option';
      for (const piece of raw.split('-')) {
        if (piece.trim() === '') continue;
        const name = piece.includes('=') ? (piece.split('=')[0] ?? '') : piece.trimEnd();
        if (name.includes(' ')) return 'bad character SPACE';
        if (!IMAPSYNC_WHITELIST.includes(name.toLowerCase())) return `bad option ${name}`;
      }
      return undefined;
    }
    if (!Array.isArray(raw)) return 'imapsync_custom_params_format';
    for (const pair of raw as { o?: unknown; v?: unknown }[]) {
      const name = typeof pair.o === 'string' ? pair.o : '';
      const value = typeof pair.v === 'string' ? pair.v : '';
      const rule = OPTION_RULES[name];
      if (rule === undefined) return 'imapsync_custom_param_invalid';
      const valid = rule === false ? value === '' : rule === true ? value !== '' : new RegExp(`^(?:${rule})$`).test(value);
      if (!valid) return 'imapsync_custom_param_value';
    }
    return undefined;
  };

  const addSource = (body: Record<string, unknown>): FakeSyncAnswer => {
    const name = typeof body['name'] === 'string' ? body['name'] : '';
    const host = typeof body['host'] === 'string' ? body['host'] : '';
    const port = Number(body['port']);
    const enc = typeof body['enc'] === 'string' ? body['enc'] : '';
    const users = Array.isArray(body['users']) ? body['users'].filter((user): user is string => typeof user === 'string').map((user) => user.toLowerCase()) : [];
    if (name === '' || name.length > 100) return danger('imapsync_source_name_invalid');
    if (host === '' || !/^[A-Za-z0-9.-]+$/.test(host)) return danger('imapsync_source_host_invalid');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return danger('imapsync_source_port_invalid');
    if (!['TLS', 'SSL', 'PLAIN'].includes(enc)) return danger('imapsync_source_enc_invalid');
    if (body['scope'] === 'user' && users.some((user) => options.mailboxes[user] === undefined)) return danger('access_denied');
    if (sources.some((source) => source.name === name)) return danger(['object_exists', name]);
    sources.push({ id: nextId, name, host, port, enc, users });
    nextId += 1;
    return success(['imapsync_source_added', name]);
  };

  const addJob = (body: Record<string, unknown>): FakeSyncAnswer => {
    const mailbox = typeof body['username'] === 'string' ? body['username'].toLowerCase() : '';
    if (options.mailboxes[mailbox] === undefined) return danger('access_denied');
    const exclude = typeof body['exclude'] === 'string' ? body['exclude'] : '';
    const interval = Number(body['mins_interval']);
    if (!Number.isInteger(interval) || interval < 1 || interval > 43_800) return danger('access_denied');
    try {
      new RegExp(exclude);
    } catch {
      return danger('access_denied');
    }
    if (hasBareSlash(exclude)) return danger('access_denied');
    if (exclude.length > MAX_EXCLUDE) return danger(['mysql_error', 'Data too long for column exclude']);
    const problem = customParamsError(body['custom_params']);
    if (problem !== undefined) return danger(problem);
    const user = typeof body['user1'] === 'string' ? body['user1'] : '';
    const password = typeof body['password1'] === 'string' ? body['password1'] : '';
    if (user === '' || user.length > 255) return danger('imapsync_user1_invalid');
    let host: string;
    let port: number;
    let enc: string;
    let sourceId: number | undefined;
    if (legacy) {
      host = typeof body['host1'] === 'string' ? body['host1'].toLowerCase() : '';
      port = Number(body['port1']);
      enc = typeof body['enc1'] === 'string' ? body['enc1'] : '';
      if (!Number.isInteger(port) || port < 1 || port > 65_535 || !['TLS', 'SSL', 'PLAIN'].includes(enc)) return danger('access_denied');
    } else {
      sourceId = Number(body['source_id']);
      const source = sources.find((candidate) => candidate.id === sourceId && candidate.users.includes(mailbox));
      if (!source) return danger('imapsync_source_unavailable');
      ({ host, port, enc } = source);
      if (password === '') return danger('password_empty');
    }
    if (visible(mailbox).some((job) => job.user === user && (legacy ? job.host === host : job.sourceId === sourceId))) return danger(['object_exists', `${host} / ${user}`]);
    const maxAge = Number(body['maxage']);
    const speed = Number(body['maxbytespersecond']);
    all.push({
      id: nextId,
      mailbox,
      user,
      password,
      host,
      port,
      enc,
      sourceId,
      exclude,
      maxAge: Number.isInteger(maxAge) && maxAge > 0 ? maxAge : 0,
      skipCross: body['skipcrossduplicates'] === '1' || body['skipcrossduplicates'] === 1,
      bytesPerSecond: Number.isInteger(speed) && speed > 0 ? speed : 0,
      customParams: body['custom_params'],
      createdAt: now(),
      active: body['active'] === '1' || body['active'] === 1,
      deletedAt: undefined,
    });
    added.push({ ...body, password1: '*' });
    nextId += 1;
    return success(['mailbox_modified', mailbox]);
  };

  const idsOf = (body: unknown): string[] => (Array.isArray(body) ? body.map((id) => String(id)) : []);

  const handle = (request: FakeSyncRequest): FakeSyncAnswer | undefined => {
    const { method, pathname } = request;
    if (method === 'GET') {
      if (pathname === '/api/v1/get/syncjob_source/all' || pathname.startsWith('/api/v1/get/syncjob_source/')) {
        if (legacy) return { status: 404, json: { type: 'error', msg: 'route not found' } };
        const id = pathname.slice('/api/v1/get/syncjob_source/'.length);
        const shown = (source: Source): Record<string, unknown> => ({ id: source.id, name: source.name, host1: source.host, port1: source.port, enc1: source.enc, host: source.host, port: source.port, enc: source.enc, users: source.users, created_by: 'admin', scope: 'user', active: 1 });
        if (id === 'all') return listed(sources.map(shown));
        const found = sources.find((source) => String(source.id) === id);
        return { status: 200, json: found ? shown(found) : {} };
      }
      const jobs = /^\/api\/v1\/get\/syncjobs\/([^/]+)(\/no_log)?$/.exec(pathname);
      if (jobs) return listed(visible((jobs[1] ?? '').toLowerCase()).map((job) => row(job, jobs[2] === undefined)));
      const mailbox = /^\/api\/v1\/get\/mailbox\/([^/]+)$/.exec(pathname);
      if (mailbox) {
        const name = decodeURIComponent(mailbox[1] ?? '').toLowerCase();
        if (options.mailboxes[name] === undefined) return { status: 200, json: {} };
        return { status: 200, json: { username: name, messages: messages(name), quota_used: messages(name) * 38_000, quota: 3_221_225_472, active: 1 } };
      }
      return undefined;
    }
    const known = ['/api/v1/add/syncjob', '/api/v1/add/syncjob_source', '/api/v1/delete/syncjob', '/api/v1/delete/syncjob_source'];
    if (method !== 'POST' || !known.includes(pathname)) return undefined;
    if (request.readOnly) return { status: 403, json: { type: 'error', msg: 'API read/write access denied' } };
    let body: unknown;
    try {
      body = JSON.parse(request.body);
    } catch {
      return { status: 400, json: { type: 'error', msg: "Request body doesn't contain valid json!" } };
    }
    const record = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    switch (pathname) {
      case '/api/v1/add/syncjob_source':
        return legacy ? { status: 404, json: { type: 'error', msg: 'route not found' } } : addSource(record);
      case '/api/v1/add/syncjob':
        return addJob(record);
      case '/api/v1/delete/syncjob': {
        const answers = idsOf(body).map((id) => {
          const job = visible().find((candidate) => String(candidate.id) === id);
          if (!job) return { type: 'danger', log: ['syncjob', 'delete'], msg: 'access_denied' };
          job.deletedAt = now();
          return { type: 'success', log: ['syncjob', 'delete'], msg: ['deleted_syncjob', id] };
        });
        return { status: 200, json: answers };
      }
      default: {
        const answers = idsOf(body).map((id) => {
          const index = sources.findIndex((candidate) => String(candidate.id) === id);
          const source = sources[index];
          if (!source) return { type: 'danger', log: ['syncjob', 'delete'], msg: 'access_denied' };
          if (visible().some((job) => job.sourceId === source.id)) return { type: 'danger', log: ['syncjob', 'delete'], msg: ['imapsync_source_in_use', source.name] };
          sources.splice(index, 1);
          return { type: 'success', log: ['syncjob', 'delete'], msg: ['imapsync_source_deleted', source.name] };
        });
        return { status: 200, json: answers };
      }
    }
  };

  return {
    handle,
    jobs: () => visible().map((job) => ({ ...row(job, false), source_id: job.sourceId, host: job.host, mailbox: job.mailbox })),
    sources: () => sources.map((source) => ({ id: source.id, name: source.name, host: source.host, users: source.users, prefixed: source.name.startsWith(SOURCE_PREFIX) })),
    added,
    messages,
  };
}
