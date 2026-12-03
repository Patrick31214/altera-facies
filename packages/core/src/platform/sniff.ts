/**
 * Content-type sniffing from magic bytes. The declared type is never trusted: a file is
 * accepted only when its real type is in the kind's allow-list.
 */
export type SniffedType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/heic'
  | 'image/heif'
  | 'image/avif'
  | 'image/gif'
  | 'application/pdf'
  | 'application/zip'
  | 'video/mp4'
  | 'video/quicktime'
  | 'video/webm'
  | 'audio/webm'
  | 'audio/ogg'
  | 'audio/wav'
  | 'audio/mp4'
  | 'audio/mpeg'
  | 'text/plain';

const startsWith = (b: Buffer, bytes: readonly number[], offset = 0) => bytes.every((v, i) => b[offset + i] === v);
const ascii = (b: Buffer, start: number, end: number) => b.subarray(start, end).toString('latin1');

export function sniffContentType(head: Buffer): SniffedType | null {
  if (head.length < 4) return null;
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(head, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    // Matroska/WebM: audio-only WebM is told apart by the absence of a video track marker.
    return head.includes(Buffer.from([0x86, 0x81, 0x01])) || head.includes(Buffer.from('V_VP')) ? 'video/webm' : 'audio/webm';
  }
  if (ascii(head, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(head, 0, 3) === 'ID3' || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    const compatible = ascii(head, 16, Math.min(head.length, 64));
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (brand === 'mif1' || brand === 'msf1') return compatible.includes('avif') ? 'image/avif' : 'image/heif';
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'dash', 'MSNV', 'M4V '].includes(brand)) return 'video/mp4';
  }
  if (isProbablyUtf8Text(head)) return 'text/plain';
  return null;
}

function isProbablyUtf8Text(b: Buffer): boolean {
  const sample = b.subarray(0, 512);
  for (const byte of sample) if (byte === 0 || (byte < 0x09 && byte !== 0x07)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, Math.max(0, sample.length - 4)));
    return true;
  } catch {
    return false;
  }
}

export const isImage = (t: string | null): boolean => !!t && t.startsWith('image/');
