import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { startRouter } from '../../web/js/core/router.js';

/** Lets every promise that is ready run to its end. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('startRouter', () => {
  let listeners;
  let container;
  let log;
  const savedWindow = globalThis.window;

  const go = (hash) => {
    globalThis.window.location.hash = hash;
    for (const listener of listeners) listener();
  };

  /** An area whose mount waits for `gate` (when given) and then writes its name into the container. */
  const area = (name, { gate, update = false } = {}) => {
    const module = {
      async mount(target) {
        log.push(`${name} mount starts`);
        await gate?.promise;
        target.content = name;
        log.push(`${name} mounted`);
        return () => log.push(`${name} cleanup`);
      },
    };
    if (update) module.update = () => log.push(`${name} update`);
    return () => Promise.resolve(module);
  };

  const gateway = () => {
    const gate = {};
    gate.promise = new Promise((resolve) => {
      gate.open = resolve;
    });
    return gate;
  };

  beforeEach(() => {
    listeners = [];
    log = [];
    container = { content: '', replaceChildren() { this.content = ''; } };
    globalThis.window = { location: { hash: '#/mail/INBOX' }, addEventListener: (type, listener) => listeners.push(listener) };
  });
  afterEach(() => {
    globalThis.window = savedWindow;
  });

  const start = (areas) => startRouter({ areas, container, getContext: () => ({}), onError: (error) => log.push(`error ${error.message}`) });

  it('mounts the area of the hash and only updates it when the route changes inside the area', async () => {
    await start({ mail: area('mail', { update: true }) });
    assert.equal(container.content, 'mail');
    go('#/mail/Sent');
    await settle();
    assert.deepEqual(log, ['mail mount starts', 'mail mounted', 'mail update']);
  });

  it('a slow mount that was left behind never draws over the view that replaced it', async () => {
    const gate = gateway();
    await start({ mail: area('mail', { update: true }), settings: area('settings', { gate }) });
    go('#/settings/display');
    await settle();
    // Back to mail while the settings are still loading: mail waits, then mounts afresh instead of updating the view that was cleaned up.
    go('#/mail/INBOX');
    await settle();
    assert.equal(container.content, '', 'nothing is drawn while the mount that was left is still running');
    gate.open();
    await settle();
    assert.equal(container.content, 'mail');
    assert.deepEqual(log, ['mail mount starts', 'mail mounted', 'mail cleanup', 'settings mount starts', 'settings mounted', 'settings cleanup', 'mail mount starts', 'mail mounted']);
  });

  it('of several routes asked for during a slow mount only the last is shown', async () => {
    const gate = gateway();
    await start({ mail: area('mail'), settings: area('settings', { gate }), calendar: area('calendar'), contacts: area('contacts') });
    go('#/settings');
    await settle();
    go('#/calendar');
    go('#/contacts');
    gate.open();
    await settle();
    assert.equal(container.content, 'contacts');
    assert.ok(!log.includes('calendar mount starts'));
    assert.deepEqual(log.slice(-3), ['settings cleanup', 'contacts mount starts', 'contacts mounted']);
  });

  it('a mount that fails is reported and the next route still shows', async () => {
    const failing = () => Promise.resolve({ mount: () => Promise.reject(new Error('no settings')) });
    await start({ mail: area('mail'), settings: failing });
    go('#/settings');
    await settle();
    assert.ok(log.includes('error no settings'));
    go('#/mail/INBOX');
    await settle();
    assert.equal(container.content, 'mail');
  });
});
