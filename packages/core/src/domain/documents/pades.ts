import { createHash } from 'node:crypto';
import { SignPdf } from '@signpdf/signpdf';
import { Signer, SUBFILTER_ETSI_CADES_DETACHED } from '@signpdf/utils';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef } from 'pdf-lib';
import { inspectCertificate, verifySignedData, type CertInfo } from './cms';

/**
 * PAdES signatures (ETSI.CAdES.detached) written as incremental updates: the bytes already signed
 * are never touched, so every earlier signature stays valid. The update adds the signature
 * dictionary, an invisible signature field (zero-size widget with the Print flag, as PDF/A
 * requires), the AcroForm, and a classic cross-reference section whose trailer keeps the file
 * identifier. @signpdf fills the ByteRange and the CMS (built by the caller: the platform seal or
 * a professional's ICP-Brasil certificate at the PSC).
 */
export const SIGNATURE_PLACEHOLDER_BYTES = 16_384;
const BYTE_RANGE_PLACEHOLDER = '/ByteRange [0 /********** /********** /**********]';

export interface SignatureInfo {
  readonly name: string;
  readonly reason: string;
  readonly location: string;
  readonly contactInfo: string;
  readonly signingTime: Date;
}

const pdfDate = (d: Date) => `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
const text = (s: string) => PDFHexString.fromText(s).toString();

function lastStartXref(pdf: Buffer): number {
  const at = pdf.lastIndexOf('startxref');
  if (at < 0) throw new Error('pdf_without_xref');
  const value = Number.parseInt(pdf.subarray(at + 9, at + 40).toString('latin1').trim(), 10);
  if (!Number.isInteger(value)) throw new Error('pdf_without_xref');
  return value;
}

/** Adds an empty signature field and placeholder in an incremental update. */
export async function addSignaturePlaceholder(input: Buffer, info: SignatureInfo, placeholderBytes = SIGNATURE_PLACEHOLDER_BYTES): Promise<Buffer> {
  const base = input[input.length - 1] === 0x0a ? input : Buffer.concat([input, Buffer.from('\n')]);
  const doc = await PDFDocument.load(base, { updateMetadata: false });
  const ctx = doc.context;
  const rootRef = ctx.trailerInfo.Root as PDFRef;
  const infoRef = ctx.trailerInfo.Info as PDFRef | undefined;
  const idArray = ctx.trailerInfo.ID as PDFArray | undefined;
  const catalog = doc.catalog;
  const page = doc.getPage(0);
  let next = ctx.largestObjectNumber + 1;
  const sigNumber = next++;
  const widgetNumber = next++;
  const objects = new Map<number, string>();

  // The signature field's widget on the first page (zero size: invisible, printable).
  const existingAcro = catalog.get(PDFName.of('AcroForm'));
  const acroDict = existingAcro instanceof PDFRef ? ctx.lookup(existingAcro, PDFDict) : existingAcro instanceof PDFDict ? existingAcro : null;
  const existingFields = acroDict?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  const fieldCount = existingFields?.size() ?? 0;
  objects.set(
    sigNumber,
    `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${SUBFILTER_ETSI_CADES_DETACHED} ${BYTE_RANGE_PLACEHOLDER} /Contents <${'0'.repeat(placeholderBytes * 2)}> /M (${pdfDate(info.signingTime)}) /Name ${text(info.name)} /Reason ${text(info.reason)} /Location ${text(info.location)} /ContactInfo ${text(info.contactInfo)} >>`,
  );
  objects.set(widgetNumber, `<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 0 0] /F 4 /T ${text(`Assinatura ${fieldCount + 1}`)} /V ${sigNumber} 0 R /P ${page.ref.objectNumber} ${page.ref.generationNumber} R >>`);

  const fields = [...(existingFields?.asArray() ?? []).map((f) => f.toString()), `${widgetNumber} 0 R`].join(' ');
  const acro = `<< /Fields [${fields}] /SigFlags 3 >>`;
  if (existingAcro instanceof PDFRef) {
    objects.set(existingAcro.objectNumber, acro);
  } else {
    const acroNumber = next++;
    objects.set(acroNumber, acro);
    const updatedCatalog = catalog.clone(ctx);
    updatedCatalog.set(PDFName.of('AcroForm'), PDFRef.of(acroNumber));
    objects.set(rootRef.objectNumber, updatedCatalog.toString());
  }

  // The page lists the widget among its annotations.
  const annots = page.node.get(PDFName.of('Annots'));
  if (annots instanceof PDFRef) {
    const arr = ctx.lookup(annots, PDFArray).clone(ctx);
    arr.push(PDFRef.of(widgetNumber));
    objects.set(annots.objectNumber, arr.toString());
  } else {
    const updatedPage = page.node.clone(ctx);
    const arr = annots instanceof PDFArray ? annots.clone(ctx) : ctx.obj([]);
    arr.push(PDFRef.of(widgetNumber));
    updatedPage.set(PDFName.of('Annots'), arr);
    objects.set(page.ref.objectNumber, updatedPage.toString());
  }

  // Incremental section: objects, cross-reference table (one subsection per object), trailer.
  const parts: Buffer[] = [base];
  let offset = base.length;
  const offsets = new Map<number, number>();
  for (const [num, body] of [...objects.entries()].sort((a, b) => a[0] - b[0])) {
    const chunk = Buffer.from(`${num} 0 obj\n${body}\nendobj\n`, 'latin1');
    offsets.set(num, offset);
    parts.push(chunk);
    offset += chunk.length;
  }
  const xrefAt = offset;
  const rows = [...offsets.entries()].map(([num, off]) => `${num} 1\n${String(off).padStart(10, '0')} 00000 n\r\n`).join('');
  const firstId = idArray?.get(0)?.toString() ?? `<${createHash('md5').update(base).digest('hex')}>`;
  const newId = `<${createHash('sha256').update(base).update(String(sigNumber)).digest('hex').slice(0, 32)}>`;
  const trailer = `trailer\n<< /Size ${next} /Root ${rootRef.toString()}${infoRef ? ` /Info ${infoRef.toString()}` : ''} /ID [${firstId} ${newId}] /Prev ${lastStartXref(base)} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  parts.push(Buffer.from(`xref\n${rows}${trailer}`, 'latin1'));
  return Buffer.concat(parts);
}

