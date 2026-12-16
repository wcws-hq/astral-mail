/**
 * Mail area entry point (router contract): mount/update for #/mail/... and #/compose, plus mountSidebar() for the
 * folder tree that app.js fills once at boot.
 */
import { mountCompose } from './compose.js';
import { createMailArea } from './mail-area.js';

export { startNewMailAlerts } from './new-mail.js';
export { mountSidebar } from './sidebar.js';

let active = null;

async function mountFor(container, ctx) {
  if (ctx.route.area === 'compose') {
    const cleanup = await mountCompose(container, ctx);
    return { area: 'compose', hash: window.location.hash, cleanup, container };
  }
  const area = createMailArea(container, ctx);
  return { area: 'mail', controller: area, cleanup: () => area.destroy(), container };
}

/**
 * Mounts the mail or composer view.
 * @param {HTMLElement} container
 * @param {object} ctx
 * @returns {Promise<() => void>}
 */
export async function mount(container, ctx) {
  active = await mountFor(container, ctx);
  return () => {
    active?.cleanup();
    active = null;
  };
}

/** Called when only the route changed inside the same area. */
export async function update(ctx) {
  if (!active) return;
  if (active.area === 'mail') {
    await active.controller.update(ctx);
    return;
  }
  if (window.location.hash === active.hash) return;
  active.cleanup();
  active.container.replaceChildren();
  active = await mountFor(active.container, ctx);
}
