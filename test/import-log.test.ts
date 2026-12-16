import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { parseImapsyncLog, problemFromStatus, problemFromText } from '../server/import-log.ts';

/**
 * Real imapsync output, taken from public bug reports (fixtures in test/fixtures/imapsync):
 *  - mailcow-3441-success.log: a run by mailcow's runner (mailcow-dockerized issue #3441, imapsync 1.977, `--nofoldersizes`). The
 *    reporter shortened the message lines with "..." and masked the host names.
 *  - mailcow-2734-gmail-login-failed.log: a mailcow run against Gmail that Google refused (mailcow-dockerized issue #2734).
 *  - imapsync-178-login-failed.log: imapsync issue #178, a refused login with --debugimap1. Its host, user name and password are
 *    replaced here by example values; that log also holds the raw `Sending: 2 LOGIN ...` line a debug run prints.
 * The lines of the folder size listing and the ETA come from imapsync discussion #463; GitHub shows that log on one line, so the
 * line breaks were put back where imapsync prints them.
 */
const fixture = (name: string): Promise<string> => readFile(new URL(`./fixtures/imapsync/${name}`, import.meta.url), 'utf8');

describe('a log that ended well (mailcow issue #3441)', () => {
  it('reads the figures of the statistics block', async () => {
    const parsed = parseImapsyncLog(await fixture('mailcow-3441-success.log'));
    assert.equal(parsed.ended, true);
    assert.equal(parsed.exitCode, 0);
    assert.equal(parsed.exitStatus, 'EX_OK');
    assert.equal(parsed.foldersToSync, 6);
    assert.equal(parsed.foldersDone, 6);
    assert.equal(parsed.transferred, 230);
    assert.equal(parsed.skipped, 0);
    assert.equal(parsed.bytes, 26_373_806);
    assert.equal(parsed.seconds, 20.3);
    assert.equal(parsed.errors, 0);
    assert.equal(parsed.problem, undefined);
    assert.equal(parsed.evidence, undefined);
  });

  it('counts the message lines that are there (the reporter cut the rest out)', async () => {
    const parsed = parseImapsyncLog(await fixture('mailcow-3441-success.log'));
    assert.equal(parsed.copiedLines, 10);
  });

  it('has no message total, because mailcow runs imapsync with --nofoldersizes', async () => {
    assert.equal(parseImapsyncLog(await fixture('mailcow-3441-success.log')).sourceMessages, undefined);
  });
});

describe('logs of a refused login', () => {
  it('Gmail refusing the password (mailcow issue #2734): a wrong password, with the line that says so', async () => {
    const parsed = parseImapsyncLog(await fixture('mailcow-2734-gmail-login-failed.log'));
    assert.equal(parsed.ended, true);
    assert.equal(parsed.exitCode, 16);
    assert.equal(parsed.exitStatus, undefined, 'imapsync 1.937 prints no name after the code');
    assert.equal(parsed.problem, 'wrong_password');
    assert.match(parsed.evidence ?? '', /AUTHENTICATIONFAILED/);
    assert.equal(parsed.transferred, undefined);
  });

  it('imapsync issue #178: "NO LOGIN failed" is a wrong password', async () => {
    const parsed = parseImapsyncLog(await fixture('imapsync-178-login-failed.log'));
    assert.equal(parsed.exitCode, 16);
    assert.equal(parsed.problem, 'wrong_password');
    assert.match(parsed.evidence ?? '', /LOGIN failed/);
  });

  it('never keeps a line with a raw LOGIN command as evidence', async () => {
    const parsed = parseImapsyncLog(await fixture('imapsync-178-login-failed.log'));
    assert.doesNotMatch(parsed.evidence ?? '', /Sending|REDACTED/);
    const hostile = 'Sending: 2 LOGIN user@example.test hunter2 failed\nHost1 failure: Error login on [x] with user [y] auth [LOGIN]: 2 NO LOGIN failed\nExiting with return value 16 (EXIT_AUTHENTICATION_FAILURE_USER1) 1/50 nb_errors/max_errors PID 1\n';
    const result = parseImapsyncLog(hostile);
    assert.doesNotMatch(result.evidence ?? '', /hunter2/);
    assert.equal(result.problem, 'wrong_password');
  });
});

