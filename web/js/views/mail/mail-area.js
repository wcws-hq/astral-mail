/** The #/mail/... area: resolves the route to a folder list, the Starred view or a full message. */
import { html } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { render } from '../../core/dom.js';
import { showError, showLoading } from '../../core/ui.js';
import { flattenTree } from './folders.js';
import { displayName } from './folders.js';
import { mountList } from './list.js';
import { mountMessage } from './message-view.js';
import { folderSegments, parseMailRoute } from './route.js';
import { mountReminders } from './reminders-view.js';
import { mountScheduled } from './scheduled-view.js';
import { ensureLoaded, folderNode, trees } from './store.js';

const NOT_FOUND = html`<div class="empty-state"><span class="empty-icon"><span data-icon="folder"></span></span><b>We could not find that folder</b><p>It may have been renamed or deleted.</p><p><a class="btn small" href="#/mail/INBOX">Go to the inbox</a></p></div>`;

/**
 * Creates the mail area controller.
 * @param {HTMLElement} container
 * @param {object} initialCtx
 * @returns {{update: (ctx: object) => Promise<void>, destroy: () => void}}
 */
export function createMailArea(container, initialCtx) {
  let current = { key: '', cleanup: () => undefined, update: () => undefined };
  let sequence = 0;

  const isFolder = (accountId, path) => flattenTree(trees().get(accountId) ?? [], true).some((node) => node.path === path);

  async function update(ctx) {
    sequence += 1;
    const mine = sequence;
    try {
      await ensureLoaded();
    } catch (error) {
      if (mine === sequence) showError(container, error, () => void update(ctx));
      return;
    }
    if (mine !== sequence) return;
    const target = parseMailRoute(ctx.route.path, isFolder);
    const key = target.kind === 'starred' || target.kind === 'scheduled' || target.kind === 'reminders' ? target.kind : `${target.kind}:${target.accountId}:${target.path}:${target.uid ?? ''}`;
    if (key === current.key) {
      current.update(ctx);
      return;
    }
    current.cleanup();
    container.replaceChildren();
    current = { key, cleanup: () => undefined, update: () => undefined };
    if (target.kind === 'unknown') {
      render(container, NOT_FOUND);
      iconize(container);
      return;
    }
    if (target.kind === 'starred') {
      ctx.shell.setTitle('Starred');
      current.cleanup = mountList(container, ctx, { kind: 'starred', accountId: '0' });
      return;
    }
    if (target.kind === 'scheduled' || target.kind === 'reminders') {
      const view = (target.kind === 'scheduled' ? mountScheduled : mountReminders)(container, ctx);
      current.cleanup = view.destroy;
      current.update = view.update;
      return;
    }
    const folder = folderNode(target.accountId, target.path);
    if (!folder) {
      render(container, NOT_FOUND);
      iconize(container);
      return;
    }
    if (target.kind === 'folder') {
      ctx.shell.setTitle(displayName(folder));
      current.cleanup = mountList(container, ctx, { kind: 'folder', folder });
      return;
    }
    showLoading(container, 'Opening message');
    container.replaceChildren();
    const view = mountMessage(container, {
      folder,
      uid: target.uid,
      mode: 'page',
      ctx,
      onChange: (change) => {
        if (change.type === 'removed') ctx.navigate(ctx.href('mail', ...folderSegments(folder.accountId, folder.path)));
      },
    });
    current.cleanup = () => view.destroy();
  }

  void update(initialCtx);
  return {
    update,
    destroy() {
      sequence += 1;
      current.cleanup();
    },
  };
}
