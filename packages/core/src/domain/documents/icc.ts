/**
 * An sRGB ICC profile (version 2.1, display class), generated from the IEC 61966-2-1 definition:
 * the sRGB primaries adapted to the D50 profile connection space (Bradford), the D65 media white
 * and the sRGB transfer curve sampled at 1024 points. PDF/A needs it as the document's output
 * intent; generating it here avoids shipping a third-party profile file.
 */
const s15f16 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(Math.round(v * 65536));
  return b;
};

function xyzType(x: number, y: number, z: number): Buffer {
  return Buffer.concat([Buffer.from('XYZ '), Buffer.alloc(4), s15f16(x), s15f16(y), s15f16(z)]);
}

function textType(text: string): Buffer {
  return Buffer.concat([Buffer.from('text'), Buffer.alloc(4), Buffer.from(`${text}\0`, 'ascii')]);
}

function descType(text: string): Buffer {
  const ascii = Buffer.from(`${text}\0`, 'ascii');
  const count = Buffer.alloc(4);
  count.writeUInt32BE(ascii.length);
  // Unicode language code + count (0), ScriptCode code + count (0) and its 67-byte field.
  return Buffer.concat([Buffer.from('desc'), Buffer.alloc(4), count, ascii, Buffer.alloc(8), Buffer.alloc(3), Buffer.alloc(67)]);
}

function curveType(points: number): Buffer {
  const head = Buffer.concat([Buffer.from('curv'), Buffer.alloc(4), Buffer.alloc(4)]);
  head.writeUInt32BE(points, 8);
  const body = Buffer.alloc(points * 2);
  for (let i = 0; i < points; i++) {
    const v = i / (points - 1);
    const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    body.writeUInt16BE(Math.round(linear * 65535), i * 2);
  }
  return Buffer.concat([head, body]);
}

const pad4 = (b: Buffer) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);

let cached: Buffer | null = null;

export function srgbIccProfile(): Buffer {
  if (cached) return cached;
  const trc = curveType(1024);
  const tags: [string, Buffer][] = [
    ['desc', descType('sRGB IEC61966-2.1')],
    ['cprt', textType('No copyright, use freely')],
    ['wtpt', xyzType(0.9505, 1.0, 1.089)],
    ['rXYZ', xyzType(0.4360747, 0.2225045, 0.0139322)],
    ['gXYZ', xyzType(0.3850649, 0.7168786, 0.0971045)],
    ['bXYZ', xyzType(0.1430804, 0.0606169, 0.7141733)],
    ['rTRC', trc],
    ['gTRC', trc],
    ['bTRC', trc],
  ];
  const tableSize = 4 + tags.length * 12;
  let offset = 128 + tableSize;
  const table = Buffer.alloc(tableSize);
  table.writeUInt32BE(tags.length, 0);
  const data: Buffer[] = [];
  const placed = new Map<Buffer, number>();
  tags.forEach(([sig, body], i) => {
    let at = placed.get(body);
    if (at === undefined) {
      at = offset;
      placed.set(body, at);
      const padded = pad4(body);
      data.push(padded);
      offset += padded.length;
    }
    table.write(sig, 4 + i * 12, 'ascii');
    table.writeUInt32BE(at, 8 + i * 12);
    table.writeUInt32BE(body.length, 12 + i * 12);
  });
  const header = Buffer.alloc(128);
  header.writeUInt32BE(offset, 0);
  header.writeUInt32BE(0x02100000, 8);
  header.write('mntr', 12, 'ascii');
  header.write('RGB ', 16, 'ascii');
  header.write('XYZ ', 20, 'ascii');
  [2026, 1, 1, 0, 0, 0].forEach((v, i) => header.writeUInt16BE(v, 24 + i * 2));
  header.write('acsp', 36, 'ascii');
  header.writeUInt32BE(0, 64); // perceptual
  s15f16(0.9642).copy(header, 68);
  s15f16(1.0).copy(header, 72);
  s15f16(0.8249).copy(header, 76);
  cached = Buffer.concat([header, table, ...data]);
  return cached;
}
