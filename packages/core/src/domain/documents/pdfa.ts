import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFHexString, PDFName, PDFString, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { BRAND_NAME } from '@af/config/brand';
import { srgbIccProfile } from './icc';

/**
 * PDF/A-2b rendering (ISO 19005-2, level B) with pdf-lib: every font embedded (Inter for text,
 * Cardo for titles — both SIL Open Font License, subset per document), an sRGB output intent,
 * XMP metadata (pdfaid part 2, conformance B) matching the document information dictionary, a
 * file identifier and a classic cross-reference table (incremental signatures append to it).
 * No encryption, transparency, JavaScript or external content.
 */
export type Weight = 'regular' | 'semibold' | 'title' | 'titleItalic';

export interface Block {
  readonly kind: 'heading' | 'paragraph' | 'bullets';
  readonly text?: string;
  readonly items?: readonly string[];
}

export interface PdfMeta {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly documentId: string;
  readonly createdAt: Date;
  readonly language: string;
}

export interface DocumentModel {
  readonly meta: PdfMeta;
  readonly header: { readonly name: string; readonly lines: readonly string[] };
  readonly title: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  readonly blocks: readonly Block[];
  readonly closing: string | null;
  readonly signers: readonly { readonly role: string; readonly name: string; readonly method: string }[];
  readonly signersTitle: string;
  /** Footer text with `{page}` and `{pages}`. */
  readonly footer: string;
}

export interface EvidenceModel {
  readonly meta: PdfMeta;
  readonly modifiedAt: Date;
  readonly title: string;
  readonly intro: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly note: string;
  readonly footer: string;
}

// ── Fonts ─────────────────────────────────────────────────────────────────────────────
const require = createRequire(import.meta.url);
const INTER_SUBSETS = ['latin', 'latin-ext', 'vietnamese', 'greek', 'greek-ext', 'cyrillic', 'cyrillic-ext'];
const CARDO_SUBSETS = ['latin', 'latin-ext', 'greek', 'greek-ext'];
const FILES: Record<Weight, string[]> = {
  regular: INTER_SUBSETS.map((s) => `@fontsource/inter/files/inter-${s}-400-normal.woff`),
  semibold: INTER_SUBSETS.map((s) => `@fontsource/inter/files/inter-${s}-600-normal.woff`),
  title: [...CARDO_SUBSETS.map((s) => `@fontsource/cardo/files/cardo-${s}-400-normal.woff`), ...INTER_SUBSETS.map((s) => `@fontsource/inter/files/inter-${s}-400-normal.woff`)],
  titleItalic: [...CARDO_SUBSETS.map((s) => `@fontsource/cardo/files/cardo-${s}-400-italic.woff`), ...INTER_SUBSETS.map((s) => `@fontsource/inter/files/inter-${s}-400-normal.woff`)],
};

interface FontFile {
  readonly path: string;
  readonly bytes: Buffer;
  readonly has: (cp: number) => boolean;
}
const fontFiles = new Map<string, FontFile>();
function fontFile(path: string): FontFile {
  let f = fontFiles.get(path);
  if (!f) {
    const bytes = readFileSync(require.resolve(path));
    const parsed = fontkit.create(bytes) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
    f = { path, bytes, has: (cp) => parsed.hasGlyphForCodePoint(cp) };
    fontFiles.set(path, f);
  }
  return f;
}

/** The fonts of one document: each file embedded (subset) only when a character needs it. */
class Fonts {
  private readonly embedded = new Map<string, PDFFont>();
  constructor(private readonly doc: PDFDocument) {}

  private fileFor(weight: Weight, cp: number): FontFile | null {
    for (const path of FILES[weight]) {
      const f = fontFile(path);
      if (f.has(cp)) return f;
    }
    return null;
  }

  /** Embeds every font the texts need (call before laying them out). */
  async prepare(texts: Iterable<[Weight, string]>): Promise<void> {
    for (const [weight, text] of texts) {
      for (const ch of text) {
        const f = this.fileFor(weight, ch.codePointAt(0)!) ?? fontFile(FILES[weight][0]!);
        if (!this.embedded.has(f.path)) this.embedded.set(f.path, await this.doc.embedFont(f.bytes, { subset: true }));
      }
    }
  }

