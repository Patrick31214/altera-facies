import { describe, expect, it } from 'vitest';
import { AFSCAN_MAX_BYTES, validateAfscan } from '../src/ios/afscan';
import { buildAfscan, zipEntries } from './afscan-fixture';

const codes = (bytes: Uint8Array) => validateAfscan(bytes).problems.map((p) => `${p.code}@${p.at}`);

describe('.afscan v1 validation (contracts.md §5)', () => {
  it('accepts a TrueDepth package and a 1–3 photo package', () => {
    expect(validateAfscan(buildAfscan())).toEqual({ ok: true, mode: 'truedepth', frames: 3, problems: [] });
    expect(validateAfscan(buildAfscan({ mode: 'photos', frames: 1 }))).toEqual({
      ok: true,
      mode: 'photos',
      frames: 1,
      problems: [],
    });
    expect(validateAfscan(buildAfscan({ manifest: (m) => delete m.expressionCheck })).ok).toBe(true);
  });

  it('refuses what is not a ZIP, too large, or without a manifest', () => {
    expect(codes(new Uint8Array([1, 2, 3]))).toEqual(['not_zip@end_of_central_directory']);
    expect(codes(new Uint8Array(AFSCAN_MAX_BYTES + 1))).toEqual(['too_large@package']);
    expect(
      codes(
        zipEntries([
          { name: 'frames/0000_color.jpg', data: new Uint8Array([0xff, 0xd8, 0xff]), deflate: false },
        ]),
      ),
    ).toEqual(['manifest_missing@manifest.json']);
    expect(
      codes(
        zipEntries([{ name: 'manifest.json', data: new Uint8Array(Buffer.from('{oops')), deflate: true }]),
      )[0],
    ).toBe('manifest_invalid@manifest.json');
  });

  it('refuses unknown formats and invalid manifests', () => {
    expect(codes(buildAfscan({ manifest: (m) => (m.version = 2) }))).toEqual([
      'format_unsupported@manifest.format',
    ]);
    expect(codes(buildAfscan({ manifest: (m) => (m.format = 'zip') }))).toEqual([
      'format_unsupported@manifest.format',
    ]);
    const bad = codes(
      buildAfscan({
        manifest: (m) => {
          m.mode = 'lidar';
          m.createdAt = 'yesterday';
          m.subjectRef = '';
          m.app = {};
          m.device = { model: 'x' };
          m.expressionCheck = { neutral: 'yes' };
        },
      }),
    );
    expect(bad).toEqual(
      expect.arrayContaining([
        'manifest_invalid@manifest.mode',
        'manifest_invalid@manifest.createdAt',
        'manifest_invalid@manifest.subjectRef',
        'manifest_invalid@manifest.app',
        'manifest_invalid@manifest.device',
        'manifest_invalid@manifest.expressionCheck',
      ]),
    );
    expect(codes(buildAfscan({ manifest: (m) => (m.frames = 'all') }))).toEqual([
      'manifest_invalid@manifest.frames',
    ]);
  });

  it('limits frames: 1–60 for TrueDepth, 1–3 photos', () => {
    expect(codes(buildAfscan({ frames: 0 }))).toEqual(['frames_count@manifest.frames']);
    expect(codes(buildAfscan({ mode: 'photos', frames: 4 }))).toEqual(['frames_count@manifest.frames']);
    expect(validateAfscan(buildAfscan({ frames: 60, depth: { width: 2, height: 2 } })).ok).toBe(true);
    expect(codes(buildAfscan({ frames: 61, depth: { width: 2, height: 2 } }))).toEqual([
      'frames_count@entries',
    ]);
  });

  it('checks every frame: order, files, compression, image format, mesh, blend shapes and depth size', () => {
    expect(
      codes(buildAfscan({ manifest: (m) => ((m.frames as Record<string, unknown>[])[1]!.index = 7) })),
    ).toEqual([
      'frame_invalid@manifest.frames[1]',
      expect.stringMatching(/^unexpected_entry@/),
      expect.stringMatching(/^unexpected_entry@/),
      expect.stringMatching(/^unexpected_entry@/),
    ]);
    expect(
      codes(buildAfscan({ manifest: (m) => ((m.frames as Record<string, unknown>[])[0]!.depth = null) })),
    ).toEqual(['frame_invalid@manifest.frames[0].depth', 'unexpected_entry@frames/0000_depth.bin']);
    expect(
      codes(
        buildAfscan({
          entries: (e) =>
            e.splice(
              e.findIndex((x) => x.name === 'frames/0001_face.json'),
              1,
            ),
        }),
      ),
    ).toEqual(['file_missing@frames/0001_face.json']);
    expect(
      codes(
        buildAfscan({
          entries: (e) => e.push({ name: 'frames/extra.txt', data: new Uint8Array([1]), deflate: false }),
        }),
      ),
    ).toEqual(['unexpected_entry@frames/extra.txt']);
    expect(
      codes(
        buildAfscan({
          entries: (e) => e.forEach((x) => x.name.endsWith('.jpg') && Object.assign(x, { deflate: true })),
        }),
      ),
    ).toContain('compression_method@frames/0000_color.jpg');
    expect(
      codes(
        buildAfscan({
          entries: (e) =>
            e.forEach((x) => x.name.endsWith('_face.json') && Object.assign(x, { deflate: false })),
        }),
      ),
    ).toContain('compression_method@frames/0000_face.json');
    expect(
      codes(
        buildAfscan({
          entries: (e) =>
            e.forEach(
              (x) =>
                x.name.endsWith('.jpg') &&
                Object.assign(x, { data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }),
            ),
        }),
      ),
    ).toContain('image_format@frames/0000_color.jpg');
    const face = codes(
      buildAfscan({
        frames: 1,
        face: (f) => {
          f.faceVertices = [[0, 0, 0]];
          f.blendShapes = { a: 1 };
          f.cameraTransform = [1];
          f.imageWidth = 0;
        },
      }),
    );
    expect(face).toEqual(
      expect.arrayContaining([
        'face_invalid@frames/0000_face.json:faceVertices',
        'face_invalid@frames/0000_face.json:blendShapes',
        'face_invalid@frames/0000_face.json:cameraTransform',
        'face_invalid@frames/0000_face.json:imageWidth',
      ]),
    );
    expect(codes(buildAfscan({ frames: 1, face: (f) => (f.depthWidth = 5) }))).toEqual([
      'depth_size@frames/0000_depth.bin',
    ]);
    expect(codes(buildAfscan({ frames: 1, face: (f) => delete f.depthHeight }))).toEqual([
      'face_invalid@frames/0000_face.json:depthWidth',
    ]);
  });

  it('refuses unsafe archives: path traversal, duplicates and corrupted data', () => {
    const ok = buildAfscan({ mode: 'photos', frames: 1 });
    expect(validateAfscan(ok).ok).toBe(true);
    expect(
      codes(
        buildAfscan({
          entries: (e) => e.push({ name: '../evil', data: new Uint8Array([1]), deflate: false }),
        }),
      )[0],
    ).toMatch(/^path_unsafe@/);
    expect(codes(buildAfscan({ entries: (e) => e.push({ ...e[1]! }) }))[0]).toMatch(/^duplicate_entry@/);
    // Flip a byte inside the stored JPEG: the CRC no longer matches.
    const corrupt = buildAfscan({ mode: 'photos', frames: 1 });
    const at = Buffer.from(corrupt).indexOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    corrupt[at + 5] = corrupt[at + 5]! ^ 0xff;
    expect(codes(corrupt)).toEqual(['crc_mismatch@frames/0000_color.jpg']);
  });
});
