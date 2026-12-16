/**
 * "Write a rule in plain words" card for Settings > Filters. The sentence is read by the local grammar in
 * model/nl-rules-parser.js (no network), turned into a filter with what this account really has (folders from
 * GET Mail/0/viewAll, labels from the preferences, contacts from Contacts/allContactSearch), and always shown in a preview
 * (nl-rules-preview.js) before anything is added. The filter is then added to the section's list like one made with
 * "Create filter", and saved by the same Save changes button.
 */
import { sogo } from '../../../core/api.js';
import { html } from '../../../core/dom.js';
import { parseHash } from '../../../core/router.js';
import { errorMessage, toast, withPending } from '../../../core/ui.js';
import { parseHeaderRows, parseLabels, parseUidList } from '../../mail/messages.js';
import { viewBody } from '../../mail/query.js';
import { createFolder, loadHeaders, viewFolder } from '../../mail/service.js';
import { reloadAccount } from '../../mail/store.js';
import { compileIntent, EXAMPLES, folderCreationPlan, folderList, namesToLookup, resolveFolder, WRITE_RULE_SEGMENT } from '../model/nl-rules.js';
import { MAX_RULE_TEXT, parseRuleText } from '../model/nl-rules-parser.js';
import { openRulePreview } from '../nl-rules-preview.js';

const PRIMARY_ACCOUNT = '0';
const SAMPLE_SIZE = 200;
const SAMPLE_BATCH = 100;
const SAMPLE_MAX_AGE_MS = 60_000;
const MIN_SEARCH = 2;
const MAX_CONTACT_CHOICES = 6;

let sampleCache = null;

/** The newest inbox messages (sender, recipients, subject, attachment flag), kept for a minute. Only headers the list loads. */
function loadSample(folders) {
  if (sampleCache && Date.now() - sampleCache.at < SAMPLE_MAX_AGE_MS) return sampleCache.promise;
  const inbox = folders.find((folder) => folder.type === 'inbox');
  const ref = { accountId: PRIMARY_ACCOUNT, path: inbox?.path ?? 'INBOX' };
  const promise = (async () => {
    const data = await viewFolder(ref, viewBody({ sort: 'arrival', asc: false }, { dry: true }));
    const uids = parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid).slice(0, SAMPLE_SIZE);
    const messages = [];
    for (let start = 0; start < uids.length; start += SAMPLE_BATCH) {
      messages.push(...parseHeaderRows(await loadHeaders(ref, uids.slice(start, start + SAMPLE_BATCH))));
    }
    return messages;
  })();
  sampleCache = { at: Date.now(), promise };
  promise.catch(() => {
    sampleCache = null;
  });
  return promise;
}

/** Contacts whose name or address contains the name, one entry per address. */
async function lookupContacts(names) {
  const found = new Map();
  await Promise.all(names.filter((name) => name.length >= MIN_SEARCH).map(async (name) => {
    try {
      const response = await sogo.get(['Contacts', 'allContactSearch'], { search: name, excludeLists: 1 });
      const people = new Map();
      for (const contact of response?.contacts ?? []) {
        const email = contact?.emails?.[0]?.value;
        if (email && !contact.isgroup && !contact.isGroup && !people.has(email.toLowerCase())) people.set(email.toLowerCase(), { name: String(contact.c_cn ?? ''), email });
      }
      found.set(name.toLowerCase(), [...people.values()].slice(0, MAX_CONTACT_CHOICES));
    } catch {
      found.set(name.toLowerCase(), []);
    }
  }));
  return found;
}

function failureMarkup(parsed) {
  if (parsed.empty) return html`<div class="nl-help" role="alert"><p>Type what the rule should do first, for example "${EXAMPLES[0]}".</p></div>`;
  const understood = parsed.understood;
  const needs = [...parsed.missing, ...parsed.problems];
  return html`<div class="nl-help" role="alert">
    <p class="nl-help-title">What I understood</p>
    ${understood.length > 0 ? html`<ul>${understood.map((line) => html`<li>${line}</li>`)}</ul>` : html`<p>Nothing yet. I could not find a condition or an action in that sentence.</p>`}
    <p class="nl-help-title">What I still need</p>
    <ul>${needs.map((line) => html`<li>${line}</li>`)}</ul>
    ${parsed.ignored.length > 0 ? html`<p class="nl-help-note">I did not use: ${parsed.ignored.join(', ')}.</p>` : ''}
    <p class="nl-help-title">Try one of these</p>
    <ul class="nl-examples">${EXAMPLES.map((example) => html`<li><button type="button" class="nl-example" data-action="nlExample" data-text="${example}">${example}</button></li>`)}</ul>
  </div>`;
}

/**
 * @param {{
 *   env: {store: object},
 *   addFilter: (filter: object, takeOver: boolean, host: object) => void,
 *   foldersChanged: () => void,
 * }} options
 */
