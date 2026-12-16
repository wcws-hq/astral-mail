/**
 * Signature designs: the data model and the templates that turn a design into HTML for an email.
 *
 * The HTML is written for mail programs, not for browsers: nested tables, inline styles, explicit pixel sizes and bgcolor,
 * web-safe fonts, no script, no SVG, no CSS classes, no flexbox, no data: URLs. Pictures are ordinary <img> tags with an
 * absolute https address on this site (/sig/i/... for the person's own, /sig/icons/... for the network icons), because
 * Gmail, Outlook and Apple Mail refuse data: images. Every piece of text is also readable when pictures are blocked
 * (Outlook blocks them until the reader allows it): contact lines are text, and each picture has alt text.
 *
 * DOM-free, so the node tests run it directly. Every value that reaches the markup is escaped or validated here.
 */
import { esc } from '../../core/dom.js';

export const MAX_DESIGNS = 12;
const DEFAULT_ACCENT = '#0f3d6b';
/** Accent colours offered in the designer. Any #rrggbb a stored design holds is still accepted. */
export const ACCENTS = ['#0f3d6b', '#1d4ed8', '#0f766e', '#15803d', '#b45309', '#be123c', '#6d28d9', '#1f2937'];
export const TEMPLATES = [
  { id: 'classic', label: 'Classic', note: 'Picture beside your name, details underneath' },
  { id: 'sidebar', label: 'Sidebar', note: 'Details on the left, photo and logo on the right' },
  { id: 'signoff', label: 'Sign-off', note: 'Greeting, logo and a compact contact line' },
  { id: 'banner', label: 'Banner', note: 'Logo, details and a banner underneath' },
  { id: 'split', label: 'Split header', note: 'Name and networks on one line, logo at the side' },
  { id: 'profile', label: 'Profile', note: 'Large photo with a small logo' },
];
export const SOCIALS = [
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'x', label: 'X' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'youtube', label: 'YouTube' },
];
const IMAGE_KINDS = ['logo', 'photo', 'banner'];
/** Text fields and their longest allowed value. */
export const TEXT_LIMITS = { person: 80, title: 80, company: 80, phone: 40, address: 200, greeting: 40, disclaimer: 600, buttonLabel: 30 };
/** Address fields: kept only when they are usable web addresses. */
const URL_FIELDS = ['website', 'buttonUrl', 'bannerLink'];
const MAX_URL_LENGTH = 300;
const MAX_ID_LENGTH = 64;
export const MAX_LABEL_LENGTH = 60;
const MAX_EMAIL_LENGTH = 120;
const COLOUR = /^#[0-9a-f]{6}$/i;
const IMAGE_PATH = /^\/sig\/i\/[0-9a-f]{32}\.(?:png|jpg|gif|webp)$/;
const MAX_IMAGE_SIDE = 4000;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const FONT = 'font-family:Arial,Helvetica,sans-serif;';
const SCRIPT_FONT = "font-family:'Brush Script MT','Segoe Script','Snell Roundhand',Georgia,serif;";
const INK = '#222222';
const MUTED = '#6b7280';
const FAINT = '#8a8f98';
const LINE = '#d4d7dc';
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ').trim().slice(0, max) : '');

