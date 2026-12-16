import { crc32, deflateSync } from 'node:zlib';
import { buildXls, rkInteger, rkDouble, type XlsCell } from './xls-build.ts';
import { buildZip } from './zip-build.ts';

/** Word, PowerPoint, OpenDocument and older Excel files for the mock server and the preview tests: small, real, and built by hand. */

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A PNG of a diagonal gradient between two colours, made with node's own deflate. */
export function pngBytes(width = 96, height = 64, from: [number, number, number] = [58, 111, 217], to: [number, number, number] = [232, 115, 74]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const t = (x / width + y / height) / 2;
      for (let channel = 0; channel < 3; channel += 1) raw[y * (width * 3 + 1) + 1 + x * 3 + channel] = Math.round((from[channel] ?? 0) + ((to[channel] ?? 0) - (from[channel] ?? 0)) * t);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A zip of the parts given; when a name comes twice the last one wins, which is how a test replaces a part of a sample. */
const zipOf = (parts: [string, string | Buffer][], storeFirst = false): Buffer => {
  const byName = new Map(parts.map(([name, data]) => [name, data] as const));
  return buildZip([...byName].map(([name, data], index) => ({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data), ...(storeFirst && index === 0 ? { method: 'store' as const } : {}) })));
};

// ---------------------------------------------------------------------------------- .docx

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A run with optional formatting: `r('text', 'bi')` is bold italic; u underline, s strikethrough. */
export const run = (text: string, flags = ''): string => `<w:r>${flags === '' ? '' : `<w:rPr>${flags.includes('b') ? '<w:b/>' : ''}${flags.includes('i') ? '<w:i/>' : ''}${flags.includes('u') ? '<w:u w:val="single"/>' : ''}${flags.includes('s') ? '<w:strike/>' : ''}</w:rPr>`}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
export const para = (content: string, props = ''): string => `<w:p>${props === '' ? '' : `<w:pPr>${props}</w:pPr>`}${content}</w:p>`;
const style = (id: string): string => `<w:pStyle w:val="${id}"/>`;
const listProps = (numId: number, level: number): string => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`;
const cellOf = (text: string, props = ''): string => `<w:tc>${props === '' ? '' : `<w:tcPr>${props}</w:tcPr>`}${para(run(text))}</w:tc>`;

