import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import tls from 'node:tls';
import { expandSet, fetchResponse, FakeMailboxes, searchUids, tokens, type MailboxChange } from './fake-mailbox.ts';
const SPECIAL_USE: Readonly<Record<string, string>> = { Sent: '\\Sent', Drafts: '\\Drafts', Trash: '\\Trash', Junk: '\\Junk' };

const CRLF = '\r\n';
const DOT = `${CRLF}.${CRLF}`;

export interface SmtpDelivery {
  readonly user: string | undefined;
  readonly from: string;
  readonly recipients: string[];
  readonly data: string;
}

export interface FakeSmtpOptions {
  /** user -> password accepted by AUTH. */
  readonly users?: Readonly<Record<string, string>>;
  /** Decides AUTH instead of `users` (for example app passwords that come and go in the fake mailcow). */
  readonly authenticate?: (user: string, password: string) => boolean;
  /** Reply for RCPT TO; undefined accepts. For example "450 4.7.1 greylisted". */
  readonly onRecipient?: (address: string) => string | undefined;
  /** The reply to send ("drop" closes the connection without any reply); undefined accepts the message. */
  readonly onData?: (delivery: SmtpDelivery) => string | undefined;
  /** Close the connection as soon as DATA is accepted, before any of the message arrives. */
  readonly dropAtData?: boolean;
  /** Advertise STARTTLS (it is never completed) so a client that insists on TLS can be tested against a server without it. */
  readonly advertiseStartTls?: boolean;
  /** Speak TLS from the first byte (like port 465) with this key and certificate. */
  readonly implicitTls?: { readonly key: string; readonly cert: string };
  /** Listen on this port instead of a free one. */
  readonly port?: number;
}

export interface FakeSmtp {
  readonly port: number;
  readonly deliveries: SmtpDelivery[];
  /** Every AUTH attempt as "user:accepted|rejected" (the password is never recorded). */
  readonly authAttempts: string[];
  close(): Promise<void>;
}

/** A small in-process SMTP submission server: just enough of RFC 5321 and AUTH PLAIN/LOGIN for the scheduled send tests and the dev stack. */
export async function startFakeSmtp(options: FakeSmtpOptions): Promise<FakeSmtp> {
  const deliveries: SmtpDelivery[] = [];
  const authAttempts: string[] = [];
  const sockets = new Set<Socket>();
  const connection = (socket: Socket): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    serve(socket, options, deliveries, authAttempts);
  };
  const server = options.implicitTls ? tls.createServer(options.implicitTls, connection) : net.createServer(connection);
  await listen(server, options.port);
  return {
    port: (server.address() as AddressInfo).port,
    deliveries,
    authAttempts,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function listen(server: Server, port = 0): Promise<void> {
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });
}