  /** Splits a text into runs of one font each (characters no font covers become "?"). */
  runs(text: string, weight: Weight): { font: PDFFont; text: string }[] {
    const out: { font: PDFFont; text: string }[] = [];
    for (const ch of text) {
      const file = this.fileFor(weight, ch.codePointAt(0)!);
      const font = file ? this.embedded.get(file.path) : undefined;
      const glyph = font ? ch : '?';
      const use = font ?? this.embedded.get(FILES[weight][0]!)!;
      const last = out[out.length - 1];
      if (last && last.font === use) out[out.length - 1] = { font: use, text: last.text + glyph };
      else out.push({ font: use, text: glyph });
    }
    return out;
  }

  width(text: string, weight: Weight, size: number): number {
    return this.runs(text, weight).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
  }

  draw(page: PDFPage, text: string, weight: Weight, size: number, x: number, y: number, color = INK): void {
    let cx = x;
    for (const r of this.runs(text, weight)) {
      page.drawText(r.text, { x: cx, y, size, font: r.font, color });
      cx += r.font.widthOfTextAtSize(r.text, size);
    }
  }
}

// ── Layout ────────────────────────────────────────────────────────────────────────────
const A4: [number, number] = [595.28, 841.89];
const MARGIN_X = 56;
const TOP = A4[1] - 60;
const BOTTOM = 70;
const WIDTH = A4[0] - MARGIN_X * 2;
const INK = rgb(0x16 / 255, 0x17 / 255, 0x1c / 255);
const MUTED = rgb(0x77 / 255, 0x73 / 255, 0x7e / 255);
const LINE = rgb(0xe7 / 255, 0xe0 / 255, 0xd8 / 255);

