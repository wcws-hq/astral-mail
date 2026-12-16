import { buildZip } from './zip-build.ts';

/** Spreadsheet files for the mock server and the preview tests: a real small .xlsx (two sheets, shared strings, dates) and a tricky CSV. */

const DAY_MS = 86_400_000;
/** The serial number a spreadsheet stores for a calendar day (1900 date system). */
export const serialOf = (year: number, month: number, day: number): number => (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / DAY_MS;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export const SAMPLE_SHARED_STRINGS = ['Date', 'Region', 'Units', 'Revenue', 'Paid', 'Lisbon', 'Porto', 'Faro', 'Name', 'Note', 'Zoë Müller', 'Line one\nLine two', '東京 launch', '<b>not bold</b> & "quoted"'];

const sharedStrings = `${XML}<sst ${MAIN} count="${SAMPLE_SHARED_STRINGS.length}" uniqueCount="${SAMPLE_SHARED_STRINGS.length}">${SAMPLE_SHARED_STRINGS.map((text) => `<si><t xml:space="preserve">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</t></si>`).join('')}</sst>`;

const styles = `${XML}<styleSheet ${MAIN}><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="#,##0.00&quot; EUR&quot;"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`;

function salesRows(): string {
  const regions = [5, 6, 7];
  const rows = [`<row r="1">${['A', 'B', 'C', 'D', 'E'].map((column, index) => `<c r="${column}1" t="s"><v>${index}</v></c>`).join('')}</row>`];
  for (let index = 0; index < 12; index += 1) {
    const r = index + 2;
    const date = serialOf(2026, 1 + index, 5);
    const style = index % 2 === 0 ? 1 : 2;
    rows.push(`<row r="${r}"><c r="A${r}" s="${style}"><v>${date}</v></c><c r="B${r}" t="s"><v>${regions[index % 3]}</v></c><c r="C${r}"><v>${40 + index * 7}</v></c><c r="D${r}" s="3"><f>C${r}*12.5</f><v>${(40 + index * 7) * 12.5}</v></c><c r="E${r}" t="b"><v>${index % 3 === 0 ? 0 : 1}</v></c></row>`);
  }
  rows.push('<row r="15"><c r="A15" t="inlineStr"><is><t>Total (inline string)</t></is></c><c r="C15" t="str"><f>SUM(C2:C13)</f><v>1326</v></c><c r="D15" t="e"><v>#DIV/0!</v></c><c r="F15"><v>0.1</v></c></row>');
  return rows.join('');
}

const peopleRows = `<row r="1"><c r="A1" t="s"><v>8</v></c><c r="B1" t="s"><v>9</v></c></row><row r="2"><c r="A2" t="s"><v>10</v></c><c r="B2" t="s"><v>11</v></c></row><row r="3"><c r="A3" t="s"><v>12</v></c><c r="B3" t="s"><v>13</v></c></row><row r="5"><c r="B5" s="2"><v>${serialOf(2026, 11, 14)}.75</v></c></row>`;

/** A small, valid .xlsx: sheet "Sales" (shared strings, dates in two formats, a boolean, a formula, an inline string, an error) and "People" (accents, a line break, CJK, markup shown as text), plus a hidden sheet. */
export function sampleXlsx(): Buffer {
  const parts: [string, string][] = [
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook ${MAIN} ${REL}><workbookPr date1904="0"/><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="People" sheetId="2" r:id="rId2"/><sheet name="Hidden" sheetId="3" state="hidden" r:id="rId3"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ['xl/sharedStrings.xml', sharedStrings],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', `${XML}<worksheet ${MAIN}><dimension ref="A1:F15"/><sheetData>${salesRows()}</sheetData><mergeCells count="1"><mergeCell ref="A15:B15"/></mergeCells></worksheet>`],
    ['xl/worksheets/sheet2.xml', `${XML}<worksheet ${MAIN}><sheetData>${peopleRows}</sheetData></worksheet>`],
    ['xl/worksheets/sheet3.xml', `${XML}<worksheet ${MAIN}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>secret</t></is></c></row></sheetData></worksheet>`],
  ];
  return buildZip(parts.map(([name, text]) => ({ name, data: Buffer.from(text), method: name.endsWith('.rels') ? 'store' : 'deflate' })));
}

/** A semicolon CSV with a byte order mark, quoted fields, a doubled quote, a line break inside quotes and accents. */
export const SAMPLE_CSV = '\uFEFFName;Company;Notes;Amount\r\n"Zoë Müller";"Müller; Söhne & Co";"Said ""yes""\r\nthen called back";1234,50\r\nBob;Acme;plain;99\r\n"東京 Taro";Tōkyō Ltd;"";7\r\n';
