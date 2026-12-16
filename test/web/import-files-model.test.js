import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeCalendar, describeContacts, readCandidates, resultText, stripLeading, uploadFailure, uploadFile } from '../../web/js/views/import/files-model.js';

const VCARD = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Bo\r\nEND:VCARD\r\n';
const ICS = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:1\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:2\r\nEND:VEVENT\r\nBEGIN:VTODO\r\nUID:3\r\nEND:VTODO\r\nBEGIN:VJOURNAL\r\nEND:VJOURNAL\r\nEND:VCALENDAR\r\n';
const MAX = 5 * 1024 * 1024;

/** A zip that stores its files uncompressed, which is all the reader needs for a test. */
function zipOf(files) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    locals.push(new Uint8Array(local.buffer), nameBytes, data);
    centrals.push(new Uint8Array(central.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(files).length, true);
  end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, directory, true);
  end.setUint32(16, offset, true);
  return new Blob([...locals, ...centrals, new Uint8Array(end.buffer)]);
}

describe('stripLeading', () => {
  it('drops a byte order mark and blank lines so the file starts with BEGIN:', () => {
    assert.equal(stripLeading('\uFEFF\r\n\n  BEGIN:VCARD\r\n'), 'BEGIN:VCARD\r\n');
    assert.equal(stripLeading('BEGIN:VCARD'), 'BEGIN:VCARD');
  });
});

describe('counting', () => {
  it('counts vCards', () => {
    assert.deepEqual(describeContacts(VCARD), { count: 2, preview: 'about 2 contacts' });
    assert.equal(describeContacts('BEGIN:VCARD\nEND:VCARD\n').preview, 'about 1 contact');
  });

  it('counts LDIF entries', () => {
    assert.equal(describeContacts('dn: cn=Ada\ncn: Ada\n\ndn: cn=Bo\ncn: Bo\n').count, 2);
  });

  it('finds nothing in text that is not a card file', () => {
    assert.deepEqual(describeContacts('hello'), { count: 0, preview: null });
  });

  it('counts events and tasks and ignores journals', () => {
    assert.deepEqual(describeCalendar(ICS), { count: 3, preview: '2 events and 1 task' });
    assert.equal(describeCalendar('BEGIN:VCALENDAR\nBEGIN:VEVENT\nEND:VEVENT\nEND:VCALENDAR').preview, '1 event');
    assert.deepEqual(describeCalendar('BEGIN:VCALENDAR\nBEGIN:VJOURNAL\nEND:VJOURNAL\nEND:VCALENDAR'), { count: 0, preview: null });
  });
});

describe('readCandidates', () => {
  it('previews a good file and strips what SOGo cannot read', async () => {
    const [entry] = await readCandidates('contacts', [new File([`\uFEFF\n${VCARD}`], 'google.vcf')], MAX);
    assert.equal(entry.problem, null);
    assert.equal(entry.preview, 'about 2 contacts');
    assert.ok(entry.text.startsWith('BEGIN:VCARD'));
    const file = uploadFile(entry);
    assert.equal(file.name, 'google.vcf');
    assert.ok((await file.text()).startsWith('BEGIN:VCARD'));
  });

  it('flags a file that has no contacts in it', async () => {
    const [entry] = await readCandidates('contacts', [new File(['just text'], 'notes.vcf')], MAX);
    assert.equal(entry.problem, 'This does not look like a vCard file.');
    assert.equal(entry.text, null);
  });

  it('flags a wrong type and a file over the limit', async () => {
    const [wrong, big] = await readCandidates('calendar', [new File(['x'], 'photo.png'), new File([ICS], 'big.ics')], 10);
    assert.equal(wrong.problem, 'Choose an .ics, .ical or .zip file.');
    assert.match(big.problem, /larger than the 0 MB/);
  });

  it('takes the calendar files out of a zip and skips the rest', async () => {
    const zip = zipOf({ 'Takeout/Calendar/me@gmail.com.ics': ICS, 'Takeout/Calendar/Holidays.ics': `\uFEFF${ICS}`, 'Takeout/readme.txt': 'hi', '__MACOSX/._Holidays.ics': 'junk' });
    const entries = await readCandidates('calendar', [new File([zip], 'takeout.zip')], MAX);
    assert.deepEqual(entries.map((entry) => entry.name), ['takeout.zip: me@gmail.com.ics', 'takeout.zip: Holidays.ics']);
    assert.ok(entries.every((entry) => entry.problem === null && entry.preview === '2 events and 1 task'));
    assert.equal(uploadFile(entries[1]).name, 'Holidays.ics');
  });

  it('says so when a zip holds nothing useful or is not a zip', async () => {
    const empty = await readCandidates('contacts', [new File([zipOf({ 'a.txt': 'x' })], 'a.zip')], MAX);
    assert.match(empty[0].problem, /holds no \.vcf files/);
    const broken = await readCandidates('contacts', [new File(['not a zip at all, really'], 'b.zip')], MAX);
    assert.match(broken[0].problem, /could not be opened/);
  });
});

describe('result wording', () => {
  it('words what SOGo imported', () => {
    assert.equal(resultText('contacts', 312), '312 contacts imported');
    assert.equal(resultText('contacts', 1), '1 contact imported');
    assert.equal(resultText('calendar', 48), '48 events and tasks imported');
    assert.equal(resultText('calendar', 0), '0 imported: SOGo found nothing it could read');
  });

  it('puts a failed upload in plain language', () => {
    assert.equal(uploadFailure({ status: 507 }), 'The file is larger than this server accepts.');
    assert.equal(uploadFailure(new Error('The webmail server is not reachable.')), 'The webmail server is not reachable.');
    assert.equal(uploadFailure('x'), 'The upload failed. Try again.');
  });
});