/** Greedy line breaking on spaces; words longer than the line are broken by characters. */
export function wrap(fonts: Pick<Fonts, 'width'>, text: string, weight: Weight, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (fonts.width(candidate, weight, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      let rest = word;
      while (fonts.width(rest, weight, size) > width) {
        let n = rest.length - 1;
        while (n > 1 && fonts.width(rest.slice(0, n), weight, size) > width) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

class Cursor {
  page: PDFPage;
  y = TOP;
  readonly pages: PDFPage[] = [];
  constructor(
    private readonly doc: PDFDocument,
    readonly fonts: Fonts,
  ) {
    this.page = this.newPage();
  }

  private newPage(): PDFPage {
    const p = this.doc.addPage(A4);
    this.pages.push(p);
    this.y = TOP;
    return p;
  }

  ensure(height: number): void {
    if (this.y - height < BOTTOM) this.page = this.newPage();
  }

  text(text: string, weight: Weight, size: number, opts: { color?: ReturnType<typeof rgb>; indent?: number; gapAfter?: number; bullet?: boolean } = {}): void {
    const indent = opts.indent ?? 0;
    const lineHeight = size * 1.45;
    const lines = wrap(this.fonts, text, weight, size, WIDTH - indent);
    lines.forEach((line, i) => {
      this.ensure(lineHeight);
      this.y -= lineHeight;
      if (opts.bullet && i === 0) this.fonts.draw(this.page, '•', weight, size, MARGIN_X + indent - 11, this.y, opts.color ?? INK);
      this.fonts.draw(this.page, line, weight, size, MARGIN_X + indent, this.y, opts.color ?? INK);
    });
    this.y -= opts.gapAfter ?? 0;
  }

  rule(gap = 10): void {
    this.ensure(gap * 2);
    this.y -= gap;
    this.page.drawLine({ start: { x: MARGIN_X, y: this.y }, end: { x: MARGIN_X + WIDTH, y: this.y }, thickness: 0.6, color: LINE });
    this.y -= gap;
  }

  space(h: number): void {
    this.y -= h;
  }
}

function footers(fonts: Fonts, pages: PDFPage[], template: string): void {
  pages.forEach((p, i) => {
    const text = template.replace('{page}', String(i + 1)).replace('{pages}', String(pages.length));
    p.drawLine({ start: { x: MARGIN_X, y: 48 }, end: { x: MARGIN_X + WIDTH, y: 48 }, thickness: 0.4, color: LINE });
    fonts.draw(p, text, 'regular', 7.5, MARGIN_X, 36, MUTED);
  });
}

// ── PDF/A plumbing ────────────────────────────────────────────────────────────────────
const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmpDate = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function xmpPacket(meta: PdfMeta, modifiedAt: Date): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<dc:format>application/pdf</dc:format>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(meta.title)}</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>${xmlEscape(meta.author)}</rdf:li></rdf:Seq></dc:creator>
<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(meta.subject)}</rdf:li></rdf:Alt></dc:description>
<dc:language><rdf:Bag><rdf:li>${xmlEscape(meta.language)}</rdf:li></rdf:Bag></dc:language>
<xmp:CreateDate>${xmpDate(meta.createdAt)}</xmp:CreateDate>
<xmp:ModifyDate>${xmpDate(modifiedAt)}</xmp:ModifyDate>
<xmp:MetadataDate>${xmpDate(modifiedAt)}</xmp:MetadataDate>
<xmp:CreatorTool>${xmlEscape(BRAND_NAME)}</xmp:CreatorTool>
<pdf:Producer>${xmlEscape(BRAND_NAME)}</pdf:Producer>
<xmpMM:DocumentID>uuid:${meta.documentId}</xmpMM:DocumentID>
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Info dictionary, XMP metadata, sRGB output intent, language and file identifier. */
function applyPdfA(doc: PDFDocument, meta: PdfMeta, modifiedAt: Date, firstId?: string): void {
  doc.setTitle(meta.title, { showInWindowTitleBar: true });
  doc.setAuthor(meta.author);
  doc.setSubject(meta.subject);
  doc.setCreator(BRAND_NAME);
  doc.setProducer(BRAND_NAME);
  doc.setCreationDate(meta.createdAt);
  doc.setModificationDate(modifiedAt);
  doc.setLanguage(meta.language);
  const ctx = doc.context;
  const metadata = ctx.stream(Buffer.from(xmpPacket(meta, modifiedAt), 'utf8'), { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(metadata));
  if (!doc.catalog.has(PDFName.of('OutputIntents'))) {
    const icc = ctx.register(ctx.flateStream(srgbIccProfile(), { N: 3 }));
    const intent = ctx.register(
      ctx.obj({ Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'), RegistryName: PDFString.of('http://www.color.org'), Info: PDFString.of('sRGB IEC61966-2.1'), DestOutputProfile: icc }),
    );
    doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([intent]));
  }
  const current = createHash('sha256').update(`${meta.documentId}:${modifiedAt.toISOString()}`).digest('hex').slice(0, 32);
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(firstId ?? current), PDFHexString.of(current)]);
}

async function save(doc: PDFDocument): Promise<Buffer> {
  // Classic cross-reference table (no object streams): incremental signatures append to it.
  return Buffer.from(await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }));
}

