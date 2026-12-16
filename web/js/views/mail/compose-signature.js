/** Signatures in the composer: the button and popover that switch the message's signature to one of the designs. */
import { html, raw } from '../../core/dom.js';
import { cleanSignatureHtml } from '../settings/signature-editor.js';
import { openSignatureDesigner } from '../signature/designer.js';
import { signatureOrigin } from '../signature/origin.js';
import { loadDesigns } from '../signature/store.js';
import { buildSignature } from '../signature/templates.js';
import { mountPopoverButton } from './popover.js';

/**
 * Wires the composer's Signature button.
 * @param {{button: HTMLButtonElement, getSeed: () => {person: string, email: string}, onPick: (choice: 'identity' | 'none' | string) => void}} options
 *   `onPick` gets 'identity' (the signature set for the identity), 'none', or the HTML of a design.
 * @returns {() => void} cleanup
 */
export function mountSignaturePicker({ button, getSeed, onPick }) {
  let designs = [];
  return mountPopoverButton({
    button,
    id: 'signaturePopover',
    label: 'Signature',
    className: 'snippet-popover signature-popover',
    markup() {
      designs = loadDesigns();
      return html`<button type="button" role="menuitem" class="snippet-choice" data-pick="identity"><b>Signature of this identity</b><span>The one set in Settings</span></button>
        ${designs.map((design) => html`<button type="button" role="menuitem" class="snippet-choice sig-choice" data-pick="${design.id}"><span class="sig-pop-thumb" aria-hidden="true">${raw(cleanSignatureHtml(buildSignature(design, window.location.origin)))}</span><span class="sig-choice-text"><b>${design.label}</b></span></button>`)}
        <button type="button" role="menuitem" class="snippet-choice" data-pick="none"><b>No signature</b></button>
        <div class="menu-divider" role="separator"></div>
        <button type="button" role="menuitem" class="snippet-manage" data-new-design><span data-icon="sparkles"></span><span>Design a new signature</span></button>`;
    },
    onChoose(target) {
      if (target.matches('[data-new-design]')) {
        void openSignatureDesigner({ seed: getSeed(), onUse: (markup) => onPick(markup) });
        return;
      }
      const pick = target.dataset.pick;
      if (pick === 'identity' || pick === 'none') {
        onPick(pick);
        return;
      }
      const design = designs.find((entry) => entry.id === pick);
      if (design) onPick(cleanSignatureHtml(buildSignature(design, signatureOrigin())));
    },
  });
}
