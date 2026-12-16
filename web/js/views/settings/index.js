/**
 * Settings area (#/settings/<section>). Loads SOGo's preferences and the server's feature flags once, then shows one
 * section at a time. Sections with a Save button keep their unsaved edits while you move between sections and, as long
 * as the stored preferences have not changed, when you return to Settings later.
 */
import { flushAstralSettings } from '../../core/astral-settings.js';
import { html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { getPreferences, savePreferences } from '../../core/prefs.js';
import { showEmpty, showError, showLoading, toast } from '../../core/ui.js';
import { mountSection } from './host.js';
import { buildSavePayload, describeSaveError, saveBase, TOTP_REJECTED_STATUS } from './model/save.js';
import { DEFAULT_SECTION, findSection, GROUPS } from './sections.js';
import { loadStore } from './store.js';

/** Unsaved edits that survive leaving the settings area: {signature, drafts: Map(id -> {model, baseline})}. */
let retained = null;
/** The controller of the mounted settings area, used by update() when only the hash changes. */
let controller = null;

function signatureOf(prefs) {
  return JSON.stringify([prefs.defaults, prefs.settings]);
}

function navMarkup(info) {
  return GROUPS.map((group) => {
    const links = group.sections.filter((section) => section.available(info) || section.unavailable !== undefined);
    return html`<div class="settings-nav-group"><span class="nav-label">${group.label}</span>
      ${links.map((section) => html`<a class="settings-nav-link" href="#/settings/${section.id}" data-section-link="${section.id}"><span data-icon="${section.icon}"></span><span class="settings-nav-text">${section.title}</span><span class="dirty-dot" data-dirty-dot hidden title="Unsaved changes"></span></a>`)}
    </div>`;
  });
}

/**
 * @param {HTMLElement} container
 * @param {object} ctx
 */
export async function mount(container, ctx) {
  ctx.shell.setTitle('Settings');
  showLoading(container, 'Loading your settings');
  let store;
  try {
    store = await loadStore();
  } catch (error) {
    showError(container, error, () => {
      void mount(container, ctx);
    });
    return undefined;
  }

  render(
    container,
    html`<div class="page-heading"><div><div class="heading-title"><h1>Settings</h1></div><p>Preferences for this account</p></div></div>
      <div class="settings-shell">
        <nav class="settings-nav surface-card" aria-label="Settings sections">${navMarkup(store.info)}</nav>
        <section class="surface-card settings-card settings-panel" id="settingsPanel" tabindex="-1" aria-live="polite"></section>
      </div>`,
  );
  iconize(container);
  const panel = container.querySelector('#settingsPanel');
  const env = { ctx, store };
  const metas = new Map();
  const dirty = new Set();
  let active = null;
  let cleanupStatic = null;
  let current = null;
  const sameStore = retained !== null && retained.signature === signatureOf(store.prefs);

  const paintNav = () => {
    for (const link of container.querySelectorAll('[data-section-link]')) {
      const id = link.dataset.sectionLink;
      const isActive = id === active;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
      link.querySelector('[data-dirty-dot]').hidden = !dirty.has(id);
    }
    const nav = container.querySelector('.settings-nav');
    const activeLink = nav?.querySelector('.active');
    if (nav && activeLink && nav.scrollWidth > nav.clientWidth) nav.scrollLeft += activeLink.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - activeLink.offsetWidth) / 2;
  };

  const guard = (event) => {
    if (dirty.size === 0) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', guard);

  const metaFor = (definition) => {
    let meta = metas.get(definition.id);
    if (!meta) {
      const section = definition.create(env);
      meta = { section, baseline: JSON.stringify(section.model), definition };
      const saved = sameStore ? retained.drafts.get(definition.id) : undefined;
      if (saved) {
        section.model = JSON.parse(saved.model);
        meta.baseline = saved.baseline;
      }
      metas.set(definition.id, meta);
    }
    return meta;
  };
  // Edits kept from an earlier visit stay marked, kept and asked about before the page is left, also when their section is not opened again.
  if (sameStore) {
    for (const id of retained.drafts.keys()) {
      const definition = findSection(id);
      if (definition?.create && definition.available(store.info)) {
        metaFor(definition);
        dirty.add(id);
      }
    }
  }

  const save = async (section, host, definition) => {
    const external = store.info.features.mail ? store.sieveExternal : undefined;
    // A choice that applies at once and is still waiting to be saved goes first, so this save starts from settings that hold it.
    await flushAstralSettings();
    const payload = buildSavePayload(saveBase(store.prefs, getPreferences()), (defaults, settings) => section.apply(defaults, settings), { hasActiveExternalSieveScripts: external });
    try {
      store.prefs = await savePreferences(payload);
    } catch (error) {
      if (error?.status === TOTP_REJECTED_STATUS && section.setServerError) {
        section.setServerError('totpVerificationCode', 'That verification code is not valid. Check the code in your app and try again.');
        host.showErrors();
      }
      throw new Error(describeSaveError(error), { cause: error });
    }
    section.saved?.();
    await section.afterSave?.();
    await store.refreshSieve();
    for (const id of [...metas.keys()]) {
      if (id !== definition.id && !dirty.has(id)) metas.delete(id);
    }
    if (section.afterSave) {
      // server labels may have changed (language): build this section again from the fresh page
      metas.delete(definition.id);
      dirty.delete(definition.id);
      show(definition.id);
    } else {
      section.reset();
      host.rerender();
      host.commit();
      metas.get(definition.id).baseline = host.getBaseline();
    }
    toast('Settings saved.');
  };

  const closeCurrent = () => {
    if (current) {
      const meta = metas.get(active);
      if (meta) meta.baseline = current.getBaseline();
      current.destroy();
      current = null;
    }
    cleanupStatic?.();
    cleanupStatic = null;
  };

  const show = (id) => {
    closeCurrent();
    const definition = findSection(id) ?? findSection(DEFAULT_SECTION);
    active = definition.id;
    panel.classList.remove('is-editing');
    if (!definition.available(store.info)) {
      render(panel, html`<div class="settings-card-header"><span class="settings-icon"><span data-icon="${definition.icon}"></span></span><div><h2>${definition.title}</h2><p>${definition.description}</p></div></div>`);
      const holder = document.createElement('div');
      panel.append(holder);
      if (store.info.loadFailed) showEmpty(holder, { icon: definition.icon, title: 'Could not load', text: 'The mail server did not return your settings. Reload the page to try again.' });
      else showEmpty(holder, { icon: definition.icon, title: 'Not available', text: definition.unavailable });
      iconize(panel);
    } else if (definition.mount) {
      render(panel, html`<div class="settings-card-header"><span class="settings-icon"><span data-icon="${definition.icon}"></span></span><div><h2>${definition.title}</h2><p>${definition.description}</p></div></div><div class="static-body"></div>`);
      iconize(panel);
      cleanupStatic = definition.mount(panel.querySelector('.static-body'), env);
    } else {
      const meta = metaFor(definition);
      current = mountSection(panel, meta.section, {
        title: definition.title,
        description: definition.description,
        icon: definition.icon,
        baseline: meta.baseline,
        save: (section, host) => save(section, host, definition),
        onDirty: (isDirty) => {
          if (isDirty) dirty.add(definition.id);
          else dirty.delete(definition.id);
          paintNav();
        },
      });
    }
    paintNav();
  };

  const route = (nextCtx) => nextCtx.route.path[0] ?? DEFAULT_SECTION;
  show(route(ctx));

  const stopNav = on(container, 'click', '[data-section-link]', () => {
    document.body.classList.remove('sidebar-open');
  });

  controller = { show, route };
  return () => {
    stopNav();
    window.removeEventListener('beforeunload', guard);
    closeCurrent();
    const drafts = new Map();
    for (const id of dirty) {
      const meta = metas.get(id);
      if (meta) drafts.set(id, { model: JSON.stringify(meta.section.model), baseline: meta.baseline });
    }
    retained = drafts.size > 0 ? { signature: signatureOf(store.prefs), drafts } : null;
    controller = null;
  };
}

/**
 * The hash changed inside Settings: show the requested section.
 * @param {object} ctx
 */
export function update(ctx) {
  controller?.show(controller.route(ctx));
}
