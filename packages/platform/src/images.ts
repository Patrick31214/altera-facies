import sharp from 'sharp';

/**
 * Image pipeline: removes EXIF/GPS and other metadata, applies the orientation, and builds
 * AVIF and WebP derivatives at the widths the interface shows (law: images at the size shown).
 * JPEGs that are already upright are cleaned losslessly (metadata segments removed, ICC kept);
 * everything else is re-encoded at high quality without metadata.
 */
export interface ProcessedImage {
  readonly original: Buffer;
  readonly contentType: string;
  readonly width: number;
  readonly height: number;
  readonly derivatives: readonly { variant: string; contentType: string; body: Buffer; width: number; height: number }[];
}

sharp.concurrency(1);
sharp.cache(false);

/** Removes APP1 (EXIF/XMP), APP13 (IPTC/Photoshop) and COM segments; keeps JFIF, ICC (APP2) and Adobe (APP14). */
export function stripJpegMetadata(jpeg: Buffer): Buffer {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const out: Buffer[] = [jpeg.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= jpeg.length) {
    if (jpeg[i] !== 0xff) throw new Error('corrupt JPEG marker');
    const marker = jpeg[i + 1]!;
    if (marker === 0xda) {
      out.push(jpeg.subarray(i)); // start of scan: the rest is image data
      return Buffer.concat(out);
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(jpeg.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const length = jpeg.readUInt16BE(i + 2);
    const segment = jpeg.subarray(i, i + 2 + length);
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xec) || marker === 0xef;
    if (!drop) out.push(segment);
    i += 2 + length;
  }
  throw new Error('JPEG without image data');
}

export async function processImage(input: Buffer, widths: readonly number[]): Promise<ProcessedImage> {
  const meta = await sharp(input, { failOn: 'error', limitInputPixels: 100_000_000 }).metadata();
  if (!meta.width || !meta.height) throw new Error('image without dimensions');
  const upright = !meta.orientation || meta.orientation === 1;
  let original: Buffer;
  let contentType: string;
  if (meta.format === 'jpeg' && upright) {
    original = stripJpegMetadata(input);
    contentType = 'image/jpeg';
  } else if (meta.format === 'png') {
    original = await sharp(input).rotate().keepIccProfile().png({ compressionLevel: 9 }).toBuffer();
    contentType = 'image/png';
  } else if (meta.format === 'webp') {
    original = await sharp(input).rotate().keepIccProfile().webp({ quality: 95 }).toBuffer();
    contentType = 'image/webp';
  } else if (meta.format === 'heif') {
    original = await sharp(input).rotate().keepIccProfile().avif({ quality: 80 }).toBuffer();
    contentType = 'image/avif';
  } else {
    original = await sharp(input).rotate().keepIccProfile().jpeg({ quality: 95, mozjpeg: true }).toBuffer();
    contentType = 'image/jpeg';
  }
  const rotated = meta.orientation && meta.orientation >= 5;
  const width = rotated ? meta.height : meta.width;
  const height = rotated ? meta.width : meta.height;
  const derivatives = [];
  for (const w of widths) {
    if (w > width && w !== widths[0]) continue; // never upscale (the smallest is always produced)
    const target = Math.min(w, width);
    const base = sharp(original).rotate().resize({ width: target, withoutEnlargement: true });
    const [avif, webp] = await Promise.all([base.clone().avif({ quality: 55, effort: 4 }).toBuffer({ resolveWithObject: true }), base.clone().webp({ quality: 78 }).toBuffer({ resolveWithObject: true })]);
    derivatives.push({ variant: `w${w}.avif`, contentType: 'image/avif', body: avif.data, width: avif.info.width, height: avif.info.height });
    derivatives.push({ variant: `w${w}.webp`, contentType: 'image/webp', body: webp.data, width: webp.info.width, height: webp.info.height });
  }
  return { original, contentType, width, height, derivatives };
}

/** True when the image still carries EXIF/GPS (used by tests and audits). */
export async function hasExif(image: Buffer): Promise<boolean> {
  const meta = await sharp(image).metadata();
  return !!meta.exif;
}
