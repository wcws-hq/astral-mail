/**
 * The complete HTML document a message is shown in. The WebView runs with JavaScript disabled and the content height
 * is measured natively, so the document never contains a script. Its policy only lets data: images (local attachments
 * are inlined by the app) or, once allowed, https images in.
 */
import { frameCsp, plainTextToHtml } from '../sanitize-rules';
import type { BodyPart } from './render-body';

export interface FrameOptions {
  allowRemote: boolean;
  /** True for HTML mail: it always sits on white paper. Plain text follows the app theme. */
  paper: boolean;
  dark: boolean;
  /** Multiplier of the 16px base size (1 = default). */
  fontScale: number;
  /** CSS color of plain text. Defaults to the theme's text color. */
  textColor?: string;
  /** CSS color of the page behind plain text. Defaults to the theme's background. */
  backgroundColor?: string;
  /** CSS color of links. Defaults to the theme's accent. */
  accentColor?: string;
}

const BASE_PX = 16;
const MIN_SCALE = 0.5;
const MAX_SCALE = 3;
const COLOR = /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(\s*[\d.%\s,/-]+\))$/i;

/** White paper, also the light theme. */
const PAPER = { text: '#221c30', background: '#ffffff', accent: '#6e3dd2', rule: '#d6cfe6', muted: '#5a5068' };
const DARK = { text: '#ddd5e9', background: '#000000', accent: '#b991ff', rule: '#3b3350', muted: '#a89fbb' };

/** A caller-supplied color is written into CSS, so anything that is not a plain color value falls back. */
function color(value: string | undefined, fallback: string): string {
  return value !== undefined && COLOR.test(value) ? value : fallback;
}

/** A plain-text message as a part for renderBodies(): escaped, bare http(s) addresses linked, line breaks kept. */
export function plainTextPart(text: string): BodyPart {
  return { kind: 'text', html: plainTextToHtml(text) };
}

/** Wraps sanitised markup (renderBodies() then inlineLocalImages()) into a complete document for a WebView. */
export function frameDocument(body: string, options: FrameOptions): string {
  const { allowRemote, paper, dark } = options;
  const theme = !paper && dark ? DARK : PAPER;
  const text = paper ? theme.text : color(options.textColor, theme.text);
  const background = paper ? theme.background : color(options.backgroundColor, theme.background);
  const accent = paper ? theme.accent : color(options.accentColor, theme.accent);
  const scale = Number.isFinite(options.fontScale) ? Math.min(MAX_SCALE, Math.max(MIN_SCALE, options.fontScale)) : 1;
  const px = Math.round(BASE_PX * scale * 100) / 100;
  const scheme = paper || !dark ? 'light' : 'dark';
  const css = [
    `html{color-scheme:${scheme};-webkit-text-size-adjust:100%;text-size-adjust:100%}`,
    `body{margin:0;padding:16px;background:${background};color:${text};font:${px}px/1.5 -apple-system,Roboto,sans-serif;word-wrap:break-word;overflow-wrap:anywhere}`,
    'img{max-width:100%;height:auto}',
    'table{max-width:100%}',
    `a{color:${accent}}`,
    'pre{white-space:pre-wrap}',
    `blockquote{margin:8px 0;padding-left:12px;border-left:3px solid ${theme.rule};color:${theme.muted}}`,
    '.mailer_plaincontent{white-space:normal}',
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${frameCsp(allowRemote)}"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="${scheme}"><style>${css}</style></head><body>${body}</body></html>`;
}
