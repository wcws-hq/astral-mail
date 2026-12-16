/**
 * Inline styles the composer keeps. The composer drops every style from what it loads or saves, because mail from other
 * people must not restyle or overlay the page. A designed signature needs its layout (padding, borders, fonts, colours),
 * so the styles of what the person writes (a signature, a forwarded message) are filtered by property instead: only
 * look-and-feel properties pass, with values that cannot load anything, move an element out of the flow, or grow past
 * the editor. DOM-free; editor.js calls it for each element outside quoted text.
 */

const PASSED = new Set([
  'color', 'background-color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'text-transform', 'text-indent', 'white-space', 'vertical-align',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color', 'border-style', 'border-width', 'border-radius', 'border-collapse', 'border-spacing',
  'width', 'height', 'max-width', 'min-width', 'max-height', 'min-height', 'display', 'outline',
]);
/** Properties whose value is a length (or several): no negative numbers, no unit that follows the window. */
const LENGTHS = new Set([
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'width', 'height', 'max-width', 'min-width', 'max-height', 'min-height', 'border-radius', 'border-spacing', 'text-indent', 'letter-spacing',
]);
const LENGTH = /^[\d.]{1,8}/;
const UNITS = new Set(['', 'px', '%', 'em', 'pt']);
const MAX_PIXELS = 1200;
const DISPLAYS = new Set(['block', 'inline', 'inline-block', 'table', 'table-row', 'table-cell']);
const COLOUR_FUNCTION = /(?:rgb|rgba|hsl|hsla)\([\d.\s,%/]{1,40}\)/gi;
const MAX_STYLE_LENGTH = 2000;

function lengthIsSafe(value) {
  return value.split(/\s+/).every((part) => {
    if (part.toLowerCase() === 'auto') return true;
    const match = LENGTH.exec(part);
    if (match === null) return false;
    const amount = match[0];
    const unit = part.slice(amount.length).toLowerCase();
    return amount.split('.').length <= 2 && UNITS.has(unit) && !(unit === 'px' && Number(amount) > MAX_PIXELS);
  });
}

/** Whether one declaration may stay. `value` has had its colour functions removed. */
function declarationIsSafe(property, value) {
  if (/[()\\<>@]|url|expression|javascript|!important/i.test(value) || value === '') return false;
  if (property === 'display') return DISPLAYS.has(value.toLowerCase());
  if (LENGTHS.has(property)) return lengthIsSafe(value);
  if (property === 'font-family') return /^[\w\s,'"-]+$/.test(value);
  return true;
}

/** The declarations of `style` that are allowed, as a style attribute value ('' when none). */
export function safeStyle(style) {
  const source = String(style ?? '');
  if (source.length > MAX_STYLE_LENGTH) return '';
  const kept = [];
  for (const declaration of source.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    if (!PASSED.has(property)) continue;
    if (declarationIsSafe(property, value.replace(COLOUR_FUNCTION, 'rgb'))) kept.push(`${property}:${value}`);
  }
  return kept.join(';');
}