/** A usable web address, or ''. A bare "example.com/page" gets https://; only http and https are kept. */
export function normalizeUrl(value) {
  const given = typeof value === 'string' ? value.trim() : '';
  if (given === '' || given.length > MAX_URL_LENGTH || /\s/.test(given)) return '';
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(given) ? given : `https://${given}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username !== '' || url.password !== '' || !url.hostname.includes('.')) return '';
  return url.href;
}

function normalizeImage(raw) {
  if (!isRecord(raw) || typeof raw.path !== 'string' || !IMAGE_PATH.test(raw.path)) return null;
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (![w, h].every((side) => Number.isInteger(side) && side >= 1 && side <= MAX_IMAGE_SIDE)) return null;
  return { path: raw.path, w, h };
}

/** A new design for `seed` (name and email of the identity it is for). */
export function emptyDesign(seed = {}) {
  return normalizeDesign({
    id: newDesignId(),
    label: 'My signature',
    template: TEMPLATES[0].id,
    accent: DEFAULT_ACCENT,
    person: seed.person ?? '',
    email: seed.email ?? '',
  });
}

/** An id that is unlikely to repeat: time plus random characters. */
function newDesignId(now = Date.now(), random = Math.random) {
  return `g${now.toString(36)}${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`;
}

/**
 * One stored or edited design as a clean design, or null when it has no usable id. Unknown templates fall back to the
 * first one, bad colours to the default accent; fields that are not valid are emptied rather than kept half-valid.
 */
export function normalizeDesign(raw) {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '' || raw.id.length > MAX_ID_LENGTH) return null;
  const email = text(raw.email, MAX_EMAIL_LENGTH);
  const design = {
    id: raw.id,
    label: text(raw.label, MAX_LABEL_LENGTH) || 'My signature',
    template: TEMPLATES.some((template) => template.id === raw.template) ? raw.template : TEMPLATES[0].id,
    accent: typeof raw.accent === 'string' && COLOUR.test(raw.accent) ? raw.accent.toLowerCase() : DEFAULT_ACCENT,
    email: EMAIL.test(email) ? email : '',
    social: {},
    images: {},
  };
  for (const [field, max] of Object.entries(TEXT_LIMITS)) design[field] = text(raw[field], max);
  for (const field of URL_FIELDS) design[field] = normalizeUrl(raw[field]);
  for (const network of SOCIALS) {
    const url = normalizeUrl(isRecord(raw.social) ? raw.social[network.id] : '');
    if (url !== '') design.social[network.id] = url;
  }
  for (const kind of IMAGE_KINDS) {
    const image = normalizeImage(isRecord(raw.images) ? raw.images[kind] : null);
    if (image) design.images[kind] = image;
  }
  return design;
}

/** The stored list as usable designs: invalid entries and repeated ids are dropped, at most MAX_DESIGNS are kept. */
export function normalizeDesigns(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const design = normalizeDesign(entry);
    if (!design || seen.has(design.id)) continue;
    seen.add(design.id);
    out.push(design);
    if (out.length === MAX_DESIGNS) break;
  }
  return out;
}

/** The list with `design` added, or replacing the one with the same id. */
export function upsertDesign(list, design) {
  return list.some((entry) => entry.id === design.id) ? list.map((entry) => (entry.id === design.id ? design : entry)) : [...list, design];
}

export const removeDesign = (list, id) => list.filter((entry) => entry.id !== id);

/** The designs that show the picture at `path`. */
export const designsUsing = (list, path) => list.filter((entry) => IMAGE_KINDS.some((kind) => entry.images[kind]?.path === path));

/** The list with the picture at `path` taken out of every design that shows it (the picture is gone, so they must not point at it). */
export const withoutPicture = (list, path) =>
  list.map((entry) => {
    const images = Object.fromEntries(Object.entries(entry.images).filter(([, image]) => image.path !== path));
    return Object.keys(images).length === Object.keys(entry.images).length ? entry : { ...entry, images };
  });

/** What is wrong with a design the person is saving, or '' when it can be saved. */
export function designProblem(design, existing) {
  if (design.label.trim() === '') return 'Give the design a name.';
  if (existing.some((entry) => entry.id !== design.id && entry.label.toLowerCase() === design.label.toLowerCase())) return 'Another design already has that name.';
  if (!existing.some((entry) => entry.id === design.id) && existing.length >= MAX_DESIGNS) return `You can keep up to ${MAX_DESIGNS} designs. Delete one to add another.`;
  if (design.person === '' && design.company === '' && design.email === '') return 'Add at least your name, company or email address.';
  return '';
}

// ---- building blocks --------------------------------------------------------------------------------------------

const rule = (colour, weight = 1) => `<tr><td style="border-top:${weight}px solid ${colour};height:1px;line-height:1px;font-size:1px;">&nbsp;</td></tr>`;

function link(href, label, colour, extra = '') {
  return `<a href="${esc(href)}" target="_blank" style="color:${colour};text-decoration:none;${extra}">${label}</a>`;
}

/** A picture at `width` CSS pixels (never larger than the picture is), its height following its shape. */
function picture(image, width, origin, alt, radius = 0) {
  if (!image) return '';
  const w = Math.min(width, image.w);
  const h = Math.round((w * image.h) / image.w);
  const round = radius > 0 ? `border-radius:${radius}px;` : '';
  return `<img src="${esc(origin + image.path)}" width="${w}" height="${h}" alt="${esc(alt)}" border="0" style="display:block;border:0;outline:none;width:${w}px;height:${h}px;${round}">`;
}

const websiteLabel = (url) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const telHref = (phone) => {
  const digits = phone.replace(/[^\d+]/g, '');
  return digits.replace(/\D/g, '').length >= 3 ? `tel:${digits}` : '';
};

/** The contact lines a design has, as {key, marker, content}: the marker is the coloured letter that leads the line. */
function contactLines(design) {
  const lines = [];
  if (design.website) lines.push({ key: 'website', marker: 'W', content: link(design.website, esc(websiteLabel(design.website)), INK) });
  if (design.phone) lines.push({ key: 'phone', marker: 'P', content: telHref(design.phone) ? link(telHref(design.phone), esc(design.phone), INK) : esc(design.phone) });
  if (design.email) lines.push({ key: 'email', marker: 'E', content: link(`mailto:${design.email}`, esc(design.email), INK) });
  if (design.address) lines.push({ key: 'address', marker: 'A', content: esc(design.address) });
  return lines.map((line) => ({ ...line, marker: `<span style="color:${design.accent};font-weight:bold;">${line.marker}</span>` }));
}

/** Stacked contact lines, each led by its marker letter. */
function contactTable(design, size = 13) {
  const lines = contactLines(design);
  if (lines.length === 0) return '';
  const rows = lines.map(({ marker, content }) => `<tr><td width="22" valign="top" style="${FONT}font-size:${size - 1}px;line-height:20px;padding:0 6px 0 0;">${marker}</td><td valign="top" style="${FONT}font-size:${size}px;line-height:20px;color:${INK};padding:0;">${content}</td></tr>`);
  return `<table ${TABLE} style="border-collapse:collapse;"><tbody>${rows.join('')}</tbody></table>`;
}

/** Website, phone and email on one line separated by dots, then the address under it. */
function contactLine(design) {
  const lines = contactLines(design);
  const inline = lines.filter((line) => line.key !== 'address').map((line) => line.content).join(`<span style="color:${FAINT};"> &bull; </span>`);
  const address = design.address ? `<div style="padding-top:4px;">${esc(design.address)}</div>` : '';
  return `<div style="${FONT}font-size:13px;line-height:20px;color:${MUTED};">${inline}${address}</div>`;
}

function nameBlock(design, { size = 18, upper = false } = {}) {
  const person = upper ? design.person.toUpperCase() : design.person;
  const role = [design.title, design.company].filter(Boolean);
  const roleHtml =
    design.title && design.company
      ? `<span style="font-weight:bold;font-style:italic;color:${MUTED};">${esc(design.title)},</span> <span style="font-style:italic;color:${FAINT};">${esc(design.company)}</span>`
      : role.map((part) => `<span style="font-style:italic;color:${MUTED};">${esc(part)}</span>`).join('');
  return `${person ? `<div style="${FONT}font-size:${size}px;line-height:${size + 6}px;font-weight:bold;color:${design.accent};">${esc(person)}</div>` : ''}${roleHtml ? `<div style="${FONT}font-size:13px;line-height:20px;">${roleHtml}</div>` : ''}`;
}

function socials(design, origin, shape, size) {
  const items = SOCIALS.filter((network) => design.social[network.id]).map(
    (network) => `<td style="padding:0 6px 0 0;"><a href="${esc(design.social[network.id])}" target="_blank" style="text-decoration:none;"><img src="${esc(`${origin}/sig/icons/${shape}-${network.id}.png`)}" width="${size}" height="${size}" alt="${network.label}" border="0" style="display:block;border:0;width:${size}px;height:${size}px;"></a></td>`,
  );
  return items.length === 0 ? '' : `<table ${TABLE} style="border-collapse:collapse;"><tbody><tr>${items.join('')}</tr></tbody></table>`;
}

function button(design) {
  if (!design.buttonLabel || !design.buttonUrl) return '';
  return `<table ${TABLE} style="border-collapse:collapse;"><tbody><tr><td bgcolor="${design.accent}" style="background-color:${design.accent};border-radius:20px;padding:9px 20px;"><a href="${esc(design.buttonUrl)}" target="_blank" style="${FONT}font-size:13px;line-height:16px;font-weight:bold;color:#ffffff;text-decoration:none;">${esc(design.buttonLabel)}</a></td></tr></tbody></table>`;
}

function banner(design, origin, width) {
  const image = picture(design.images.banner, width, origin, design.company || 'Banner');
  if (image === '') return '';
  return design.bannerLink ? `<a href="${esc(design.bannerLink)}" target="_blank" style="text-decoration:none;">${image}</a>` : image;
}

const disclaimer = (design) => (design.disclaimer ? `<div style="${FONT}font-size:11px;line-height:16px;font-style:italic;color:${FAINT};">${esc(design.disclaimer)}</div>` : '');
const greeting = (design, size = 26) => (design.greeting ? `<div style="${SCRIPT_FONT}font-size:${size}px;line-height:${size + 6}px;font-style:italic;color:${design.accent};">${esc(design.greeting)}</div>` : '');

/** A row holding `content`, skipped when there is none. */
const cell = (content, pad = 0) => (content === '' ? '' : `<tr><td style="padding:0 0 ${pad}px 0;">${content}</td></tr>`);

const shell = (rows, width = 540) =>
  `<table ${TABLE} width="${width}" style="border-collapse:collapse;width:${width}px;max-width:100%;${FONT}font-size:14px;line-height:1.45;color:${INK};"><tbody>${rows.join('')}</tbody></table>`;

/**
 * Two cells side by side with `gutter` between them (`divider` puts a rule in the gap). The `fill` cell takes the rest of
 * the row, so the other one keeps its own size and what sits inside the filling cell can run the full width.
 */
function columns(left, right, { gutter = 16, divider = false, fill = 'right' } = {}) {
  if (right === '') return left;
  const second = divider ? `border-left:1px solid ${LINE};padding:0 0 0 ${gutter}px;` : 'padding:0;';
  const wide = (side) => (fill === side ? ' width="100%"' : '');
  return `<table ${TABLE} width="100%" style="border-collapse:collapse;width:100%;"><tbody><tr><td valign="top"${wide('left')} style="padding:0 ${gutter}px 0 0;">${left}</td><td valign="top"${wide('right')} style="${second}">${right}</td></tr></tbody></table>`;
}

// ---- the templates ----------------------------------------------------------------------------------------------

function classic(design, origin) {
  const lead = picture(design.images.photo, 64, origin, design.person || 'Photo', 32) || picture(design.images.logo, 64, origin, design.company || 'Logo', 32);
  const head = lead
    ? `<table ${TABLE} style="border-collapse:collapse;"><tbody><tr><td valign="middle" style="padding:0 14px 0 0;">${lead}</td><td valign="middle" style="padding:0;">${nameBlock(design, { size: 20 })}</td></tr></tbody></table>`
    : nameBlock(design, { size: 20 });
  return shell([
    cell(head, 12),
    `<tr><td style="padding:0 0 12px 0;"><table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody>${rule(design.accent, 2)}</tbody></table></td></tr>`,
    cell(contactTable(design, 14), 12),
    cell(socials(design, origin, 'ci', 28), 12),
    cell(button(design), 12),
    cell(disclaimer(design)),
  ]);
}

function sidebar(design, origin) {
  const left = [nameBlock(design, { size: 20 }), contactTable(design, 13) && `<div style="padding-top:10px;">${contactTable(design, 13)}</div>`, socials(design, origin, 'sq', 26) && `<div style="padding-top:10px;">${socials(design, origin, 'sq', 26)}</div>`, button(design) && `<div style="padding-top:12px;">${button(design)}</div>`].filter(Boolean).join('');
  const photo = picture(design.images.photo, 112, origin, design.person || 'Photo', 14);
  const logo = picture(design.images.logo, 112, origin, design.company || 'Logo', photo ? 14 : 0);
  const right = [photo, logo].filter(Boolean).map((part, index) => `<div style="padding-top:${index === 0 ? 0 : 12}px;">${part}</div>`).join('');
  const rows = [cell(columns(left, right, { divider: true, gutter: 18, fill: 'left' }), 14)];
  if (design.disclaimer) rows.push(`<tr><td style="border-top:1px solid ${design.accent};padding:10px 0 0 0;">${disclaimer(design)}</td></tr>`);
  return shell(rows);
}

function signoff(design, origin) {
  const lead = picture(design.images.logo, 112, origin, design.company || 'Logo') || picture(design.images.photo, 112, origin, design.person || 'Photo', 8);
  const right = [nameBlock(design, { size: 20, upper: true }), `<div style="padding-top:6px;">${contactLine(design)}</div>`, socials(design, origin, 'sq', 24) && `<div style="padding-top:10px;">${socials(design, origin, 'sq', 24)}</div>`, button(design) && `<div style="padding-top:12px;">${button(design)}</div>`].join('');
  const rows = [cell(greeting(design), 10), cell(lead ? columns(lead, right, { gutter: 16, divider: true }) : right, 12)];
  if (design.disclaimer) rows.push(`<tr><td style="border-top:1px solid ${LINE};padding:10px 0 0 0;">${disclaimer(design)}</td></tr>`);
  return shell(rows);
}

function bannerTemplate(design, origin) {
  const lead = picture(design.images.logo, 128, origin, design.company || 'Logo', 64) || picture(design.images.photo, 128, origin, design.person || 'Photo', 64);
  const right = [nameBlock(design, { size: 20 }), contactTable(design, 13) && `<div style="padding-top:8px;">${contactTable(design, 13)}</div>`, socials(design, origin, 'ci', 26) && `<div style="padding-top:10px;">${socials(design, origin, 'ci', 26)}</div>`, button(design) && `<div style="padding-top:12px;">${button(design)}</div>`].join('');
  return shell([cell(greeting(design), 10), cell(lead ? columns(lead, right, { divider: true, gutter: 16 }) : right, 14), cell(banner(design, origin, 540), 12), cell(disclaimer(design))]);
}

function split(design, origin) {
  const icons = socials(design, origin, 'sq', 26);
  const head = `<table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody><tr><td valign="bottom" style="padding:0;">${nameBlock(design, { size: 20 })}</td><td valign="bottom" align="right" style="padding:0;">${icons}</td></tr></tbody></table>`;
  const lead = picture(design.images.logo, 120, origin, design.company || 'Logo', 12) || picture(design.images.photo, 120, origin, design.person || 'Photo', 12);
  const body = `<table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody><tr><td valign="top" style="padding:0;">${contactTable(design, 13)}${button(design) ? `<div style="padding-top:12px;">${button(design)}</div>` : ''}</td>${lead ? `<td valign="top" align="right" style="padding:0 0 0 16px;">${lead}</td>` : ''}</tr></tbody></table>`;
  return shell([cell(head, 8), `<tr><td style="padding:0 0 12px 0;"><table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody>${rule(design.accent, 2)}</tbody></table></td></tr>`, cell(body, 12), cell(banner(design, origin, 540), 12), cell(disclaimer(design))]);
}

function profile(design, origin) {
  const photo = picture(design.images.photo, 112, origin, design.person || 'Photo', 56);
  const mainLogo = !photo ? picture(design.images.logo, 112, origin, design.company || 'Logo') : '';
  const badge = photo ? picture(design.images.logo, 48, origin, design.company || 'Logo', 24) : '';
  const head = `<table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody><tr><td valign="top" style="padding:0;">${nameBlock(design, { size: 22 })}</td>${badge ? `<td valign="top" align="right" style="padding:0 0 0 12px;">${badge}</td>` : ''}</tr></tbody></table>`;
  const right = [head, `<div style="padding:8px 0 0 0;"><table ${TABLE} width="100%" style="border-collapse:collapse;"><tbody>${rule(design.accent, 1)}</tbody></table></div>`, `<div style="padding-top:8px;">${contactTable(design, 13)}</div>`, socials(design, origin, 'ci', 26) && `<div style="padding-top:10px;">${socials(design, origin, 'ci', 26)}</div>`, button(design) && `<div style="padding-top:12px;">${button(design)}</div>`].join('');
  return shell([cell(columns(photo || mainLogo, right, { gutter: 16 }), 12), cell(banner(design, origin, 540), 12), cell(disclaimer(design))]);
}

const BUILDERS = { classic, sidebar, signoff, banner: bannerTemplate, split, profile };

/**
 * The signature HTML for a design.
 * @param {object} design a normalised design
 * @param {string} origin the address of this site, for example https://mail.example.com (no trailing slash)
 */
export function buildSignature(design, origin) {
  return BUILDERS[design.template](design, origin.replace(/\/+$/, ''));
}