function serve(socket: Socket, options: FakeSmtpOptions, deliveries: SmtpDelivery[], authAttempts: string[]): void {
  const reply = (line: string): undefined => {
    socket.write(`${line}${CRLF}`);
    return undefined;
  };
  let buffer = '';
  let user: string | undefined;
  let from = '';
  let recipients: string[] = [];
  let mode: 'commands' | 'data' | 'auth-plain' | 'auth-login-user' | 'auth-login-pass' = 'commands';
  let loginUser = '';

  const check = (name: string, password: string): void => {
    const accepted = options.authenticate ? options.authenticate(name, password) : options.users?.[name] === password && password !== '';
    authAttempts.push(`${name}:${accepted ? 'accepted' : 'rejected'}`);
    if (accepted) {
      user = name;
      reply('235 2.7.0 Authentication successful');
    } else {
      reply('535 5.7.8 Error: authentication failed');
    }
  };

  const command = (line: string): void => {
    const upper = line.toUpperCase();
    if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
      socket.write([`250-fake.example.test`, ...(options.advertiseStartTls ? ['250-STARTTLS'] : []), '250-AUTH PLAIN LOGIN', '250-8BITMIME', '250 SIZE 40000000', ''].join(CRLF));
    } else if (upper.startsWith('AUTH PLAIN')) {
      const initial = line.slice('AUTH PLAIN'.length).trim();
      if (initial === '') {
        mode = 'auth-plain';
        reply('334 ');
      } else {
        plain(initial);
      }
    } else if (upper.startsWith('AUTH LOGIN')) {
      mode = 'auth-login-user';
      reply('334 VXNlcm5hbWU6');
    } else if (upper.startsWith('MAIL FROM:')) {
      if (user === undefined) { reply('530 5.7.0 Authentication required'); return; }
      from = /<([^>]*)>/.exec(line)?.[1] ?? '';
      recipients = [];
      reply('250 2.1.0 Ok');
    } else if (upper.startsWith('RCPT TO:')) {
      const address = /<([^>]*)>/.exec(line)?.[1] ?? '';
      const answer = options.onRecipient?.(address);
      if (answer === undefined) recipients.push(address);
      reply(answer ?? '250 2.1.5 Ok');
    } else if (upper === 'DATA') {
      reply('354 End data with <CR><LF>.<CR><LF>');
      mode = 'data';
      if (options.dropAtData) socket.destroy();
    } else if (upper === 'RSET' || upper === 'NOOP') {
      reply('250 2.0.0 Ok');
    } else if (upper === 'QUIT') {
      reply('221 2.0.0 Bye');
      socket.end();
    } else {
      reply('502 5.5.2 Error: command not recognized');
    }
  };

  const plain = (encoded: string): void => {
    const [, name = '', password = ''] = Buffer.from(encoded, 'base64').toString('utf8').split('\u0000');
    check(name, password);
  };

  const consume = (): void => {
    for (;;) {
      if (mode === 'data') {
        const end = buffer.indexOf(DOT);
        if (end === -1) return;
        const data = buffer.slice(0, end).replace(/^\.\./gm, '.');
        buffer = buffer.slice(end + DOT.length);
        mode = 'commands';
        const delivery: SmtpDelivery = { user, from, recipients, data };
        const answer = options.onData?.(delivery);
        if (answer === 'drop') return void socket.destroy();
        if (answer === undefined) deliveries.push(delivery);
        reply(answer ?? '250 2.0.0 Ok: queued as FAKE1');
        continue;
      }
      const lineEnd = buffer.indexOf(CRLF);
      if (lineEnd === -1) return;
      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + CRLF.length);
      if (mode === 'auth-plain') {
        mode = 'commands';
        plain(line);
      } else if (mode === 'auth-login-user') {
        loginUser = Buffer.from(line, 'base64').toString('utf8');
        mode = 'auth-login-pass';
        reply('334 UGFzc3dvcmQ6');
      } else if (mode === 'auth-login-pass') {
        mode = 'commands';
        check(loginUser, Buffer.from(line, 'base64').toString('utf8'));
      } else {
        command(line);
      }
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('latin1');
    consume();
  });
  reply('220 fake.example.test ESMTP ready');
}

export interface ImapAppend {
  readonly user: string;
  readonly folder: string;
  readonly flags: string;
  readonly raw: string;
}

export interface FakeImapOptions {
  /** user -> password accepted by LOGIN and AUTHENTICATE PLAIN. */
  readonly users?: Readonly<Record<string, string>>;
  /** Decides LOGIN and AUTHENTICATE instead of `users`. */
  readonly authenticate?: (user: string, password: string) => boolean;
  /** Folders that exist; APPEND to any other folder answers NO [TRYCREATE]. */
  readonly folders: readonly string[];
  /** Close the connection when APPEND starts, so the copy is never filed. */
  readonly dropAtAppend?: boolean;
  /** Close the connection when a command line matches (for example `(line) => line.includes('MOVE')`), before it is answered. */
  readonly dropAtCommand?: (line: string) => boolean;
  /** Listen on this port instead of a free one. */
  readonly port?: number;
  /** Speak TLS from the first byte (like port 993) with this key and certificate. */
  readonly implicitTls?: { readonly key: string; readonly cert: string };
  /** Advertise CONDSTORE (RFC 7162): SELECT reports HIGHESTMODSEQ and STATUS answers it. */
  readonly condstore?: boolean;
  /** The attributes LIST reports per folder (for example `{ '[Gmail]/All Mail': '\\All' }`), instead of the ones the built-in names get. */
  readonly folderFlags?: Readonly<Record<string, string>>;
}