export function createNlRules({ env, addFilter, foldersChanged }) {
  const { info } = env.store;
  const state = { text: '', failure: null, folders: null };

  async function loadFolders(force = false) {
    if (state.folders && !force) return state.folders;
    const response = await sogo.get(['Mail', 0, 'viewAll']);
    state.folders = folderList(response?.mailboxes);
    return state.folders;
  }

  /** Creates the folders (and their parents) the rule needs and returns where each one ended up. */
  async function createFolders(typedList) {
    let folders = await loadFolders(true);
    const created = new Map();
    for (const typed of typedList) {
      for (const step of folderCreationPlan(typed, folders)) {
        await createFolder({ accountId: PRIMARY_ACCOUNT, path: step.parentPath }, step.name);
        folders = await loadFolders(true);
      }
      const found = resolveFolder(typed, folders);
      if (!found.folder) throw new Error(`The folder "${typed}" was created but could not be found. Choose it in the list instead.`);
      created.set(typed, found.folder.value);
    }
    foldersChanged();
    await reloadAccount(PRIMARY_ACCOUNT);
    return created;
  }

  const textArea = (host) => host.panel.querySelector('#nlText');

  const nl = {
    markup() {
      return html`<section class="nl-card" aria-labelledby="nlTitle">
        <div class="nl-head"><span class="nl-icon" aria-hidden="true"><span data-icon="sparkles"></span></span><div><h3 id="nlTitle">Write a rule in plain words</h3><p>Say what should happen to which mail. You will see exactly what it does before anything is added.</p></div></div>
        <label class="sr-only" for="nlText">Describe your rule</label>
        <textarea class="text-field nl-input" id="nlText" rows="2" maxlength="${MAX_RULE_TEXT}" placeholder="${EXAMPLES[0]}" autocomplete="off" spellcheck="true">${state.text}</textarea>
        <div class="nl-row"><button type="button" class="btn small primary" data-action="nlPreview"><span data-icon="check" class="sm"></span>Preview rule</button><span class="nl-hint">Read on this device. Nothing leaves your browser except the usual requests for your folders and contacts.</span></div>
        <div data-part="nl-result" aria-live="polite">${state.failure ? failureMarkup(state.failure) : ''}</div>
        <details class="nl-more"><summary>What can I say?</summary>
          <ul>
            <li><b>Which mail:</b> from, to or cc an address or domain; words in the subject or body; has an attachment; larger or smaller than a size; or kinds of mail such as receipts, invoices, orders and newsletters.</li>
            <li><b>What to do:</b> move to a folder, mark as read, flag, label, forward, delete, or stop checking other filters.</li>
            <li><b>Joining:</b> use "and" or "or". Put exact words in quotes, like subject has "quarterly report".</li>
          </ul>
        </details>
      </section>`;
    },
    parts: { 'nl-result': () => (state.failure ? failureMarkup(state.failure) : '') },
    actions: {
      nlExample(button, _event, host) {
        state.text = button.dataset.text;
        textArea(host).value = state.text;
        textArea(host).focus();
      },
      async nlPreview(button, _event, host) {
        state.text = textArea(host).value;
        if (state.text.trim() === '') {
          state.failure = { empty: true };
          host.renderPart('nl-result');
          return;
        }
        const parsed = parseRuleText(state.text);
        state.failure = parsed.ok ? null : parsed;
        host.renderPart('nl-result');
        if (!parsed.ok) return;
        await withPending(button, async () => {
          let ctx;
          let folders;
          try {
            const [loaded, contacts] = await Promise.all([loadFolders(true), lookupContacts(namesToLookup(parsed))]);
            folders = loaded;
            ctx = {
              capabilities: info.sieveCapabilities,
              features: info.features,
              folders,
              labels: parseLabels(env.store.prefs.defaults.SOGoMailLabelsColors),
              contacts,
            };
          } catch (error) {
            toast(`Your folders could not be loaded. ${errorMessage(error)}`, 'error');
            return;
          }
          const result = await openRulePreview({
            text: state.text.trim(),
            compiled: compileIntent(parsed, ctx),
            ctx,
            info,
            labelsRaw: env.store.prefs.defaults.SOGoMailLabelsColors,
            sieveExternal: env.store.sieveExternal,
            loadSample: () => loadSample(folders),
            createFolders,
          });
          if (!result) return;
          state.text = '';
          addFilter(result.filter, result.takeOver, host);
          toast('Filter added. Press Save changes to turn it on.');
        });
      },
    },
    mounted(host) {
      host.on('input', '#nlText', (_event, area) => {
        state.text = area.value;
      });
      host.on('keydown', '#nlText', (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        host.panel.querySelector('[data-action="nlPreview"]')?.click();
      });
      if (parseHash().path[1] === WRITE_RULE_SEGMENT) {
        const area = textArea(host);
        area?.scrollIntoView({ block: 'center' });
        area?.focus();
      }
    },
  };
  return nl;
}
