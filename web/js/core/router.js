/**
 * Hash router. The first segment of the hash selects an "area" (mail, calendar, ...); the area's
 * module reads the rest of the path from ctx.route. Area contract:
 *   export async function mount(container, ctx)  // returns an optional cleanup function
 *   export function update(ctx)                  // optional: called when only the route changed
 */

const DEFAULT_ROUTE = '/mail/INBOX';

/** Parses "#/mail/INBOX/12?x=1" into {area, path: ['INBOX','12'], query}. */
export function parseHash(hash = window.location.hash) {
  const text = hash.replace(/^#/, '') || DEFAULT_ROUTE;
  const [pathPart = '', queryPart = ''] = text.split('?');
  const segments = pathPart.split('/').filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
  const [area = 'mail', ...path] = segments;
  return { area, path, query: new URLSearchParams(queryPart) };
}

/** Builds a hash for navigate(): href('mail', 'INBOX', 12) => '#/mail/INBOX/12'. */
export function href(area, ...segments) {
  return `#/${[area, ...segments].map((segment) => encodeURIComponent(String(segment))).join('/')}`;
}

export function navigate(target) {
  window.location.hash = target.startsWith('#') ? target : `#${target}`;
}

/**
 * Starts routing. `areas` maps an area name to () => import(module). `onRoute(route)` runs before each mount
 * (used to update the sidebar and title); `onError(error, container)` renders failures.
 */
export function startRouter({ areas, container, getContext, onRoute, onError }) {
  let active = null;
  let sequence = 0;
  /** Settles when the mount under way has finished. The next route waits for it, so a slow mount never draws over the view that replaced it. */
  let mounting = null;

  const show = async () => {
    sequence += 1;
    const current = sequence;
    const route = parseHash();
    const load = areas[route.area];
    onRoute?.(route);
    if (!load) {
      navigate(DEFAULT_ROUTE);
      return;
    }
    const ctx = { ...getContext(), route };
    try {
      const module = await load();
      await mounting;
      if (current !== sequence) return;
      if (active && active.area === route.area && active.module === module && typeof module.update === 'function') {
        active.ctx = ctx;
        module.update(ctx);
        return;
      }
      active?.cleanup?.();
      active = null;
      container.replaceChildren();
      const mounted = Promise.resolve(module.mount(container, ctx));
      mounting = mounted.then(() => undefined, () => undefined);
      const cleanup = await mounted;
      if (current !== sequence) {
        cleanup?.();
        return;
      }
      active = { area: route.area, module, ctx, cleanup };
    } catch (error) {
      active = null;
      onError(error, container);
    }
  };

  window.addEventListener('hashchange', () => {
    void show();
  });
  return show();
}