export interface FakeImap {
  readonly port: number;
  readonly appends: ImapAppend[];
  /** The folders and messages the server holds: seed them, inspect them. */
  readonly mailboxes: FakeMailboxes;
  /** Every login attempt as "user:accepted|rejected". */
  readonly authAttempts: string[];
  /** Files a message in a folder (as mail arriving would) and returns its uid; connections idling on that folder are told. */
  deliver(folder: string, raw: string, flags?: readonly string[]): number;
  /** How many connections are in IDLE right now. */
  idling(): number;
  /** How many sockets are open right now. */
  connections(): number;
  /** Destroys the sockets of the connections that are idling, as a router or a crash would. */
  dropIdlers(): void;
  close(): Promise<void>;
}

/** A small in-process IMAP server: enough of RFC 3501 (login, folder list, APPEND) for imapflow to file a Sent copy. */
export async function startFakeImap(options: FakeImapOptions): Promise<FakeImap> {
  const appends: ImapAppend[] = [];
  const authAttempts: string[] = [];
  const mailboxes = new FakeMailboxes(options.folders);
  const sockets = new Set<Socket>();
  const idlers = new Set<Socket>();
  const connection = (socket: Socket): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    serveImap(socket, options, mailboxes, appends, authAttempts, idlers);
  };
  const server = options.implicitTls ? tls.createServer(options.implicitTls, connection) : net.createServer(connection);
  await listen(server, options.port);
  return {
    port: (server.address() as AddressInfo).port,
    appends,
    mailboxes,
    authAttempts,
    deliver: (folder, raw, flags = []) => mailboxes.add(folder, raw, { flags }),
    idling: () => idlers.size,
    connections: () => sockets.size,
    dropIdlers: () => {
      for (const socket of idlers) socket.destroy();
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function serveImap(socket: Socket, options: FakeImapOptions, mailboxes: FakeMailboxes, appends: ImapAppend[], authAttempts: string[], idlers: Set<Socket>): void {
  const say = (line: string): undefined => {
    socket.write(`${line}${CRLF}`);
    return undefined;
  };
  const capabilities = `IMAP4rev1 AUTH=PLAIN LITERAL+ UIDPLUS MOVE IDLE${options.condstore ? ' CONDSTORE' : ''}`;
  let selected: string | undefined;
  let user: string | undefined;
  let buffer = Buffer.alloc(0);
  let pending: { tag: string; folder: string; flags: string; size: number } | undefined;
  let idleTag: string | undefined;
  let queued: string[] = [];
  let flushing: NodeJS.Immediate | undefined;
  let authTag: string | undefined;
  const plainLogin = (tag: string, encoded: string): void => {
    const [, name = '', password = ''] = Buffer.from(encoded, 'base64').toString('utf8').split('\u0000');
    login(tag, name, password);
  };

  const unquote = (text: string): string => text.replace(/^"|"$/g, '').replace(/\\(["\\])/g, '$1');
  const login = (tag: string, name: string, password: string): void => {
    const accepted = options.authenticate ? options.authenticate(name, password) : options.users?.[name] === password && password !== '';
    authAttempts.push(`${name}:${accepted ? 'accepted' : 'rejected'}`);
    if (accepted) {
      user = name;
      say(`${tag} OK [CAPABILITY ${capabilities}] Logged in`);
    } else {
      say(`${tag} NO [AUTHENTICATIONFAILED] Authentication failed.`);
    }
  };

  /** UID SEARCH, FETCH, STORE, COPY, MOVE and EXPUNGE on the selected folder. */
  const uidCommand = (tag: string, rest: string): void => {
    if (selected === undefined) { say(`${tag} NO No mailbox selected`); return; }
    const folder = selected;
    const messages = mailboxes.messages(folder);
    const space = rest.indexOf(' ');
    const sub = (space === -1 ? rest : rest.slice(0, space)).toUpperCase();
    const args = space === -1 ? '' : rest.slice(space + 1);
    const uids = messages.map((message) => message.uid);
    switch (sub) {
      case 'SEARCH': {
        say(`* SEARCH${searchUids(messages, args).map((found) => ` ${found}`).join('')}`);
        say(`${tag} OK Search completed`); return;
      }
      case 'FETCH': {
        const split = args.indexOf(' ');
        const wanted = expandSet(args.slice(0, split), uids);
        messages.forEach((message, index) => {
          if (wanted.includes(message.uid)) say(fetchResponse(message, index + 1, args.slice(split + 1)));
        });
        say(`${tag} OK Fetch completed`); return;
      }
      case 'STORE': {
        const match = /^(\S+) ([+-]?)FLAGS(\.SILENT)? \(?([^)]*)\)?$/i.exec(args);
        if (!match) { say(`${tag} BAD Invalid STORE`); return; }
        const flags = (match[4] ?? '').split(' ').filter(Boolean);
        const wanted = expandSet(match[1] ?? '', uids);
        messages.forEach((message, index) => {
          if (!wanted.includes(message.uid)) return;
          let next = flags;
          if (match[2] === '-') next = [...message.flags].filter((flag) => !flags.includes(flag));
          else if (match[2] === '+') next = [...new Set([...message.flags, ...flags])];
          mailboxes.setFlags(folder, message.uid, next);
          if (match[3] === undefined) say(`* ${index + 1} FETCH (UID ${message.uid} FLAGS (${[...message.flags].join(' ')}))`);
        });
        say(`${tag} OK Store completed`); return;
      }
      case 'COPY':
      case 'MOVE': {
        const [set = '', target = ''] = tokens(args);
        const wanted = expandSet(set, uids);
        const sequences = messages.flatMap((message, index) => (wanted.includes(message.uid) ? [index + 1] : [])).reverse();
        const moved = mailboxes.transfer(selected, target, wanted, sub === 'MOVE');
        if (!moved) { say(`${tag} NO [TRYCREATE] Mailbox does not exist`); return; }
        const code = `[COPYUID ${mailboxes.info(target).uidValidity} ${moved.map(([from]) => from).join(',')} ${moved.map(([, to]) => to).join(',')}]`;
        if (sub === 'MOVE') {
          say(`* OK ${code} Moved UIDs.`);
          for (const sequence of sequences) say(`* ${sequence} EXPUNGE`);
          say(`${tag} OK Move completed`); return;
        }
        say(`${tag} OK ${code} Copy completed`); return;
      }
      case 'EXPUNGE': {
        for (const sequence of mailboxes.expunge(selected, expandSet(args, uids))) say(`* ${sequence} EXPUNGE`);
        say(`${tag} OK Expunge completed`); return;
      }
      default:
        say(`${tag} BAD Unknown UID command`);
    }
  };

  const run = (tag: string, name: string, rest: string): void => {
    switch (name) {
      case 'CAPABILITY':
        say(`* CAPABILITY ${capabilities}`);
        { say(`${tag} OK Capability completed`); return; }
      case 'ID':
        say('* ID ("name" "fake")');
        { say(`${tag} OK ID completed`); return; }
      case 'LOGIN': {
        const [name1 = '', password = ''] = [...rest.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((match) => unquote(match[0]));
        login(tag, name1, password); return;
      }
      case 'AUTHENTICATE': {
        const encoded = rest.split(' ')[1];
        if (encoded === undefined) {
          authTag = tag;
          say('+ '); return;
        }
        plainLogin(tag, encoded); return;
      }
      case 'ENABLE':
        say('* ENABLED');
        { say(`${tag} OK Enabled`); return; }
      case 'NAMESPACE':
        say('* NAMESPACE (("" "/")) NIL NIL');
        { say(`${tag} OK Namespace completed`); return; }
      case 'LIST':
      case 'LSUB':
      case 'XLIST':
        if (rest === '"" ""') say(`* ${name} (\\Noselect) "/" ""`);
        else for (const folder of mailboxes.names()) say(`* ${name} (${options.folderFlags?.[folder] ?? SPECIAL_USE[folder] ?? ''}) "/" "${folder}"`);
        { say(`${tag} OK List completed`); return; }
      case 'STATUS': {
        const [folder = '', group = ''] = tokens(rest);
        if (!mailboxes.has(folder)) { say(`${tag} NO [NONEXISTENT] Mailbox does not exist`); return; }
        const info = mailboxes.info(folder);
        const values: Record<string, number | undefined> = {
          MESSAGES: info.exists,
          UIDNEXT: info.nextUid,
          UIDVALIDITY: info.uidValidity,
          UNSEEN: mailboxes.messages(folder).filter((message) => !message.flags.has('\\Seen')).length,
          HIGHESTMODSEQ: options.condstore ? info.highestModseq : undefined,
        };
        const answers = group.replace(/^\(|\)$/g, '').split(' ').map((item) => item.toUpperCase()).flatMap((item) => {
          const value = values[item];
          return value === undefined ? [] : [`${item} ${value}`];
        });
        say(`* STATUS "${folder}" (${answers.join(' ')})`);
        say(`${tag} OK Status completed`); return;
      }
      case 'SELECT':
      case 'EXAMINE': {
        const folder = tokens(rest)[0] ?? '';
        if (!mailboxes.has(folder)) { say(`${tag} NO [NONEXISTENT] Mailbox does not exist`); return; }
        selected = folder;
        const info = mailboxes.info(folder);
        say(`* ${info.exists} EXISTS`);
        say('* 0 RECENT');
        say('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)');
        say('* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] Flags permitted');
        say(`* OK [UIDVALIDITY ${info.uidValidity}] UIDs valid`);
        say(`* OK [UIDNEXT ${info.nextUid}] Predicted next UID`);
        if (options.condstore) say(`* OK [HIGHESTMODSEQ ${info.highestModseq}] Highest`);
        say(`${tag} OK [${name === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] ${name} completed`); return;
      }
      case 'IDLE':
        idleTag = tag;
        idlers.add(socket);
        say('+ idling'); return;
      case 'CLOSE':
      case 'UNSELECT':
        selected = undefined;
        { say(`${tag} OK ${name} completed`); return; }
      case 'CREATE':
        mailboxes.create(tokens(rest)[0] ?? '');
        { say(`${tag} OK Create completed`); return; }
      case 'EXPUNGE':
        if (selected === undefined) { say(`${tag} NO No mailbox selected`); return; }
        for (const sequence of mailboxes.expunge(selected)) say(`* ${sequence} EXPUNGE`);
        { say(`${tag} OK Expunge completed`); return; }
      case 'UID':
        uidCommand(tag, rest); return;
      case 'NOOP':
        { say(`${tag} OK Noop completed`); return; }
      case 'LOGOUT':
        say('* BYE Logging out');
        say(`${tag} OK Logout completed`);
        return void socket.end();
      default:
        { say(`${tag} BAD Unknown command`); return; }
    }
  };

  const beginAppend = (tag: string, rest: string): undefined => {
    const literal = /\{(\d+)(\+?)\}$/.exec(rest);
    if (!literal) { say(`${tag} BAD Invalid APPEND`); return; }
    // The mailbox is the first token: quoted (with backslash escapes) or bare. Flags are the first parenthesised list after it.
    const head = rest.slice(0, literal.index).trim();
    let end = head.indexOf(' ');
    if (head.startsWith('"')) {
      end = 1;
      while (end < head.length && head[end] !== '"') end += head[end] === '\\' ? 2 : 1;
      end += 1;
    }
    const folder = unquote(end === -1 ? head : head.slice(0, end));
    const after = end === -1 ? '' : head.slice(end);
    const flags = after.includes('(') ? after.slice(after.indexOf('(') + 1, after.indexOf(')')) : '';
    if (user === undefined) { say(`${tag} NO Not authenticated`); return; }
    if (options.dropAtAppend) return void socket.destroy();
    if (!mailboxes.has(folder)) { say(`${tag} NO [TRYCREATE] Mailbox does not exist`); return; }
    pending = { tag, folder, flags, size: Number(literal[1]) };
    if (literal[2] !== '+') say('+ Ready for literal data');
    return undefined;
  };

  const consume = (): void => {
    for (;;) {
      if (pending) {
        if (buffer.length < pending.size + CRLF.length) return;
        const raw = buffer.subarray(0, pending.size).toString('latin1');
        appends.push({ user: user ?? '', folder: pending.folder, flags: pending.flags, raw });
        const filed = mailboxes.add(pending.folder, raw, { flags: pending.flags.split(' ').filter(Boolean) });
        buffer = buffer.subarray(pending.size + CRLF.length);
        say(`${pending.tag} OK [APPENDUID ${mailboxes.info(pending.folder).uidValidity} ${filed}] Append completed`);
        pending = undefined;
        continue;
      }
      const end = buffer.indexOf(CRLF);
      if (end === -1) return;
      const line = buffer.subarray(0, end).toString('latin1');
      buffer = buffer.subarray(end + CRLF.length);
      if (authTag !== undefined) {
        const tag = authTag;
        authTag = undefined;
        plainLogin(tag, line);
        continue;
      }
      if (idleTag !== undefined) {
        if (line.toUpperCase() === 'DONE') {
          const done = idleTag;
          flush();
          idleTag = undefined;
          idlers.delete(socket);
          say(`${done} OK Idle terminated`);
        }
        continue;
      }
      const [tag = '', command = '', ...restParts] = line.split(' ');
      const rest = restParts.join(' ');
      if (options.dropAtCommand?.(line)) return void socket.destroy();
      if (command.toUpperCase() === 'APPEND') beginAppend(tag, rest);
      else run(tag, command.toUpperCase(), rest);
    }
  };

  /** What an idling server pushes: changes of the selected folder, with several arrivals in one tick told as one EXISTS. */
  const flush = (): void => {
    clearImmediate(flushing);
    flushing = undefined;
    const lines = queued;
    queued = [];
    if (!socket.destroyed) for (const line of lines) say(line);
  };
  const announce = (event: MailboxChange): void => {
    if (idleTag === undefined || event.folder !== selected) return;
    if (event.kind === 'exists') {
      queued = queued.filter((line) => !line.endsWith(' EXISTS'));
      queued.push(`* ${event.exists} EXISTS`);
    } else if (event.kind === 'flags') {
      queued.push(`* ${event.sequence} FETCH (UID ${event.uid} FLAGS (${event.flags.join(' ')}))`);
    } else {
      queued.push(`* ${event.sequence} EXPUNGE`);
    }
    flushing ??= setImmediate(flush);
  };
  const stopListening = mailboxes.onChange(announce);
  socket.on('close', () => {
    stopListening();
    idlers.delete(socket);
    clearImmediate(flushing);
  });
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
    consume();
  });
  say(`* OK [CAPABILITY ${capabilities}] fake IMAP ready`);
}
