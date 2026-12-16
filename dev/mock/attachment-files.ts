import { readFileSync } from 'node:fs';
import { SAMPLE_CSV, sampleXlsx } from './sheet-samples.ts';
import { para, run, sampleDocx, sampleOds, sampleOdp, sampleOdt, samplePptx, sampleXls } from './office-samples.ts';
import { buildXls } from './xls-build.ts';
import { buildZip } from './zip-build.ts';

/** File contents the mail mock serves for attachments, so the preview viewer has something real to show (dev only). */

// eslint-disable-next-line security/detect-non-literal-fs-filename -- only called with the fixed names of the files in ./assets
const asset = (name: string): Buffer => readFileSync(new URL(`./assets/${name}`, import.meta.url));

/** A one page PDF with `title` on it, with a valid cross-reference table so browsers' viewers accept it. */
function pdfBytes(title: string): Buffer {
  const safe = title.replace(/[^\x20-\xff]/g, '?').replace(/[()\\]/g, '');
  const content = `BT /F1 28 Tf 72 700 Td (${safe}) Tj ET BT /F1 12 Tf 72 660 Td (Sample page from the Astral Mail mock server.) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A zip holding the named files, stored without compression: enough to look like a .docx or .zip on disk. */
const zipBytes = (files: Record<string, string>): Buffer => buildZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text), method: 'store' as const })));

/** Half a second of a 440 Hz tone as 16-bit mono PCM in a WAV file. */
function wavBytes(): Buffer {
  const rate = 8000;
  const samples = rate / 2;
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * index) / rate) * 9000), index * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const NOTES = `Meeting notes, Thursday\n\n- Review the launch checklist\n- Agree the final palette\n- <b>Not bold</b> & <script>alert(1)</script> stay plain text here\n\n${'The quick brown fox jumps over the lazy dog. '.repeat(40)}\n`;
const CSV = ['Quarter,Revenue,Costs', ...Array.from({ length: 40 }, (_unused, index) => `Q${(index % 4) + 1} 20${10 + Math.floor(index / 4)},${12_000 + index * 731},${8000 + index * 402}`)].join('\n');
const BIG_LOG = Array.from({ length: 40_000 }, (_unused, index) => `2026-11-14T10:${String(index % 60).padStart(2, '0')}:00Z INFO request ${index} handled in ${index % 97} ms`).join('\n');

/** The bytes the mock serves for an attachment, chosen by its name. */
export function attachmentBytes(filename: string): { type: string; body: Buffer } {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  switch (extension) {
    case 'pdf': return { type: 'application/pdf', body: pdfBytes(filename) };
    case 'jpg': return { type: 'image/jpeg', body: asset('sample.jpg') };
    case 'svg': return { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#3a6fd9"/><circle cx="160" cy="100" r="60" fill="#e8734a"/><script>alert(1)</script></svg>') };
    case 'wav': return { type: 'audio/wav', body: wavBytes() };
    case 'mp4': return { type: 'video/mp4', body: asset('sample.mp4') };
    case 'txt': return { type: 'text/plain; charset=utf-8', body: Buffer.from(NOTES) };
    case 'log': return { type: 'text/plain; charset=utf-8', body: Buffer.from(BIG_LOG) };
    case 'csv': return { type: 'text/csv; charset=utf-8', body: Buffer.from(filename.toLowerCase().includes('contacts') ? SAMPLE_CSV : CSV) };
    case 'xlsx': return { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: sampleXlsx() };
    case 'docx': {
      const name = filename.toLowerCase();
      const body = name.includes('broken')
        ? Buffer.from('PK\u0003\u0004 this is not really a zip file')
        : name.includes('long')
          ? sampleDocx({ body: Array.from({ length: 5200 }, (_unused, index) => para(run(`Paragraph ${index + 1}: the quick brown fox jumps over the lazy dog.`))).join('') })
          : sampleDocx();
      return { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body };
    }
    case 'pptx': return { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', body: samplePptx() };
    case 'ods': return { type: 'application/vnd.oasis.opendocument.spreadsheet', body: sampleOds() };
    case 'odt': return { type: 'application/vnd.oasis.opendocument.text', body: sampleOdt() };
    case 'odp': return { type: 'application/vnd.oasis.opendocument.presentation', body: sampleOdp() };
    case 'xls': {
      const name = filename.toLowerCase();
      const body = name.includes('protected')
        ? buildXls({ encrypted: true, sheets: [{ name: 'Sheet1', cells: [] }] })
        : name.includes('excel 95')
          ? buildXls({ version: 0x0500, streamName: 'Book', sheets: [{ name: 'Sheet1', cells: [] }] })
          : sampleXls();
      return { type: 'application/vnd.ms-excel', body };
    }
    case 'zip': return { type: 'application/zip', body: zipBytes({ 'readme.txt': 'hello' }) };
    case 'ics': return { type: 'text/calendar', body: Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n') };
    default: return { type: 'application/octet-stream', body: Buffer.alloc(2048, 65) };
  }
}
