/**
 * The picture for a folder with nothing in it: a folder with two layers resting in it. Drawn as inline SVG so it follows the theme
 * (the folder takes the surface colors, the layers keep their own) and needs no file to load. Colors and the gentle float are in
 * css/core.css (.empty-art, .ea-*). Decorative only: the words next to it say what it means.
 */
import { html } from './dom.js';

const FOLDER = 'M26 22h34q5 0 8 4l9 11h57q14 0 14 14v62q0 14-14 14H26q-12 0-12-12V34q0-12 12-12z';

export const folderArt = () => html`<svg class="empty-art" viewBox="0 0 160 150" width="160" height="150" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="ea-glow" cx="0.12" cy="0.95" r="0.9"><stop offset="0" class="ea-glow-a"/><stop offset="1" class="ea-glow-b"/></radialGradient>
    <linearGradient id="ea-layer" x1="0.1" y1="0.1" x2="0.9" y2="0.95"><stop offset="0" class="ea-layer-a"/><stop offset="0.55" class="ea-layer-b"/><stop offset="1" class="ea-layer-c"/></linearGradient>
    <linearGradient id="ea-sheet" x1="0.5" y1="0" x2="0.5" y2="1"><stop offset="0" class="ea-sheet-a"/><stop offset="1" class="ea-sheet-b"/></linearGradient>
  </defs>
  <path class="ea-folder" d="${FOLDER}"/>
  <path d="${FOLDER}" fill="url(#ea-glow)"/>
  <g class="ea-stack">
    <ellipse class="ea-shadow" cx="80" cy="128" rx="32" ry="6"/>
    <rect class="ea-layer" x="54" y="66" width="52" height="52" rx="15" transform="rotate(45 80 92)" fill="url(#ea-layer)"/>
    <rect class="ea-sheet" x="54" y="44" width="52" height="52" rx="15" transform="rotate(45 80 70)" fill="url(#ea-sheet)"/>
    <path class="ea-dent" d="M64 86q16-12 32 0q-16 9-32 0z"/>
  </g>
</svg>`;
