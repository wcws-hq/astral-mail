/**
 * Preview of a rule written in plain words. It shows what the rule does as a sentence, how many recent messages it would
 * have matched, the keyword lists and every choice the parser had to make, and the full Settings filter editor so any
 * detail can be changed. Nothing is added until the person confirms; rules that delete, forward or hit every message need
 * an explicit tick first. Resolves with {filter, takeOver} or null.
 */
import { html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal } from '../../core/ui.js';
import { createFilterEditor } from './filter-dialog.js';
import { addressProblems, dryRun, parseWordList, riskyEffects, rulesForWords, summarizeFilter } from './model/nl-rules.js';
import { clone } from './model/util.js';

const FIELD_WORDS = { subject: 'Subject words', from: 'Sender addresses', to: 'Recipient addresses', cc: 'Cc addresses' };
const INDENT = '\u00a0\u00a0\u00a0';

function joinEffects(effects) {
  if (effects.length <= 1) return effects.join('');
  return `${effects.slice(0, -1).join(', ')} and ${effects.at(-1)}`;
}

/**
 * @param {{
 *   text: string, compiled: ReturnType<import('./model/nl-rules.js').compileIntent>, ctx: object, info: object,
 *   labelsRaw: Record<string, string[]>, sieveExternal: boolean,
 *   loadSample: () => Promise<object[]>, createFolders: (typed: string[]) => Promise<Map<string, string>>,
 * }} input
 * @returns {Promise<{filter: object, takeOver: boolean}|null>}
 */