const DOCX_STYLES = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:b/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
<w:style w:type="paragraph" w:styleId="Insight"><w:name w:val="Insight"/><w:basedOn w:val="Heading2"/><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`;

const DOCX_NUMBERING = `${XML}<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const drawing = (id: string, alt: string): string => `<w:r><w:drawing><wp:inline><wp:extent cx="1143000" cy="762000"/><wp:docPr id="1" name="Picture 1" descr="${escapeXml(alt)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

export interface DocxOptions {
  /** Replaces the body: the content of <w:body>. */
  body?: string;
  /** Extra parts, and relationships (the Id and the XML of each Relationship element) for word/_rels/document.xml.rels. */
  parts?: [string, string | Buffer][];
  relationships?: string[];
}

export const DOCX_HYPERLINK = 'https://example.com/launch-plan';

const sampleBody = (): string => [
  para(run('Lisbon launch plan'), style('Title')),
  para(run('Quarterly planning'), style('Heading1')),
  para(run('Plain text, ') + run('bold', 'b') + run(', ') + run('italic', 'i') + run(', ') + run('underlined', 'u') + run(', ') + run('struck through', 's') + run(' and ') + run('all four', 'bius') + run('.')),
  para(`<w:hyperlink r:id="rIdLink">${run('Open the launch plan')}</w:hyperlink>${run(' and ')}<w:hyperlink r:id="rIdBad">${run('a hostile link')}</w:hyperlink>${run('.')}`),
  para(run('Checklist'), style('Insight')),
  para(run('Book the venue'), listProps(1, 0)),
  para(run('Confirm the caterer'), listProps(1, 0)),
  para(run('Vegetarian options'), listProps(1, 1)),
  para(run('First step'), listProps(2, 0)),
  para(run('Detail a'), listProps(2, 1)),
  para(run('Detail b'), listProps(2, 1)),
  para(run('Second step'), listProps(2, 0)),
  `<w:tbl><w:tr>${cellOf('Region')}${cellOf('Units')}${cellOf('Revenue')}</w:tr>`
    + `<w:tr>${cellOf('Lisbon')}${cellOf('Combined cells', '<w:gridSpan w:val="2"/>')}</w:tr>`
    + `<w:tr>${cellOf('Porto', '<w:vMerge w:val="restart"/>')}${cellOf('18')}${cellOf('225')}</w:tr>`
    + `<w:tr>${cellOf('', '<w:vMerge/>')}${cellOf('21')}${cellOf('262')}</w:tr></w:tbl>`,
  para(drawing('rIdImage', 'Gradient sample picture')),
  para(run('Line one') + '<w:r><w:br/></w:r>' + run('Line two after a break')),
  `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`,
  para(run('Appendix'), style('Heading2')),
  para(run('<b>not bold</b> & <script>alert(1)</script> are shown as text. Zoë Müller, 東京, 😀.')),
  para(run('Hidden words', 'b').replace('<w:b/>', '<w:vanish/>')),
].join('');

/** A small, valid .docx: a title, headings, formatted runs, links, bullet and numbered lists, a table with merged cells, a picture, a page break and hostile text. */
export function sampleDocx({ body, parts = [], relationships = [] }: DocxOptions = {}): Buffer {
  return zipOf([
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', `${XML}<w:document ${W}><w:body>${body ?? sampleBody()}<w:sectPr/></w:body></w:document>`],
    ['word/_rels/document.xml.rels', `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rIdNum" Type="${REL}/numbering" Target="numbering.xml"/><Relationship Id="rIdLink" Type="${REL}/hyperlink" Target="${DOCX_HYPERLINK}" TargetMode="External"/><Relationship Id="rIdBad" Type="${REL}/hyperlink" Target="javascript:alert(document.cookie)" TargetMode="External"/><Relationship Id="rIdImage" Type="${REL}/image" Target="media/image1.png"/><Relationship Id="rIdRemote" Type="${REL}/image" Target="https://tracker.example/pixel.png" TargetMode="External"/>${relationships.join('')}</Relationships>`],
    ['word/styles.xml', DOCX_STYLES],
    ['word/numbering.xml', DOCX_NUMBERING],
    ['word/media/image1.png', pngBytes()],
    ['word/header1.xml', `${XML}<w:hdr ${W}><w:p><w:r><w:t>HEADER TEXT SHOULD NOT SHOW</w:t></w:r></w:p></w:hdr>`],
    ...parts,
  ]);
}

// ---------------------------------------------------------------------------------- .pptx

const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const apara = (text: string, { bold = false, level = 0, bullet = '' }: { bold?: boolean; level?: number; bullet?: string } = {}): string => `<a:p><a:pPr lvl="${level}">${bullet}</a:pPr><a:r><a:rPr lang="en-US"${bold ? ' b="1"' : ''}/><a:t>${escapeXml(text)}</a:t></a:r></a:p>`;
const shape = (placeholder: string, paragraphs: string): string => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Shape"/><p:cNvSpPr/><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paragraphs}</p:txBody></p:sp>`;
const slideXml = (shapes: string): string => `${XML}<p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`;

export interface PptxOptions {
  /** Slides as the shapes inside each spTree, instead of the sample's three. */
  slides?: string[];
  parts?: [string, string | Buffer][];
  slideRelationships?: Record<number, string[]>;
}

export const pptxShape = shape;
export const pptxParagraph = apara;

