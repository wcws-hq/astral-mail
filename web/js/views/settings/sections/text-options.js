/**
 * The "Text and accessibility" group of Settings, Display: app text size, message text size and font, line spacing,
 * reduce motion and higher contrast, with a live preview and a reset. The choices and what they mean live in
 * core/text-prefs.js; the layout store saves them and paints the page (core/layout-store.js).
 */
import { html, on } from '../../../core/dom.js';
import { FONT_CHOICES, MESSAGE_SIZE_CHOICES, MOTION_CHOICES, SPACING_CHOICES, TEXT_SIZE_CHOICES } from '../../../core/text-prefs.js';
import { resetText, setLayout } from '../../../core/layout-store.js';
import { toast } from '../../../core/ui.js';
import { zoomSupported } from '../../../core/ui-scale.js';

const PREVIEW_TEXT = 'Thanks for the update. The meeting moves to Thursday at 10:30, and the agenda is attached.';

/** One row of pills: a radio group for the layout field `key`. */
function pills(key, legend, note, choices, detail) {
  const off = detail.disabled === true ? 'disabled' : '';
  return html`<fieldset class="text-pills"><legend>${legend}</legend><p class="section-note">${note}</p>
    <div class="accent-options">${choices.map((choice) => html`<label class="text-choice"><input type="radio" class="sr-only" name="text-${key}" value="${choice.id}" data-text-key="${key}" ${off}><span ${detail.style?.(choice) ?? ''}>${choice.label}</span>${detail.suffix?.(choice) ?? ''}</label>`)}</div></fieldset>`;
}

const fontStyle = (choice) => html`style="font-family:${choice.family};letter-spacing:${choice.tracking}"`;
const percent = (choice) => html`<small>${choice.note}</small>`;
const pixels = (choice) => html`<small>${choice.px} px</small>`;

export function textOptionsMarkup() {
  return html`<section class="display-group text-group" aria-labelledby="displayTextTitle">
    <h3 class="subgroup-title" id="displayTextTitle">Text and accessibility</h3>
    <p class="type-preview"><small>Preview</small>${PREVIEW_TEXT}</p>
    ${pills('textSize', 'Text size', zoomSupported() ? 'Makes everything in the app larger or smaller: the sidebar, lists, messages, calendar, settings and dialogs.' : 'This browser cannot scale the app. Update it, or use its own zoom (Ctrl or Cmd plus).', TEXT_SIZE_CHOICES, { suffix: percent, disabled: !zoomSupported() })}
    ${pills('messageSize', 'Message text size', 'Only the message you read and the message you write.', MESSAGE_SIZE_CHOICES, { suffix: pixels })}
    ${pills('messageFont', 'Message font', 'Uses fonts already on your device, apart from Inter, which comes with the app.', FONT_CHOICES, { style: fontStyle })}
    ${pills('lineSpacing', 'Line spacing', 'The space between lines of a message.', SPACING_CHOICES, {})}
    ${pills('reduceMotion', 'Reduce motion', 'Turns off transitions and animations. Follow system uses the setting of your device.', MOTION_CHOICES, {})}
    <div class="settings-row"><div><b><label for="textContrast">Higher contrast</label></b><p>Stronger text and borders in both themes, for easier reading.</p></div><input type="checkbox" class="switch" id="textContrast"></div>
    <div class="list-actions start"><button type="button" class="btn small" data-text-reset>Reset to defaults</button></div>
  </section>`;
}

/** Shows `layout` in the group's controls. */
export function syncTextOptions(panel, layout) {
  for (const input of panel.querySelectorAll('input[data-text-key]')) input.checked = layout[input.dataset.textKey] === input.value;
  panel.querySelector('#textContrast').checked = layout.highContrast;
}

/** Wires the group's controls. Returns the functions that undo it. */
export function bindTextOptions(panel) {
  return [
    on(panel, 'change', 'input[data-text-key]', (_event, input) => setLayout({ [input.dataset.textKey]: input.value })),
    on(panel, 'change', '#textContrast', (_event, input) => setLayout({ highContrast: input.checked })),
    on(panel, 'click', '[data-text-reset]', () => {
      resetText();
      toast('Text options restored.');
    }),
  ];
}
