/** Forward (defaults.Forward) and Notification (defaults.Notification). Both are Sieve based. */
import { html } from '../../../core/dom.js';
import { controls, notice } from '../controls.js';
import {
  applyForward, applyNotification, buildForwardModel, buildNotificationModel, describeForwardConstraint, validateForward, validateNotification,
} from '../model/forward.js';
import { externalSieveNotice, takeOverSieveAction } from './filters.js';

/** @param {{store: object}} env */
export function createForward(env) {
  const { info } = env.store;
  const build = () => buildForwardModel(env.store.prefs.defaults);
  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate: () => validateForward(section.model, info),
    apply: (defaults) => applyForward(defaults, section.model),
    actions: { takeOverSieve: takeOverSieveAction(env) },
    render() {
      const c = controls(section.model);
      const constraint = describeForwardConstraint(info);
      return html`
        ${externalSieveNotice(env)}
        ${c.toggle('enabled', { label: 'Forward incoming messages', description: 'Send a copy of every new message to other addresses.' })}
        <div class="indented" data-show="enabled">
          ${constraint ? notice('info', html`<span>${constraint}</span>`) : ''}
          ${c.chips('addresses', { label: 'Forward to these addresses', placeholder: 'Enter an email' })}
          ${c.toggle('alwaysSend', { label: 'Always forward', description: 'Incoming messages are forwarded prior to applying your filters.' })}
          ${c.toggle('keepCopy', { label: 'Keep a copy', description: 'Also leave the message in your inbox.' })}
        </div>`;
    },
  };
  return section;
}

/** @param {{store: object}} env */
export function createNotification(env) {
  const { info } = env.store;
  const build = () => buildNotificationModel(env.store.prefs.defaults, info.defaultEmailAddresses);
  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate: () => validateNotification(section.model),
    apply: (defaults) => applyNotification(defaults, section.model),
    actions: { takeOverSieve: takeOverSieveAction(env) },
    render() {
      const c = controls(section.model);
      return html`
        ${externalSieveNotice(env)}
        ${c.toggle('enabled', { label: 'Notify incoming messages', description: 'Send a short email to another address whenever a new message arrives.' })}
        <div class="indented" data-show="enabled">
          ${c.chips('addresses', { label: 'Send notifications to', placeholder: 'Enter an email' })}
          ${c.textarea('message', { label: 'Notification message', rows: 3 })}
        </div>`;
    },
  };
  return section;
}
