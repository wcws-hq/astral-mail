import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanCss } from '../../web/js/views/mail/sanitize.js';
import { isOwnSignaturePicture } from '../../web/js/views/mail/editor-images.js';
import { safeStyle } from '../../web/js/views/mail/style-allowlist.js';
import { MAX_DESIGNS, SOCIALS, TEMPLATES, buildSignature, designProblem, designsUsing, emptyDesign, normalizeDesign, normalizeDesigns, normalizeUrl, removeDesign, upsertDesign, withoutPicture } from '../../web/js/views/signature/templates.js';
import { PICTURE_TYPES, pictureProblem, targetSize } from '../../web/js/views/signature/image-upload.js';
import { reachableByRecipients } from '../../web/js/views/signature/origin.js';

const ORIGIN = 'https://mail.example.com';
const path = (digit) => `/sig/i/${digit.repeat(32)}.png`;

function fullDesign(template) {
  return normalizeDesign({
    id: 'g1',
    label: 'Work',
    template,
    accent: '#0F3D6B',
    person: 'John Doe',
    title: 'CEO',
    company: 'Acme',
    website: 'www.acme.com',
    phone: '1 (709) 667 890',
    email: 'john@acme.com',
    address: "123 Main St, St. John's, NL, A1B 2C3",
    greeting: 'Kind regards,',
    disclaimer: 'No employee is authorized to conclude any binding agreement by email.',
    buttonLabel: 'Book a meeting',
    buttonUrl: 'https://acme.com/meet',
    bannerLink: 'https://acme.com',
    social: Object.fromEntries(SOCIALS.map((network) => [network.id, `https://${network.id}.com/acme`])),
    images: { logo: { path: path('a'), w: 400, h: 200 }, photo: { path: path('b'), w: 360, h: 360 }, banner: { path: path('c'), w: 1080, h: 240 } },
  });
}

const styles = (markup) => [...markup.matchAll(/ style="([^"]*)"/g)].map((match) => match[1]);
const declarations = (style) => style.split(';').filter((part) => part.trim() !== '').length;

