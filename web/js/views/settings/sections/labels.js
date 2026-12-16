/**
 * Settings, Labels: the color labels of the mail list. Each one has a color (the twelve palette colors or any hex color),
 * a name, a preview of its chip and the filters that put it on incoming mail. The labels are SOGo's own
 * (SOGoMailLabelsColors) and are saved with Save changes like the rest of the preferences; the "Color rows by label"
 * choice is this app's own and applies at once.
 */
import { html } from '../../../core/dom.js';
import { labelStyle, normalizeHex } from '../../../core/label-colors.js';
import { href } from '../../../core/router.js';
import { toast } from '../../../core/ui.js';
import { openColorPopover } from '../../mail/label-color-picker.js';
import { labelChip } from '../../mail/label-chips.js';
import { LABELS_CHANGED, colorRowsEnabled, setColorRows } from '../../mail/label-store.js';
import { labelRules } from '../../mail/label-model.js';
import { applyLabels, buildLabelsModel, newLabel, normalizeLabelKey, validateLabels } from '../model/labels.js';

const NEW_NAME = 'New label';
const SHOWN_RULES = 2;

/** "New label", "New label 2", ... the first name no label has. */
function freshName(labels) {
  const taken = new Set(labels.map((label) => label.name.trim().toLowerCase()));
  if (!taken.has(NEW_NAME.toLowerCase())) return NEW_NAME;
  let index = 2;
  while (taken.has(`${NEW_NAME} ${index}`.toLowerCase())) index += 1;
  return `${NEW_NAME} ${index}`;
}