describe('the lines imapsync prints with the folder sizes and the ETA (discussion #463)', () => {
  const log = [
    'Host1 Nb folders: 1 folders',
    'Host1 Nb messages: 1 messages',
    '++++ Looping on each one of 1 folders to sync',
    'ETA: Friday 21 June 2024-06-21 10:36:00 -0400 EDT 0 s 1/1 msgs left',
    'Folder 1/1 [temp] -> [temp]',
    'msg temp/2 {10258438} copied to temp/1 0.27 msgs/s 2.669 MiB/s 9.783 MiB copied',
    '++++ Statistics',
    'Transfer time                           : 8.4 sec',
    'Folders synced                          : 1/1 synced',
    'Messages transferred                    : 1 ',
    'Detected 0 errors',
    'Exiting with return value 0 (EX_OK: successful termination) 0/50 nb_errors/max_errors PID 778879',
  ].join('\n');

  it('reads the message count of the source when imapsync measured it', () => {
    const parsed = parseImapsyncLog(log);
    assert.equal(parsed.sourceMessages, 1);
    assert.equal(parsed.foldersToSync, 1);
    assert.equal(parsed.transferred, 1);
    assert.equal(parsed.copiedLines, 1);
  });
});

describe('a log that is not over', () => {
  it('has not ended, and says nothing about a failure', async () => {
    const all = await fixture('mailcow-3441-success.log');
    const partial = all.slice(0, all.indexOf('Folder     3/6'));
    const parsed = parseImapsyncLog(partial);
    assert.equal(parsed.ended, false);
    assert.equal(parsed.problem, undefined);
    assert.equal(parsed.foldersToSync, 6);
    assert.equal(parsed.foldersDone, 1, 'the second folder is the one in progress');
  });

  it('an empty log is just empty', () => {
    const parsed = parseImapsyncLog('');
    assert.equal(parsed.ended, false);
    assert.equal(parsed.copiedLines, 0);
    assert.equal(parsed.problem, undefined);
  });

  it('is not fooled by CRLF line ends', async () => {
    const parsed = parseImapsyncLog((await fixture('mailcow-3441-success.log')).replaceAll('\n', '\r\n'));
    assert.equal(parsed.exitCode, 0);
    assert.equal(parsed.transferred, 230);
  });
});