describe('signature templates', () => {
  for (const { id } of TEMPLATES) {
    it(`${id} is built for mail programs: tables and inline styles, hosted pictures, nothing that needs a browser`, () => {
      const markup = buildSignature(fullDesign(id), ORIGIN);
      assert.match(markup, /^<table /);
      assert.doesNotMatch(markup, /<svg|<script|<style|<link|<iframe|javascript:|data:|url\(|expression|position\s*:|class=|undefined|null/i);
      const sources = [...markup.matchAll(/ src="([^"]*)"/g)].map((match) => match[1]);
      assert.ok(sources.length >= 2, 'pictures are present');
      for (const source of sources) assert.ok(source.startsWith(`${ORIGIN}/sig/`), source);
      for (const image of markup.matchAll(/<img [^>]*>/g)) {
        assert.match(image[0], /width="\d+"/);
        assert.match(image[0], /height="\d+"/);
        assert.match(image[0], /alt="[^"]+"/, 'a picture that is blocked still says what it was');
      }
      for (const word of ['John Doe', 'CEO', 'Acme', 'www.acme.com', '1 (709) 667 890', 'john@acme.com', 'Book a meeting', 'binding agreement']) assert.ok(markup.toLowerCase().includes(word.toLowerCase()), `${word} is text, readable without pictures`);
    });

    it(`${id}: every inline style survives the composer and the signature editor unchanged`, () => {
      for (const style of styles(buildSignature(fullDesign(id), ORIGIN))) {
        assert.equal(declarations(safeStyle(style)), declarations(style), `composer would drop part of: ${style}`);
        assert.equal(cleanCss(style, false).css, style, `signature editor would change: ${style}`);
      }
    });

    it(`${id} still reads well with only an email address and no pictures`, () => {
      const markup = buildSignature(normalizeDesign({ id: 'g2', template: id, email: 'solo@example.com' }), ORIGIN);
      assert.ok(markup.includes('solo@example.com'));
      assert.doesNotMatch(markup, /<img|undefined|null/);
    });
  }

  it('escapes what the person typed and keeps unsafe addresses out of links', () => {
    const design = normalizeDesign({ id: 'g3', template: 'classic', person: '<img src=x onerror=alert(1)>', title: '"><script>', website: 'javascript:alert(1)', buttonLabel: 'Go', buttonUrl: 'javascript:alert(1)', social: { x: 'javascript:alert(1)', linkedin: 'https://linkedin.com/in/a"onmouseover="x' } });
    const markup = buildSignature(design, ORIGIN);
    assert.doesNotMatch(markup, /<img src=x|<script|javascript:|"onmouseover=/);
    assert.ok(markup.includes('&lt;img src=x'));
    assert.doesNotMatch(markup, /sig\/icons\/\w+-x\.png/, 'a network with an unusable address is left out');
    assert.doesNotMatch(markup, />Go</, 'a button without a usable link is left out');
  });

  it('shows phone numbers as telephone links and websites without the scheme', () => {
    const markup = buildSignature(fullDesign('classic'), ORIGIN);
    assert.ok(markup.includes('href="tel:17096678' + '90"'));
    assert.ok(markup.includes('href="https://www.acme.com/"'));
    assert.ok(markup.includes('>www.acme.com<'));
  });

  it('never makes a picture larger than it is', () => {
    const design = normalizeDesign({ id: 'g4', template: 'classic', person: 'A', images: { logo: { path: path('a'), w: 20, h: 10 } } });
    assert.match(buildSignature(design, ORIGIN), /width="20" height="10"/);
  });
});

describe('signature designs', () => {
  it('cleans what is stored: unknown template, bad colour, bad addresses, foreign pictures', () => {
    const design = normalizeDesign({ id: 'x', template: 'nope', accent: 'red', email: 'not an address', website: 'ftp://x.com', images: { logo: { path: 'https://evil.example/a.png', w: 10, h: 10 }, photo: { path: '/sig/i/../../etc.png', w: 10, h: 10 }, banner: { path: path('d'), w: 0, h: 10 } } });
    assert.equal(design.template, TEMPLATES[0].id);
    assert.equal(design.accent, '#0f3d6b');
    assert.equal(design.email, '');
    assert.equal(design.website, '');
    assert.deepEqual(design.images, {});
  });

  it('drops entries without an id, repeated ids and anything past the limit', () => {
    const many = Array.from({ length: MAX_DESIGNS + 3 }, (_, index) => ({ id: `d${index}`, label: `n${index}` }));
    assert.equal(normalizeDesigns([null, 'x', { label: 'no id' }, { id: 'a' }, { id: 'a' }]).length, 1);
    assert.equal(normalizeDesigns(many).length, MAX_DESIGNS);
    assert.deepEqual(normalizeDesigns('nope'), []);
  });

  it('adds, replaces and removes by id', () => {
    const a = normalizeDesign({ id: 'a', label: 'A' });
    const b = normalizeDesign({ id: 'b', label: 'B' });
    const list = upsertDesign(upsertDesign([], a), b);
    assert.deepEqual(upsertDesign(list, { ...a, label: 'A2' }).map((entry) => entry.label), ['A2', 'B']);
    assert.deepEqual(removeDesign(list, 'a').map((entry) => entry.id), ['b']);
  });

  it('checks a design before it is saved', () => {
    const base = { ...emptyDesign({ person: 'Ann', email: 'ann@example.com' }), id: 'new', label: 'Mine' };
    assert.equal(designProblem(base, []), '');
    assert.match(designProblem({ ...base, label: ' ' }, []), /name/i);
    assert.match(designProblem(base, [{ ...base, id: 'other', label: 'MINE' }]), /already/);
    assert.match(designProblem({ ...base, person: '', email: '' }, []), /at least/);
    const full = Array.from({ length: MAX_DESIGNS }, (_, index) => ({ ...base, id: `d${index}`, label: `L${index}` }));
    assert.match(designProblem(base, full), /up to/);
    assert.equal(designProblem({ ...full[0], label: 'Renamed' }, full), '', 'editing a saved design is not adding one');
  });

  it('turns bare addresses into https links and refuses the rest', () => {
    assert.equal(normalizeUrl('acme.com/x'), 'https://acme.com/x');
    assert.equal(normalizeUrl(' http://acme.com '), 'http://acme.com/');
    for (const bad of ['', 'javascript:alert(1)', 'data:text/html,x', 'https://user:pw@acme.com', 'localhost', 'a b.com', `https://a.com/${'x'.repeat(400)}`, 5]) assert.equal(normalizeUrl(bad), '', String(bad));
  });
});

describe('composer style filter', () => {
  it('keeps look-and-feel properties', () => {
    assert.equal(safeStyle('color:#222222;padding:0 14px 0 0;border-top:1px solid #d4d7dc;font-family:Arial,Helvetica,sans-serif;width:540px;color:rgb(1, 2, 3)'), 'color:#222222;padding:0 14px 0 0;border-top:1px solid #d4d7dc;font-family:Arial,Helvetica,sans-serif;width:540px;color:rgb(1, 2, 3)');
  });

  it('drops anything that could overlay the page, load something or escape the editor', () => {
    for (const bad of [
      'position:fixed', 'position:absolute;top:0', 'float:left', 'z-index:99999', 'transform:scale(9)', 'overflow:visible',
      'background:url(https://evil.example/x.png)', 'background-image:url(x)', 'color:expression(alert(1))', 'behavior:url(x.htc)', '-moz-binding:url(x)',
      'width:100vw', 'height:100vh', 'width:99999px', 'margin-left:-9999px', 'padding:-5px', 'display:none', 'display:flex', 'font-family:a\\62 c',
      'color:red !important', 'content:"x"', 'filter:blur(2px)', 'cursor:pointer', 'width:calc(100% + 400px)',
    ]) {
      assert.equal(safeStyle(bad), '', bad);
    }
  });

  it('keeps the safe part of a mixed declaration list', () => {
    assert.equal(safeStyle('color:red;position:fixed;padding:4px;background:url(x)'), 'color:red;padding:4px');
    assert.equal(safeStyle('background-color:red;}body{x:y'), 'background-color:red');
    assert.equal(safeStyle(null), '');
    assert.equal(safeStyle(`color:red;${'x'.repeat(3000)}`), '');
  });
});

describe('own signature pictures', () => {
  it('recognises only this site\'s hosted pictures', () => {
    const origins = [ORIGIN];
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/sig/i/${'a'.repeat(32)}.png`, origins), true);
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/sig/icons/sq-x.png`, origins), true);
    assert.equal(isOwnSignaturePicture(`https://evil.example/sig/i/${'a'.repeat(32)}.png`, origins), false);
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/other/a.png`, origins), false);
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/sig/i/../x.png`, origins), false);
    assert.equal(isOwnSignaturePicture('/sig/i/a.png', origins), false);
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/sig/i/a.png`, []), false);
  });

  it('knows the page\'s address and the public one, so a signature made for the public address still shows while it is edited', () => {
    const origins = ['http://127.0.0.1:3917', ORIGIN];
    assert.equal(isOwnSignaturePicture(`${ORIGIN}/sig/i/${'a'.repeat(32)}.webp`, origins), true);
    assert.equal(isOwnSignaturePicture(`http://127.0.0.1:3917/sig/icons/ci-x.png`, origins), true);
    assert.equal(isOwnSignaturePicture(`https://other.example.com/sig/icons/ci-x.png`, origins), false);
  });
});