/** A small, valid .pptx of three slides: a title slide with notes, bullets with a picture and a slide number, and a table. */
export function samplePptx({ slides, parts = [], slideRelationships = {} }: PptxOptions = {}): Buffer {
  const shapes = slides ?? [
    shape('<p:ph type="ctrTitle"/>', apara('Lisbon launch')) + shape('<p:ph type="subTitle" idx="1"/>', apara('Plan for the autumn season')),
    shape('<p:ph type="body" idx="1"/>', apara('Goals for the quarter', { bold: true }) + apara('Open the second studio', { level: 1 }) + apara('Hire two designers', { level: 1 }) + apara('Ship the new site', { bullet: '<a:buAutoNum type="arabicPeriod"/>' }) + apara('Review prices', { bullet: '<a:buAutoNum type="arabicPeriod"/>' }))
      + shape('<p:ph type="title"/>', apara('Goals'))
      + shape('<p:ph type="sldNum" idx="12"/>', apara('2'))
      + `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Picture 9" descr="Gradient on a slide"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImage"/></p:blipFill><p:spPr/></p:pic>`,
    shape('<p:ph type="title"/>', apara('Budget'))
      + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody>${apara('Item')}</a:txBody></a:tc><a:tc><a:txBody>${apara('Cost')}</a:txBody></a:tc></a:tr><a:tr><a:tc gridSpan="2"><a:txBody>${apara('Studio fit-out and equipment')}</a:txBody></a:tc><a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
      + shape('', apara('A loose text box with <script>alert(1)</script> as text')),
  ];
  const notes = `${XML}<p:notes ${P}><p:cSld><p:spTree>${shape('<p:ph type="sldImg"/>', '<a:p/>')}${shape('<p:ph type="body" idx="1"/>', apara('Remember to thank the venue team.') + apara('Second note line'))}${shape('<p:ph type="sldNum"/>', apara('1'))}</p:spTree></p:cSld></p:notes>`;
  const slideParts: [string, string | Buffer][] = shapes.map((content, index) => [`ppt/slides/slide${index + 1}.xml`, slideXml(content)]);
  const slideRels: [string, string | Buffer][] = shapes.map((_content, index) => [`ppt/slides/_rels/slide${index + 1}.xml.rels`, `${XML}<Relationships xmlns="${PKG_REL}">${index === 0 ? `<Relationship Id="rIdNotes" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>` : ''}<Relationship Id="rIdImage" Type="${REL}/image" Target="../media/image1.png"/><Relationship Id="rIdRemote" Type="${REL}/image" Target="https://tracker.example/pixel.png" TargetMode="External"/>${(slideRelationships[index + 1] ?? []).join('')}</Relationships>`]);
  return zipOf([
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`],
    ['ppt/presentation.xml', `${XML}<p:presentation ${P}><p:sldIdLst>${shapes.map((_content, index) => `<p:sldId id="${256 + index}" r:id="rIdSlide${index + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', `${XML}<Relationships xmlns="${PKG_REL}">${shapes.map((_content, index) => `<Relationship Id="rIdSlide${index + 1}" Type="${REL}/slide" Target="slides/slide${index + 1}.xml"/>`).join('')}</Relationships>`],
    ...slideParts,
    ...slideRels,
    ['ppt/notesSlides/notesSlide1.xml', notes],
    ['ppt/media/image1.png', pngBytes(120, 80, [30, 160, 120], [240, 200, 60])],
    ...parts,
  ]);
}

// ---------------------------------------------------------------------------------- OpenDocument

const ODF_NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';
export const ODF_MIME = {
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

/** An OpenDocument zip: the mimetype first and stored, then content.xml and the other parts. */
export function odfZip(kind: keyof typeof ODF_MIME, contentXml: string, extra: [string, string | Buffer][] = [], mimetype: string = ODF_MIME[kind]): Buffer {
  return zipOf([
    ['mimetype', mimetype],
    ['content.xml', contentXml],
    ['META-INF/manifest.xml', `${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mimetype}"/></manifest:manifest>`],
    ...extra,
  ], true);
}

const cellString = (text: string): string => `<table:table-cell office:value-type="string"><text:p>${escapeXml(text)}</text:p></table:table-cell>`;
const cellFloat = (value: number, shown = String(value)): string => `<table:table-cell office:value-type="float" office:value="${value}"><text:p>${escapeXml(shown)}</text:p></table:table-cell>`;
const cellDate = (iso: string, shown: string): string => `<table:table-cell office:value-type="date" office:date-value="${iso}"><text:p>${shown}</text:p></table:table-cell>`;

export const odsContent = (tables: string): string => `${XML}<office:document-content ${ODF_NS}><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
export const odsRow = (cells: string, repeat = 1): string => `<table:table-row${repeat > 1 ? ` table:number-rows-repeated="${repeat}"` : ''}>${cells}</table:table-row>`;
export const odsCell = { string: cellString, float: cellFloat, date: cellDate };

/** A small, valid .ods: a "Sales" sheet (text, numbers, dates, a boolean, repeated rows and columns, a comment that is not shown) and a "Notes" sheet with markup shown as text. */
export function sampleOds(): Buffer {
  const sales = [
    odsRow(['Date', 'Region', 'Units', 'Revenue', 'Paid'].map(cellString).join('')),
    odsRow(cellDate('2026-01-05', '05/01/2026') + cellString('Lisbon') + cellFloat(40) + cellFloat(500, '€500.00') + '<table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell>'),
    odsRow(cellDate('2026-02-05', '05/02/2026') + cellString('Porto') + cellFloat(47) + cellFloat(587.5, '€587.50') + '<table:table-cell office:value-type="boolean" office:boolean-value="false"><text:p>FALSE</text:p></table:table-cell>'),
    odsRow(`<table:table-cell office:value-type="string"><text:p>Total</text:p><office:annotation><text:p>comment text is not shown</text:p></office:annotation></table:table-cell><table:covered-table-cell/>${cellFloat(87)}`),
    odsRow(`<table:table-cell table:number-columns-repeated="3" office:value-type="string"><text:p>x</text:p></table:table-cell>`, 3),
    // What LibreOffice writes at the end of every sheet: about a million empty rows, in one element.
    odsRow('<table:table-cell table:number-columns-repeated="1024"/>', 1048000),
  ].join('');
  const notes = [
    odsRow(cellString('Name') + cellString('Note')),
    odsRow(cellString('Zoë Müller') + '<table:table-cell office:value-type="string"><text:p>Two<text:s text:c="3"/>spaces</text:p></table:table-cell>'),
    odsRow(cellString('東京 launch') + cellString('<b>not bold</b> & <script>alert(1)</script>')),
  ].join('');
  return odfZip('ods', odsContent(`<table:table table:name="Sales">${sales}</table:table><table:table table:name="Notes">${notes}</table:table><table:table table:name="Hidden" table:display="false">${odsRow(cellString('secret'))}</table:table>`));
}

const ODT_STYLES = '<office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="T2" style:family="text"><style:text-properties fo:font-style="italic" style:text-underline-style="solid"/></style:style><style:style style:name="T3" style:family="text"><style:text-properties style:text-line-through-style="solid"/></style:style><style:style style:name="Pbreak" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style><text:list-style style:name="Numbers"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style><text:list-style style:name="Bullets"><text:list-level-style-bullet text:level="1"/></text:list-style></office:automatic-styles>';

/** A small, valid .odt: a title, headings, bold, italic, underline and strikethrough spans, a link, bullet and numbered lists, a table, a picture, a page break, and a comment and a footnote that are not shown. */
export function sampleOdt(): Buffer {
  const body = [
    '<text:p text:style-name="Title">Lisbon launch plan</text:p>',
    '<text:h text:outline-level="1">Quarterly planning</text:h>',
    '<text:p>Plain, <text:span text:style-name="T1">bold</text:span>, <text:span text:style-name="T2">italic and underlined</text:span>, <text:span text:style-name="T3">struck</text:span> and <text:a xlink:href="https://example.com/odt-plan">a link</text:a> and <text:a xlink:href="javascript:alert(1)">a hostile link</text:a>.</text:p>',
    '<text:p text:style-name="P1">A bold paragraph<text:line-break/>after a line break<office:annotation><text:p>comment text is not shown</text:p></office:annotation><text:note text:note-class="footnote"><text:note-body><text:p>footnote text is not shown</text:p></text:note-body></text:note></text:p>',
    '<text:list text:style-name="Bullets"><text:list-item><text:p>Book the venue</text:p></text:list-item><text:list-item><text:p>Confirm the caterer</text:p><text:list><text:list-item><text:p>Vegetarian options</text:p></text:list-item></text:list></text:list-item></text:list>',
    '<text:list text:style-name="Numbers"><text:list-item><text:p>First step</text:p></text:list-item><text:list-item><text:p>Second step</text:p></text:list-item></text:list>',
    '<table:table table:name="Table1"><table:table-row><table:table-cell><text:p>Region</text:p></table:table-cell><table:table-cell><text:p>Units</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>Combined cells</text:p></table:table-cell><table:covered-table-cell/></table:table-row></table:table>',
    '<text:p><draw:frame draw:name="Picture"><draw:image xlink:href="Pictures/image1.png"/><svg:title>Gradient sample picture</svg:title></draw:frame>A picture</text:p>',
    '<text:p><draw:frame><draw:image xlink:href="https://tracker.example/pixel.png"/></draw:frame>A remote picture that is never fetched</text:p>',
    '<text:h text:outline-level="2" text:style-name="Pbreak">Appendix</text:h>',
    '<text:p>&lt;b&gt;not bold&lt;/b&gt; &amp; &lt;script&gt;alert(1)&lt;/script&gt; are shown as text. Zoë Müller, 東京.</text:p>',
  ].join('');
  return odfZip('odt', `${XML}<office:document-content ${ODF_NS}>${ODT_STYLES}<office:body><office:text>${body}</office:text></office:body></office:document-content>`, [['Pictures/image1.png', pngBytes()]]);
}

const odpFrame = (role: string, content: string): string => `<draw:frame${role === '' ? '' : ` presentation:class="${role}"`}><draw:text-box>${content}</draw:text-box></draw:frame>`;

/** A small, valid .odp: a title slide, a slide with bullets and a picture, and speaker notes on the first. */
export function sampleOdp(): Buffer {
  const slides = [
    `<draw:page draw:name="page1">${odpFrame('title', '<text:p>Lisbon launch</text:p>')}${odpFrame('subtitle', '<text:p>Plan for the autumn season</text:p>')}<presentation:notes>${odpFrame('notes', '<text:p>Remember to thank the venue team.</text:p>')}</presentation:notes></draw:page>`,
    `<draw:page draw:name="page2">${odpFrame('outline', '<text:list><text:list-item><text:p>Open the second studio</text:p></text:list-item><text:list-item><text:p>Hire two designers</text:p></text:list-item></text:list>')}${odpFrame('title', '<text:p>Goals</text:p>')}<draw:frame><draw:image xlink:href="Pictures/image1.png"/><svg:desc>Gradient on a slide</svg:desc></draw:frame></draw:page>`,
  ].join('');
  return odfZip('odp', `${XML}<office:document-content ${ODF_NS}><office:body><office:presentation>${slides}</office:presentation></office:body></office:document-content>`, [['Pictures/image1.png', pngBytes(120, 80, [30, 160, 120], [240, 200, 60])]]);
}

// ---------------------------------------------------------------------------------- .xls

const sstCell = (row: number, col: number, text: string, xf?: number): XlsCell => ({ t: 'str', row, col, text, ...(xf === undefined ? {} : { xf }) });
const serial = (year: number, month: number, day: number): number => (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000;

/** A small, valid BIFF8 .xls: a "Sales" sheet (shared strings, numbers, RK numbers, dates in three formats, a boolean, formulas with number and text results, an error) and a "People" sheet with accents, CJK and markup shown as text. */
export function sampleXls(): Buffer {
  const sales: XlsCell[] = [
    ...['Date', 'Region', 'Units', 'Revenue', 'Paid'].map((text, col) => sstCell(0, col, text)),
  ];
  const regions = ['Lisbon', 'Porto', 'Faro'];
  for (let index = 0; index < 8; index += 1) {
    const row = index + 1;
    sales.push({ t: 'num', row, col: 0, value: serial(2026, 1 + index, 5), xf: index % 2 === 0 ? 16 : 19 });
    sales.push(sstCell(row, 1, regions[index % 3] ?? ''));
    sales.push({ t: 'rk', row, col: 2, rk: rkInteger(40 + index * 7) });
    sales.push({ t: 'formula', row, col: 3, value: (40 + index * 7) * 12.5 });
    sales.push({ t: 'bool', row, col: 4, value: index % 3 !== 0 });
  }
  sales.push({ t: 'formula', row: 10, col: 0, value: 'Total (formula text)' }, { t: 'rk', row: 10, col: 2, rk: rkDouble(0.5, true) }, { t: 'err', row: 10, col: 3, code: 0x07 }, { t: 'num', row: 10, col: 4, value: 0.1 + 0.2 });
  sales.push({ t: 'num', row: 11, col: 0, value: serial(2026, 11, 14) + 0.75, xf: 17 }, { t: 'mulrk', row: 11, col: 2, rks: [rkInteger(1), rkInteger(2), rkInteger(3)] }, { t: 'blank', row: 11, col: 1 });
  const people: XlsCell[] = [
    sstCell(0, 0, 'Name'), sstCell(0, 1, 'Note'),
    sstCell(1, 0, 'Zoë Müller'), { t: 'label', row: 1, col: 1, text: 'Inline label' },
    sstCell(2, 0, '東京 launch'), sstCell(2, 1, '<b>not bold</b> & <script>alert(1)</script>'),
  ];
  return buildXls({ formats: [{ id: 164, code: 'yyyy\\-mm\\-dd' }], sheets: [{ name: 'Sales', cells: sales }, { name: 'People', cells: people }, { name: 'Hidden', hidden: true, cells: [sstCell(0, 0, 'secret')] }] });
}