export function openRulePreview({ text, compiled, ctx, info, labelsRaw, sieveExternal, loadSample, createFolders }) {
  return new Promise((resolve) => {
    const draft = compiled.filter;
    const { sets, assists } = compiled;
    const pending = compiled.pendingFolders.map((entry) => ({ ...entry, create: true }));
    const mailboxes = [...ctx.folders.map((folder) => ({ value: folder.value, label: `${INDENT.repeat(folder.trail.length - 1)}${folder.name}` })), ...pending.map((entry) => ({ value: entry.value, label: entry.label }))];
    let sample;
    let acknowledged = false;
    let riskKey = '';
    let consent = !sieveExternal;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };

    const editor = createFilterEditor({ draft, capabilities: ctx.capabilities, features: ctx.features, mailboxes, labels: labelsRaw, constraints: info, onChange: () => update() });

    const wrapper = document.createElement('div');
    wrapper.className = 'nl-preview';
    render(wrapper, html`
      <p class="nl-source">You wrote: <q>${text}</q></p>
      <section class="nl-summary" aria-labelledby="nl-summary-label">
        <span class="nl-label" id="nl-summary-label">What this filter does</span>
        <p class="nl-sentence" data-nl-summary role="status" aria-live="polite"></p>
        <p class="nl-count" data-nl-count></p>
      </section>
      <div class="nl-messages" data-nl-messages></div>
      <div class="nl-assists" data-nl-assists></div>
      ${sets.length > 0 ? html`<section class="nl-sets" aria-label="Word lists">${sets.map((set, index) => html`<div class="field">
        <label class="field-label" for="nl-set-${index}">${FIELD_WORDS[set.field] ?? 'Words'}${set.label ? html` for ${set.label}` : ''}</label>
        <input class="text-field" id="nl-set-${index}" type="text" value="${set.words.join(', ')}" autocomplete="off" data-nl-set="${index}" aria-describedby="nl-set-hint-${index}">
        <span class="field-hint" id="nl-set-hint-${index}" data-nl-set-note="${index}">Any one of these is a match. Separate them with commas. Keep the list short, so the rule only catches what you mean.</span>
      </div>`)}</section>` : ''}
      ${pending.length > 0 ? html`<div class="nl-pending" data-nl-pending>${pending.map((entry, index) => html`<label class="inline-check" data-nl-pending-row="${index}"><input type="checkbox" data-nl-create="${index}" checked> Create the folder "${entry.typed}" when I add this filter</label>`)}</div>` : ''}
      <div class="nl-editor"><span class="nl-label">Details, all editable</span><div data-nl-editor></div></div>
      <div class="nl-confirm" data-nl-risk hidden><label class="inline-check"><input type="checkbox" data-nl-ack><span data-nl-risk-text></span></label></div>
      ${sieveExternal ? html`<div class="notice warn" role="note"><div><b>An external Sieve script is active.</b><p>Adding this filter lets SOGo handle your filters, vacation and forward settings, and your active script will be disabled when you save.</p></div></div>
        <label class="inline-check"><input type="checkbox" data-nl-consent> I want SOGo to handle my filters</label>` : ''}
      <p class="field-hint">Adding puts the filter in your list. It starts working when you press Save changes.</p>`);
    wrapper.querySelector('[data-nl-editor]').append(editor.element);

    const part = (name) => wrapper.querySelector(`[data-nl-${name}]`);

    function paintCount() {
      const target = part('count');
      if (sample === undefined) {
        target.textContent = 'Checking your latest messages...';
        return;
      }
      if (sample === null) {
        target.textContent = 'No match count: your recent messages could not be loaded.';
        return;
      }
      if (sample.length === 0) {
        target.textContent = 'Your inbox has no messages to test this against yet.';
        return;
      }
      if ((draft.rules ?? []).some((rule) => String(rule.value ?? '').trim() === '')) {
        target.textContent = 'No match count yet: fill in every condition first.';
        return;
      }
      const result = dryRun(draft, sample);
      if (!result) target.textContent = 'No match count for this rule: it uses details the message list does not load, such as cc, size, message text or other headers.';
      else if (result.matched === 0) target.textContent = `It would not have matched any of your last ${result.total} inbox messages. Check the words if you expected it to.`;
      else target.textContent = `Would match about ${result.matched} of your last ${result.total} inbox messages.`;
    }

    const targetPresent = (assist) => draft.actions.includes(assist.target) || draft.rules.includes(assist.target);
    const currentValue = (assist) => (assist.type === 'contact' ? assist.target.value : assist.target.argument);

    function assistMarkup(assist, index) {
      if (!targetPresent(assist)) return '';
      const value = currentValue(assist);
      if (assist.type === 'contact' && assist.kind === 'relation') return value === '' ? html`<p class="nl-assist-text">I do not know who "${assist.typed}" is. Type their address or domain in the From box below.</p>` : '';
      if (assist.type === 'contact' && assist.kind === 'unknown') return value === assist.typed ? html`<p class="nl-assist-text">No contact named "${assist.typed}" was found. Filters compare addresses, not names, so enter an address or domain below.</p>` : '';
      if (assist.options.length === 0) return '';
      const question = assist.type === 'label' && assist.kind === 'missing' ? `You have no label called "${assist.typed}". Pick one of yours:` : assist.type === 'folder' ? `Which folder did you mean by "${assist.typed}"?` : assist.type === 'label' ? `Which label did you mean by "${assist.typed}"?` : `Which address did you mean by "${assist.typed}"?`;
      if (assist.kind === 'close') return '';
      return html`<div class="nl-assist" role="group" aria-label="${question}"><p class="nl-assist-text">${question}</p><div class="nl-chips">${assist.options.map((option, optionIndex) => html`<button type="button" class="btn small ${value === option.value ? 'primary' : 'soft'}" aria-pressed="${value === option.value ? 'true' : 'false'}" data-nl-pick="${index}:${optionIndex}">${option.label}</button>`)}</div></div>`;
    }

    function update() {
      part('summary').textContent = summarizeFilter(draft, ctx);
      const warnings = [...compiled.problems, ...Object.values(addressProblems(draft))];
      render(part('messages'), html`${compiled.notes.length > 0 ? html`<ul class="nl-notes">${compiled.notes.map((note) => html`<li>${note}</li>`)}</ul>` : ''}${warnings.length > 0 ? html`<ul class="nl-warnings" role="alert">${warnings.map((warning) => html`<li>${warning}</li>`)}</ul>` : ''}`);
      render(part('assists'), html`${assists.map(assistMarkup)}`);
      for (const [index, entry] of pending.entries()) {
        const row = wrapper.querySelector(`[data-nl-pending-row="${index}"]`);
        if (row) row.hidden = !draft.actions.some((action) => action.method === 'fileinto' && action.argument === entry.value);
      }
      const effects = riskyEffects(draft, ctx);
      const key = effects.join('|');
      const risk = part('risk');
      risk.hidden = effects.length === 0;
      if (key !== riskKey) {
        riskKey = key;
        acknowledged = false;
        risk.querySelector('input').checked = false;
      }
      part('risk-text').textContent = effects.length > 0 ? `I understand this filter will ${joinEffects(effects)}.` : '';
      paintCount();
    }

    wrapper.addEventListener('input', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.dataset.nlSet === undefined) return;
      const set = sets[Number(input.dataset.nlSet)];
      const words = parseWordList(input.value);
      const { rules, note } = rulesForWords(set, words, draft, ctx.capabilities);
      const positions = set.rules.map((rule) => draft.rules.indexOf(rule)).filter((position) => position >= 0);
      const at = positions.length > 0 ? Math.min(...positions) : draft.rules.length;
      draft.rules = draft.rules.filter((rule) => !set.rules.includes(rule));
      draft.rules.splice(Math.min(at, draft.rules.length), 0, ...rules);
      set.rules = rules;
      wrapper.querySelector(`[data-nl-set-note="${input.dataset.nlSet}"]`).textContent = note || 'Any one of these is a match. Separate them with commas. Keep the list short, so the rule only catches what you mean.';
      editor.repaint();
      update();
    });
    wrapper.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.dataset.nlSet !== undefined) event.preventDefault();
    });
    wrapper.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (input.dataset.nlAck !== undefined) acknowledged = input.checked;
      else if (input.dataset.nlConsent !== undefined) consent = input.checked;
      else if (input.dataset.nlCreate !== undefined) pending[Number(input.dataset.nlCreate)].create = input.checked;
    });
    wrapper.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-nl-pick]') : null;
      if (!button) return;
      event.preventDefault();
      const [assistIndex, optionIndex] = button.dataset.nlPick.split(':').map(Number);
      const assist = assists[assistIndex];
      const option = assist.options[optionIndex];
      if (assist.type === 'contact') assist.target.value = option.value;
      else assist.target.argument = option.value;
      editor.repaint();
      update();
    });

    openModal({
      title: 'Check your rule',
      size: 'wide',
      body: wrapper,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        {
          label: 'Add filter',
          kind: 'primary',
          async onClick() {
            const valid = editor.check();
            update();
            if (!valid) throw new Error('Fix the highlighted fields.');
            const addressProblem = Object.values(addressProblems(draft))[0];
            if (addressProblem) throw new Error(addressProblem);
            if (riskyEffects(draft, ctx).length > 0 && !acknowledged) throw new Error('Tick the box to confirm what this filter will do.');
            if (!consent) throw new Error('Tick the box to let SOGo handle your filters.');
            const needed = pending.filter((entry) => draft.actions.some((action) => action.method === 'fileinto' && action.argument === entry.value));
            const declined = needed.find((entry) => !entry.create);
            if (declined) throw new Error(`Choose an existing folder, or tick the box to create "${declined.typed}".`);
            if (needed.length > 0) {
              const created = await createFolders(needed.map((entry) => entry.typed));
              for (const action of draft.actions) {
                if (action.method === 'fileinto' && created.has(action.argument)) action.argument = created.get(action.argument);
              }
            }
            finish({ filter: clone(draft), takeOver: sieveExternal });
            return true;
          },
        },
      ],
      onClose: () => finish(null),
    });
    iconize(wrapper);
    update();
    loadSample().then(
      (messages) => {
        sample = messages;
        paintCount();
      },
      () => {
        sample = null;
        paintCount();
      },
    );
  });
}
