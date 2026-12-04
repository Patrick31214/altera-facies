/**
 * Photos from the phone before they travel: at most 2048 px on the longest side, re-encoded as
 * JPEG. Fast on mobile data, under the upload limit, and the re-encoding drops the file's
 * metadata (location, device), which the clinic does not need.
 */
export const MAX_SIDE = 2048;

/** The size that fits within `max` on the longest side, keeping the proportions (never larger). */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function preparePhoto(file: Blob, quality = 0.85): Promise<Blob> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const size = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', quality));
  } catch {
    // A format the browser cannot decode (the server checks and converts what it accepts).
    return file;
  } finally {
    bitmap?.close();
  }
}