/** @param {{store: object}} env */
export function createLabels(env) {
  const build = () => buildLabelsModel(env.store.prefs.defaults);
  const savedFilters = () => (Array.isArray(env.store.prefs.defaults.SOGoSieveFilters) ? env.store.prefs.defaults.SOGoSieveFilters : []);
  let showKeys = false;
  let saved = build();

  const rulesFor = (label) => labelRules(savedFilters(), [{ id: label.key }]).get(label.key) ?? [];

  const section = {
    model: build(),
    reset() {
      section.model = build();
      saved = build();
    },
    validate() {
      const errors = validateLabels(section.model, saved.labels.map((label) => label.key));
      const keys = new Set(section.model.labels.map((label) => normalizeLabelKey(label.key)));
      for (const label of saved.labels) {
        const used = rulesFor(label)[0];
        if (used && !keys.has(normalizeLabelKey(label.key))) {
          errors.labels = `The filter "${used.name}" still puts the label "${label.name}" on mail. Edit or delete that filter before you delete this label or change its key.`;
          break;
        }
      }
      return errors;
    },
    apply: (defaults) => applyLabels(defaults, section.model),
    /** The sidebar and the mail list draw the labels: they are told when the saved ones changed. */
    saved: () => window.dispatchEvent(new CustomEvent(LABELS_CHANGED)),
    parts: { labels: () => labelsMarkup() },
    onChange(path, value, host) {
      const match = /^labels\.(\d+)\.name$/.exec(path);
      if (!match) return;
      const preview = host.panel.querySelector(`[data-preview="${match[1]}"] .lbl-name`);
      if (preview) preview.textContent = String(value).trim() || 'Label';
    },
    actions: {
      addLabel(_button, _event, host) {
        section.model.labels.push(newLabel(section.model, freshName(section.model.labels)));
        host.renderPart('labels');
        const input = host.panel.querySelector(`[data-bind="labels.${section.model.labels.length - 1}.name"]`);
        input?.focus();
        input?.select();
      },
      removeLabel(button, _event, host) {
        const label = section.model.labels[Number(button.dataset.index)];
        const used = label ? rulesFor(label)[0] : undefined;
        if (used) {
          toast(`The filter "${used.name}" still puts the label "${label.name}" on mail. Edit or delete that filter first.`, 'error');
          return;
        }
        section.model.labels.splice(Number(button.dataset.index), 1);
        host.renderPart('labels');
      },
      pickColor(button, _event, host) {
        const index = Number(button.dataset.index);
        openColorPopover(button, section.model.labels[index]?.color ?? '', (hex) => {
          const label = section.model.labels[index];
          if (!label) return;
          label.color = hex;
          button.setAttribute('style', labelStyle(hex));
          button.setAttribute('aria-label', `Color of ${label.name || 'label'}: ${normalizeHex(hex) || 'custom'}`);
          const chip = host.panel.querySelector(`[data-preview="${index}"] .lbl-chip`);
          chip?.setAttribute('style', labelStyle(hex));
          host.refresh();
        });
      },
    },
    mounted(host) {
      host.on('change', '#labelColorRows', (_event, input) => setColorRows(input.checked));
      host.on('change', '#labelShowKeys', (_event, input) => {
        showKeys = input.checked;
        host.renderPart('labels');
      });
    },
    render() {
      return html`
        <p class="section-note">Labels are kept on the mail server as IMAP keywords, so they show up in your other mail apps too. Choose a color and a name; the chip below is how the label looks in your mail list, in both themes.</p>
        <div class="settings-row"><div><b><label for="labelColorRows">Color rows by label</label></b><p>Adds a thin edge in the color of its first label to each message in the list.</p></div><input type="checkbox" class="switch" id="labelColorRows" ${colorRowsEnabled() ? 'checked' : ''}></div>
        <div class="settings-row"><div><b><label for="labelShowKeys">Show IMAP keys</label></b><p>The key is what the server stores on a message. It is lowercased when you save and cannot contain spaces or ( ) { } ] % * " \\, or be one of the server's own flag names such as seen or deleted.</p></div><input type="checkbox" class="switch" id="labelShowKeys" ${showKeys ? 'checked' : ''}></div>
        <div class="item-grid single" data-part="labels">${labelsMarkup()}</div>
        <span class="field-error" role="alert" data-error-for="labels" hidden></span>
        <div class="list-actions"><button type="button" class="btn small soft" data-action="addLabel"><span data-icon="plus" class="sm"></span>Create label</button></div>`;
    },
  };

  function rulesMarkup(label) {
    const rules = rulesFor(label);
    if (rules.length === 0) return html`<span class="lbl-rules-none">No filters</span>`;
    const shown = rules.slice(0, SHOWN_RULES);
    return html`${shown.map((rule) => html`<a class="lbl-rule-link${rule.active ? '' : ' is-off'}" href="${href('settings', 'filters', 'edit', rule.index)}" title="Edit the filter ${rule.name}${rule.active ? '' : ' (turned off)'}">${rule.name || 'Unnamed filter'}</a>`)}${rules.length > shown.length ? html`<span class="lbl-rules-more">and ${rules.length - shown.length} more</span>` : ''}`;
  }

  function labelsMarkup() {
    if (section.model.labels.length === 0) return html`<p class="empty-note">No labels yet. Create one to color-code your mail.</p>`;
    return html`<div class="lbl-table" role="table" aria-label="Labels" data-keys="${showKeys}">
      <div class="lbl-table-head" role="row"><span role="columnheader">Color</span><span role="columnheader">Name</span><span role="columnheader">Preview</span><span role="columnheader" class="lbl-col-key" ${showKeys ? '' : 'hidden'}>IMAP key</span><span role="columnheader">Filters that apply it</span><span role="columnheader"><span class="sr-only">Actions</span></span></div>
      ${section.model.labels.map((label, index) => html`<div class="lbl-row" role="row">
        <span role="cell"><button type="button" class="lbl-swatch-btn" style="${labelStyle(label.color)}" data-action="pickColor" data-index="${index}" aria-haspopup="dialog" aria-label="Color of ${label.name || 'label'}: ${normalizeHex(label.color) || 'custom'}" title="Change color"><span class="lbl-dot" aria-hidden="true"></span></button></span>
        <span role="cell" class="field grow"><label class="field-label sr-only" for="label-name-${index}">Label name</label><input class="text-field" id="label-name-${index}" type="text" placeholder="Label" value="${label.name}" data-bind="labels.${index}.name" maxlength="60"><span class="field-error" role="alert" data-error-for="labels.${index}.name" hidden></span></span>
        <span role="cell" class="lbl-preview" data-preview="${index}">${labelChip({ id: label.key, name: label.name.trim() || 'Label', color: label.color })}</span>
        <span role="cell" class="field lbl-col-key" ${showKeys ? '' : 'hidden'}><label class="field-label sr-only" for="label-key-${index}">IMAP key</label><input class="text-field" id="label-key-${index}" type="text" placeholder="IMAP key" value="${label.key}" data-bind="labels.${index}.key"><span class="field-error" role="alert" data-error-for="labels.${index}.key" hidden></span></span>
        <span role="cell" class="lbl-rules-col">${rulesMarkup(label)}</span>
        <span role="cell"><button type="button" class="icon-button" aria-label="Delete label ${label.name}" data-action="removeLabel" data-index="${index}"><span data-icon="trash"></span></button></span>
      </div>`)}
    </div>`;
  }

  return section;
}