/** Produces the CMS for the signed byte ranges (digest → signed attributes → signature). */
export type CmsProducer = (signedContent: Buffer) => Promise<Buffer>;

class CallbackSigner extends Signer {
  constructor(private readonly produce: CmsProducer) {
    super();
  }
  override async sign(pdfBuffer: Buffer): Promise<Buffer> {
    return this.produce(pdfBuffer);
  }
}

/** Adds one PAdES signature to the PDF (incremental update). */
export async function signPdf(pdf: Buffer, info: SignatureInfo, produce: CmsProducer): Promise<Buffer> {
  const withPlaceholder = await addSignaturePlaceholder(pdf, info);
  // The signed revision ends exactly at %%EOF (the byte range covers the whole file).
  return new SignPdf().sign(withPlaceholder, new CallbackSigner(produce));
}

export interface FoundSignature {
  readonly byteRange: [number, number, number, number];
  readonly cms: Buffer;
  /** The range covers the whole file as it was when this signature was applied. */
  readonly coversRevision: boolean;
}

/** Every signature in the file, in order, with its byte range and CMS. */
export function findSignatures(pdf: Buffer): FoundSignature[] {
  const out: FoundSignature[] = [];
  const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  const text = pdf.toString('latin1');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const br = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
    if (br[0] !== 0 || br[1] <= 0 || br[2] <= br[1] || br[2] + br[3] > pdf.length) continue;
    const hex = pdf.subarray(br[1] + 1, br[2] - 1).toString('latin1');
    const raw = Buffer.from(hex, 'hex');
    // The DER length (the placeholder is zero-padded).
    const len = raw[1]! & 0x80 ? 2 + (raw[1]! & 0x7f) + raw.subarray(2, 2 + (raw[1]! & 0x7f)).reduce((n, b) => n * 256 + b, 0) : 2 + raw[1]!;
    const end = br[2] + br[3];
    // A revision ends with %%EOF (optionally followed by an end-of-line).
    const tail = pdf.subarray(Math.max(0, end - 7), end).toString('latin1');
    out.push({ byteRange: br, cms: raw.subarray(0, len), coversRevision: /%%EOF\s*$/.test(tail) });
  }
  return out;
}

export interface VerifiedSignature {
  readonly index: number;
  readonly valid: boolean;
  readonly reason: string | null;
  readonly signer: CertInfo | null;
  readonly coversWholeFile: boolean;
}

/** Verifies every signature (digest over its byte range, signature value, PAdES attributes). */
export function verifyPdfSignatures(pdf: Buffer): VerifiedSignature[] {
  return findSignatures(pdf).map((s, index) => {
    const [a, b, c, d] = s.byteRange;
    const content = Buffer.concat([pdf.subarray(a, a + b), pdf.subarray(c, c + d)]);
    const r = verifySignedData(s.cms, content);
    const trailing = pdf.subarray(c + d).toString('latin1');
    const coversWholeFile = /^\s*$/.test(trailing);
    if (!r.ok) return { index, valid: false, reason: r.reason, signer: null, coversWholeFile };
    if (!r.parsed.hasSigningCertificateV2) return { index, valid: false, reason: 'not_pades', signer: r.parsed.signer, coversWholeFile };
    if (!s.coversRevision) return { index, valid: false, reason: 'range_not_revision', signer: r.parsed.signer, coversWholeFile };
    return { index, valid: true, reason: null, signer: r.parsed.signer, coversWholeFile };
  });
}

export { inspectCertificate };
