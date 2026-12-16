/**
 * Finds the renderer of a card type. A type is a file: `types/<type>.js` exports `{type, accent, icon, render}` and may
 * export `loaders(card, context)` for values that arrive after the first paint. Nothing lists the types, so adding one
 * is adding that file. The name is checked before it is used in a path; a module that is missing, fails to load or does
 * not have the right shape means the card is skipped.
 */

/** The accent names of the palette in css/email-cards.css (a test keeps the two in step). */
export const ACCENTS = ['blue', 'teal', 'amber', 'slate', 'violet', 'sky', 'indigo', 'orange', 'green', 'cyan', 'rose', 'brown'];

const TYPE_NAME = /^[a-z][a-z-]{0,31}$/;
const loaded = new Map();

function checked(type, module) {
  const ok = module && module.type === type && ACCENTS.includes(module.accent) && typeof module.icon === 'string' && module.icon !== '' && typeof module.render === 'function' && (module.loaders === undefined || typeof module.loaders === 'function');
  return ok ? module : null;
}

/** Resolves to the renderer module of `type`, or null when there is none. Modules are loaded once. */
export function loadRenderer(type) {
  if (typeof type !== 'string' || !TYPE_NAME.test(type)) return Promise.resolve(null);
  if (!loaded.has(type)) loaded.set(type, import(`./types/${type}.js`).then((module) => checked(type, module), () => null));
  return loaded.get(type);
}