/** Renders an issued document (its content frozen at issuance) as PDF/A-2b. */
export async function renderDocumentPdf(model: DocumentModel): Promise<Buffer> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const fonts = new Fonts(doc);
  const texts: [Weight, string][] = [
    ['title', model.header.name],
    ['regular', model.header.lines.join(' ')],
    ['title', model.title],
    ...model.facts.flatMap((f): [Weight, string][] => [['regular', f.label], ['semibold', f.value]]),
    ...model.blocks.flatMap((b): [Weight, string][] => (b.kind === 'heading' ? [['semibold', b.text ?? '']] : [['regular', [b.text ?? '', ...(b.items ?? [])].join(' ') + '•']])),
    ['regular', model.closing ?? ''],
    ['semibold', model.signersTitle],
    ...model.signers.flatMap((s): [Weight, string][] => [['regular', `${s.role} ${s.method}`], ['semibold', s.name]]),
    ['regular', `${model.footer}0123456789`],
  ];
  await fonts.prepare(texts);
  const c = new Cursor(doc, fonts);
  c.text(model.header.name, 'title', 15);
  for (const line of model.header.lines) c.text(line, 'regular', 8.5, { color: MUTED });
  c.rule(12);
  c.text(model.title, 'title', 19, { gapAfter: 8 });
  for (const f of model.facts) {
    const label = `${f.label}: `;
    c.ensure(14);
    c.y -= 13;
    fonts.draw(c.page, label, 'regular', 9.5, MARGIN_X, c.y, MUTED);
    const lw = fonts.width(label, 'regular', 9.5);
    const lines = wrap(fonts, f.value, 'semibold', 9.5, WIDTH - lw);
    lines.forEach((line, i) => {
      if (i > 0) {
        c.ensure(13);
        c.y -= 13;
      }
      fonts.draw(c.page, line, 'semibold', 9.5, MARGIN_X + lw, c.y);
    });
  }
  c.rule(12);
  for (const b of model.blocks) {
    if (b.kind === 'heading') {
      c.ensure(40);
      c.space(6);
      c.text(b.text ?? '', 'semibold', 11, { gapAfter: 2 });
    } else if (b.kind === 'paragraph') {
      c.text(b.text ?? '', 'regular', 10, { gapAfter: 6 });
    } else {
      if (b.text) c.text(b.text, 'regular', 10, { gapAfter: 2 });
      for (const item of b.items ?? []) c.text(item, 'regular', 10, { indent: 14, bullet: true, gapAfter: 2 });
      c.space(4);
    }
  }
  if (model.closing) {
    c.space(8);
    c.text(model.closing, 'regular', 10, { gapAfter: 6 });
  }
  if (model.signers.length) {
    c.ensure(40 + model.signers.length * 34);
    c.rule(10);
    c.text(model.signersTitle, 'semibold', 10, { gapAfter: 4 });
    for (const s of model.signers) {
      c.text(s.name, 'semibold', 10);
      c.text(`${s.role} · ${s.method}`, 'regular', 8.5, { color: MUTED, gapAfter: 8 });
    }
  }
  footers(fonts, c.pages, model.footer);
  applyPdfA(doc, model.meta, model.meta.createdAt);
  return save(doc);
}

/**
 * Appends the evidence page of the patient's electronic signature to an unsigned document (the
 * content pages are kept byte for byte; only the page tree, metadata and identifier change).
 */
export async function appendEvidencePage(pdf: Buffer, model: EvidenceModel): Promise<Buffer> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  const firstId = idOf(doc);
  const fonts = new Fonts(doc);
  await fonts.prepare([
    ['title', model.title],
    ['regular', `${model.intro} ${model.note} ${model.footer}0123456789`],
    ...model.rows.flatMap((r): [Weight, string][] => [['regular', r.label], ['semibold', r.value]]),
  ]);
  const before = doc.getPageCount();
  const c = new Cursor(doc, fonts);
  c.text(model.title, 'title', 18, { gapAfter: 6 });
  c.text(model.intro, 'regular', 9.5, { color: MUTED, gapAfter: 4 });
  c.rule(8);
  for (const r of model.rows) {
    c.text(r.label, 'regular', 8.5, { color: MUTED });
    c.text(r.value, 'semibold', 9.5, { gapAfter: 6 });
  }
  c.rule(8);
  c.text(model.note, 'regular', 8.5, { color: MUTED });
  c.pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN_X, y: 48 }, end: { x: MARGIN_X + WIDTH, y: 48 }, thickness: 0.4, color: LINE });
    fonts.draw(p, model.footer.replace('{page}', String(before + i + 1)).replace('{pages}', String(before + c.pages.length)), 'regular', 7.5, MARGIN_X, 36, MUTED);
  });
  applyPdfA(doc, model.meta, model.modifiedAt, firstId ?? undefined);
  return save(doc);
}

function idOf(doc: PDFDocument): string | null {
  const id = doc.context.trailerInfo.ID as unknown;
  const first = (id as { get?: (i: number) => unknown } | undefined)?.get?.(0);
  return first instanceof PDFHexString ? first.asString() : null;
}
