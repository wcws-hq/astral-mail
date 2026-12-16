/** The quiet "nothing here" row shared by the Scheduled and Reminders screens, shown inside their list pane: a small icon, a one-line title and one short sentence. */
import { html } from '../../core/dom.js';

/** @param {{icon: string, title: string, text: string}} content */
export const emptyRow = ({ icon, title, text }) =>
  html`<div class="list-empty"><span class="list-empty-icon" data-icon="${icon}"></span><b>${title}</b><span class="list-empty-text">${text}</span></div>`;
