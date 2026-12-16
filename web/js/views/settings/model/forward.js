/**
 * Forward and Notification (UIxPreferences.wox mailForwardTab / mailNotificationTab, Preferences.service.js,
 * PreferencesController.js validateForwardAddress and UIxPreferences.m doForwardsMatchTheConstraints).
 */
import { flag, isEmail, splitAddresses, truthy, uniqueAddresses } from './util.js';

/**
 * Forward constraints (SOGoForwardConstraints): 0 none, 1 only internal domains, 2 only external domains
 * (optionally limited to the listed ones), 3 internal domains plus the listed ones.
 * @returns {string|null} a message when the address is not allowed
 */
export function validateForwardAddress(address, { defaultEmailAddresses, forwardConstraints, forwardConstraintsDomains }) {
  if (!(forwardConstraints > 0)) return null;
  const domainOf = (value) => (value.split('@')[1] ?? '').toLowerCase();
  const internal = defaultEmailAddresses.map(domainOf).filter(Boolean);
  const domain = domainOf(address);
  const listed = forwardConstraintsDomains.map((item) => item.toLowerCase());
  if (!internal.includes(domain) && forwardConstraints === 1) return 'You are not allowed to forward your messages to an external email address.';
  if (internal.includes(domain) && forwardConstraints === 2) return 'You are not allowed to forward your messages to an internal email address.';
  if (forwardConstraints === 2 && listed.length > 0 && !listed.includes(domain)) return `You are not allowed to forward your messages to this domain: ${domain}`;
  if (forwardConstraints === 3 && !internal.includes(domain) && listed.length > 0 && !listed.includes(domain)) {
    return `You are not allowed to forward your messages to this domain: ${domain}`;
  }
  return null;
}

/** Plain-language summary of the active constraint, shown above the address list. */
export function describeForwardConstraint({ forwardConstraints, forwardConstraintsDomains }) {
  const domains = forwardConstraintsDomains.join(', ');
  if (forwardConstraints === 1) return 'The mail server only lets you forward to your own domains.';
  if (forwardConstraints === 2) return domains ? `The mail server only lets you forward to these external domains: ${domains}.` : 'The mail server only lets you forward to external domains.';
  if (forwardConstraints === 3) return domains ? `The mail server lets you forward to your own domains and to: ${domains}.` : 'The mail server lets you forward to your own domains.';
  return '';
}

export function buildForwardModel(defaults) {
  const forward = defaults.Forward ?? {};
  return {
    enabled: truthy(forward.enabled),
    addresses: splitAddresses(forward.forwardAddress),
    alwaysSend: truthy(forward.alwaysSend),
    keepCopy: truthy(forward.keepCopy),
  };
}

export function applyForward(defaults, model) {
  defaults.Forward = {
    ...(defaults.Forward ?? {}),
    enabled: flag(model.enabled),
    forwardAddress: uniqueAddresses(model.addresses),
    alwaysSend: flag(model.alwaysSend),
    keepCopy: flag(model.keepCopy),
  };
}

export function validateForward(model, constraints) {
  const errors = {};
  if (model.enabled) {
    if (model.addresses.length === 0) errors.addresses = 'Add at least one address.';
    const bad = model.addresses.find((address) => !isEmail(address));
    if (bad) errors.addresses = `${bad} is not a valid email address.`;
    else {
      for (const address of model.addresses) {
        const message = validateForwardAddress(address, constraints);
        if (message) {
          errors.addresses = message;
          break;
        }
      }
    }
  }
  return errors;
}

/** Text SOGo puts in an empty notification message (English Localizable.strings "Notification Message"). */
function defaultNotificationMessage(address) {
  return `Notification of new message on ${address}`;
}

export function buildNotificationModel(defaults, defaultEmailAddresses) {
  const notification = defaults.Notification ?? {};
  const message = typeof notification.notificationMessage === 'string' ? notification.notificationMessage : '';
  return {
    enabled: truthy(notification.enabled),
    addresses: splitAddresses(notification.notificationAddress),
    message: message.trim() === '' ? defaultNotificationMessage(defaultEmailAddresses[0] ?? '') : message,
  };
}

export function applyNotification(defaults, model) {
  defaults.Notification = {
    ...(defaults.Notification ?? {}),
    enabled: flag(model.enabled),
    notificationAddress: uniqueAddresses(model.addresses),
    notificationMessage: model.message,
  };
}

export function validateNotification(model) {
  const errors = {};
  if (model.enabled) {
    if (model.addresses.length === 0) errors.addresses = 'Add at least one address.';
    const bad = model.addresses.find((address) => !isEmail(address));
    if (bad) errors.addresses = `${bad} is not a valid email address.`;
    if (model.message.trim() === '') errors.message = 'Enter the notification message.';
  }
  return errors;
}