describe('the address pictures are fetched from', () => {
  it('builds every picture address from the one it is given, public and absolute', () => {
    const markup = buildSignature(fullDesign('classic'), 'https://webmail.example.org/');
    const sources = [...markup.matchAll(/ src="([^"]*)"/g)].map((match) => match[1]);
    assert.ok(sources.length > 0);
    for (const source of sources) assert.match(source, /^https:\/\/webmail\.example\.org\/sig\/(?:i\/[0-9a-f]{32}\.(?:png|jpg|gif|webp)|icons\/(?:sq|ci)-[a-z]+\.png)$/, source);
  });

  it('says whether recipients can reach an address', () => {
    for (const reachable of ['https://webmail.example.org', 'https://astramail.example.net:8443', 'https://203.0.113.9']) assert.equal(reachableByRecipients(reachable), true, reachable);
    for (const lost of ['http://webmail.example.org', 'https://localhost:3917', 'https://127.0.0.1', 'https://192.168.1.20', 'https://10.0.0.5', 'https://172.20.1.1', 'https://nas.local', 'https://mail', 'https://[::1]', 'not a url', '']) {
      assert.equal(reachableByRecipients(lost), false, lost);
    }
  });
});

describe('picture files', () => {
  const file = (name, type, size = 1000) => ({ name, type, size });

  it('takes PNG, JPEG, WebP and GIF, and only those', () => {
    assert.deepEqual(PICTURE_TYPES, ['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    for (const [name, type] of [['a.png', 'image/png'], ['a.jpg', 'image/jpeg'], ['a.jpeg', 'image/jpeg'], ['a.webp', 'image/webp'], ['a.gif', 'image/gif']]) assert.equal(pictureProblem(file(name, type)), '', name);
    assert.equal(pictureProblem(file('dropped.PNG', '')), '', 'a dropped file with no type is judged by its extension');
    for (const [name, type] of [['a.bmp', 'image/bmp'], ['a.tiff', 'image/tiff'], ['a.pdf', 'application/pdf'], ['a.txt', 'text/plain'], ['noextension', ''], ['a.heic', '']]) {
      assert.equal(pictureProblem(file(name, type)), 'Choose a PNG, JPEG, WebP or GIF picture.', name);
    }
  });

  it('refuses SVG by name and by type, with its own words', () => {
    for (const [name, type] of [['logo.svg', 'image/svg+xml'], ['logo.svg', ''], ['LOGO.SVGZ', 'image/png'], ['logo.png', 'image/svg+xml']]) {
      assert.match(pictureProblem(file(name, type)), /^SVG pictures are not accepted/, `${name} ${type}`);
    }
  });

  it('refuses a picture over 12 MB and takes one of exactly 12 MB', () => {
    assert.equal(pictureProblem(file('a.png', 'image/png', 12 * 1024 * 1024)), '');
    assert.equal(pictureProblem(file('a.png', 'image/png', 12 * 1024 * 1024 + 1)), 'That picture is larger than 12 MB.');
  });
});

describe('deleting a picture', () => {
  const design = (id, images) => normalizeDesign({ id, label: id, person: 'A', images });
  const shown = { path: path('a'), w: 100, h: 100 };
  const other = { path: path('b'), w: 100, h: 100 };

  it('finds the designs that show it', () => {
    const list = [design('one', { logo: shown }), design('two', { photo: other }), design('three', { logo: other, banner: shown })];
    assert.deepEqual(designsUsing(list, shown.path).map((entry) => entry.id), ['one', 'three']);
    assert.deepEqual(designsUsing(list, path('c')), []);
  });

  it('takes it out of every design and leaves the rest alone', () => {
    const list = [design('one', { logo: shown }), design('two', { photo: other }), design('three', { logo: other, banner: shown })];
    const next = withoutPicture(list, shown.path);
    assert.deepEqual(next.map((entry) => Object.keys(entry.images)), [[], ['photo'], ['logo']]);
    assert.equal(next[1], list[1], 'a design without it is the same object');
    assert.ok(list[0].images.logo, 'the list it was given is not changed');
    for (const entry of next) assert.doesNotMatch(buildSignature(entry, ORIGIN), new RegExp(shown.path));
  });
});

describe('picture sizes', () => {
  it('shrinks a logo to its longest side and never enlarges', () => {
    assert.deepEqual(targetSize('logo', 1600, 800), { w: 400, h: 200, sx: 0, sy: 0, sw: 1600, sh: 800 });
    assert.deepEqual(targetSize('logo', 100, 50), { w: 100, h: 50, sx: 0, sy: 0, sw: 100, sh: 50 });
  });

  it('crops a photo to a centred square', () => {
    assert.deepEqual(targetSize('photo', 1000, 600), { w: 360, h: 360, sx: 200, sy: 0, sw: 600, sh: 600 });
    assert.deepEqual(targetSize('photo', 200, 300), { w: 200, h: 200, sx: 0, sy: 50, sw: 200, sh: 200 });
  });

  it('fits a banner to the width', () => {
    assert.deepEqual(targetSize('banner', 2160, 480), { w: 1080, h: 240, sx: 0, sy: 0, sw: 2160, sh: 480 });
    assert.equal(targetSize('banner', 500, 100).w, 500);
  });
});