describe('the exit code and the words of the log decide what went wrong', () => {
  const exit = (code: number, name: string | undefined, before = ''): string =>
    `${before}Exiting with return value ${code}${name === undefined ? '' : ` (${name})`} 1/50 nb_errors/max_errors PID 1\n`;

  it('names every exit imapsync documents', () => {
    const cases: [number, string, string][] = [
      [10, 'EXIT_CONNECTION_FAILURE', 'cannot_connect'],
      [101, 'EXIT_CONNECTION_FAILURE_HOST1', 'cannot_connect'],
      [102, 'EXIT_CONNECTION_FAILURE_HOST2', 'destination_problem'],
      [12, 'EXIT_TLS_FAILURE', 'tls_failed'],
      [16, 'EXIT_AUTHENTICATION_FAILURE', 'wrong_password'],
      [161, 'EXIT_AUTHENTICATION_FAILURE_USER1', 'wrong_password'],
      [162, 'EXIT_AUTHENTICATION_FAILURE_USER2', 'destination_problem'],
      [111, 'EXIT_WITH_ERRORS', 'partial'],
      [112, 'EXIT_WITH_ERRORS_MAX', 'partial'],
      [113, 'EXIT_OVERQUOTA', 'quota'],
      [114, 'EXIT_ERR_APPEND', 'partial'],
      [118, 'EXIT_TRANSFER_EXCEEDED', 'provider_limit'],
      [6, 'EXIT_BY_SIGNAL', 'interrupted'],
    ];
    for (const [code, name, problem] of cases) {
      assert.equal(parseImapsyncLog(exit(code, name)).problem, problem, name);
      assert.equal(parseImapsyncLog(exit(code, undefined)).problem, problem, `${name} by number alone`);
    }
  });

  it('an exit that imapsync does not document is unknown', () => {
    assert.equal(parseImapsyncLog(exit(77, 'EX_SOMETHING')).problem, 'unknown');
  });

  it('a success has no problem', () => {
    assert.equal(parseImapsyncLog(exit(0, 'EX_OK: successful termination')).problem, undefined);
  });

  it('the words of a Google refusal sharpen a wrong password into "an app password is needed"', () => {
    const log = exit(161, 'EXIT_AUTHENTICATION_FAILURE_USER1', 'Host1 failure: Error login on [imap.gmail.com] with user [a@gmail.com] auth [LOGIN]: 2 NO [ALERT] Application-specific password required: https://support.google.com/accounts/answer/185833 (Failure)\n');
    const parsed = parseImapsyncLog(log);
    assert.equal(parsed.problem, 'app_password_required');
    assert.match(parsed.evidence ?? '', /Application-specific password required/);
  });

  it('"Please log in via your web browser" (imapsync FAQ for Gmail) is also an app password problem', () => {
    const log = exit(16, undefined, 'Host1 failure: Error login on [imap.gmail.com] with user [a@gmail.com] auth [LOGIN]: 2 NO [ALERT] Please log in via your web browser: https://support.google.com/mail/accounts/answer/78754 (Failure)\n');
    assert.equal(parseImapsyncLog(log).problem, 'app_password_required');
  });

  it('IMAP switched off and too many connections are told apart from a connection failure', () => {
    const off = exit(10, 'EXIT_CONNECTION_FAILURE', '* NO [ALERT] Your account is not enabled for IMAP use. Please visit your Gmail settings page and enable your account for IMAP access. (Failure)\n');
    assert.equal(parseImapsyncLog(off).problem, 'imap_disabled');
    const many = exit(10, 'EXIT_CONNECTION_FAILURE', 'Host1 failure: can not open imap connection: * BYE Too many simultaneous connections. (Failure)\n');
    assert.equal(parseImapsyncLog(many).problem, 'too_many_connections');
  });

  it('a certificate failure in a connection exit is a TLS problem', () => {
    const log = exit(10, 'EXIT_CONNECTION_FAILURE_HOST1', 'Host1 failure: can not open imap connection on host1 [x]: SSL connect attempt failed error:1416F086:SSL routines:tls_process_server_certificate:certificate verify failed\n');
    assert.equal(parseImapsyncLog(log).problem, 'tls_failed');
  });

  it('a quota exit stays a quota problem whatever other words are in the log', () => {
    const log = exit(113, 'EXIT_OVERQUOTA', 'Host2 failure: login failed earlier\nAPPEND failed: NO [OVERQUOTA] Quota exceeded (mailbox for user is full)\n');
    assert.equal(parseImapsyncLog(log).problem, 'quota');
  });

  it('a run that ends with errors but copied most of the mail is partial', () => {
    const log = ['Messages transferred                    : 120 ', 'Detected 3 errors', exit(111, 'EXIT_WITH_ERRORS')].join('\n');
    const parsed = parseImapsyncLog(log);
    assert.equal(parsed.problem, 'partial');
    assert.equal(parsed.transferred, 120);
    assert.equal(parsed.errors, 3);
  });

  it('keeps the evidence short and on one line', () => {
    const long = `Host1 failure: Error login ${'x'.repeat(1000)}\u0000\u0007 tail`;
    const parsed = parseImapsyncLog(`${long}\n${exit(16, 'EXIT_AUTHENTICATION_FAILURE_USER1')}`);
    assert.ok((parsed.evidence ?? '').length <= 240);
    // eslint-disable-next-line no-control-regex -- control characters are exactly what the evidence must not hold
    assert.doesNotMatch(parsed.evidence ?? '', /[\u0000-\u001f]/);
  });

  it('the command line echoed at the top cannot be mistaken for the exit line', () => {
    const log = `Command line used: imapsync --user1 "Exiting with return value 16 (EXIT_AUTHENTICATION_FAILURE_USER1)"\n++++ Statistics\n${exit(0, 'EX_OK: successful termination')}`;
    assert.equal(parseImapsyncLog(log).exitCode, 0);
  });
});

describe('without a log', () => {
  it('the exit status mailcow keeps next to the log still names the reason', () => {
    assert.equal(problemFromStatus('EXIT_AUTHENTICATION_FAILURE_USER1'), 'wrong_password');
    assert.equal(problemFromStatus('EXIT_OVERQUOTA'), 'quota');
    assert.equal(problemFromStatus('OAUTH_TOKEN_NOT_READY'), 'destination_problem');
    assert.equal(problemFromStatus('EX_OK'), undefined);
    assert.equal(problemFromStatus(null), undefined);
  });

  it('the words of an IMAP server alone name a reason when they do', () => {
    assert.equal(problemFromText('NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)'), 'wrong_password');
    assert.equal(problemFromText('NO [OVERQUOTA] full'), 'quota');
    assert.equal(problemFromText('something unrelated'), undefined);
  });
});

describe('a very large log', () => {
  it('is read in one pass, fast enough to do inside a request', async () => {
    const lines = Array.from({ length: 250_000 }, (_, index) => `msg INBOX/${index + 1} {2048} copied to INBOX/${index + 1} 1.00 msgs/s 1.000 KiB/s 2.000 KiB copied`);
    const log = `${lines.join('\n')}\n${(await fixture('mailcow-3441-success.log')).split('++++ Statistics')[1] ?? ''}`.replace('Folders synced', '++++ Statistics\nFolders synced');
    const started = performance.now();
    const parsed = parseImapsyncLog(log);
    assert.equal(parsed.copiedLines, 250_000);
    assert.equal(parsed.exitCode, 0);
    assert.ok(performance.now() - started < 2_000);
  });
});
