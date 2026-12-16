/** Calendar area entry point: #/calendar/<month|week|day|agenda|tasks>/<YYYYMMDD>. */
import { createController } from './controller.js';

let active = null;

/**
 * @param {HTMLElement} container
 * @param {object} ctx router context
 * @returns {Promise<() => void>} cleanup
 */
export async function mount(container, ctx) {
  const controller = createController(container, ctx);
  active = controller;
  await controller.start();
  return () => {
    controller.destroy();
    if (active === controller) active = null;
  };
}

/** Called when only the hash changed. */
export function update(ctx) {
  active?.applyRoute(ctx.route);
}
