import { describe, expect, it } from 'vitest';
import { AccessorReader, GlbError, parseGlb, readHeadGlb, type GlbErrorCode } from './glb';
import { bytesOf, buildGlb, glbFromParts, readFixture, tinyHeadGlb } from './test/helpers';

async function expectCode(promise: Promise<unknown>, code: GlbErrorCode) {
  await expect(promise).rejects.toSatisfy((e: unknown) => e instanceof GlbError && e.code === code);
}

function expectSyncCode(fn: () => unknown, code: GlbErrorCode) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(GlbError);
    expect((e as GlbError).code).toBe(code);
    return;
  }
  throw new Error('expected an error');
}

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

describe('readHeadGlb on the face engine fixture', () => {
  it('returns LOD0 in model topology with normals', async () => {
    const head = await readHeadGlb(readFixture());
    const { mesh } = head;
    expect(mesh.vertexCount).toBe(7238);
    expect(head.gltfToModel.length).toBe(7310);
    expect(mesh.triangles.length).toBe(14464 * 3);
    expect(mesh.present.every((p) => p === 1)).toBe(true);
    expect(head.lodCount).toBe(3);
    expect(head.screenCoverage).toEqual([0.5, 0.2, 0]);
    expect(head.sceneExtras.source).toBe('patient_photos');
    expect(head.sceneExtras.units).toBe('m');
    // Bounds match the accessor min/max written by the engine.
    let maxY = -Infinity;
    let minZ = Infinity;
    for (let v = 0; v < mesh.vertexCount; v++) {
      maxY = Math.max(maxY, mesh.positions[v * 3 + 1]!);
      minZ = Math.min(minZ, mesh.positions[v * 3 + 2]!);
    }
    expect(maxY).toBeCloseTo(0.11661748588085175, 6);
    expect(minZ).toBeCloseTo(-0.11477309465408325, 6);
    // Normals are unit length and point away from the head's centre (eye sockets aside).
    const c = [0, 0, 0];
    for (let v = 0; v < mesh.vertexCount; v++)
      for (let a = 0; a < 3; a++) c[a] = c[a]! + mesh.positions[v * 3 + a]! / mesh.vertexCount;
    let unit = 0;
    let outward = 0;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const n = Math.hypot(mesh.normals[v * 3]!, mesh.normals[v * 3 + 1]!, mesh.normals[v * 3 + 2]!);
      if (Math.abs(n - 1) < 1e-4) unit++;
      let d = 0;
      for (let a = 0; a < 3; a++) d += (mesh.positions[v * 3 + a]! - c[a]!) * mesh.normals[v * 3 + a]!;
      if (d > 0) outward++;
    }
    expect(unit).toBe(mesh.vertexCount);
    expect(outward / mesh.vertexCount).toBeGreaterThan(0.95);
  });

  it('accepts ArrayBuffer and other views of the same bytes', async () => {
    const bytes = readFixture();
    const copy = bytes.slice().buffer;
    const a = await readHeadGlb(copy);
    const b = await readHeadGlb(new DataView(copy));
    expect(a.mesh.vertexCount).toBe(b.mesh.vertexCount);
  });

  it('checks the expected topology size', async () => {
    await expectCode(readHeadGlb(readFixture(), { expectedVertexCount: 5023 }), 'bad_model_vertex');
    const wider = await readHeadGlb(readFixture(), { expectedVertexCount: 7300 });
    expect(wider.mesh.vertexCount).toBe(7300);
    expect(wider.mesh.present[7299]).toBe(0);
    expect(Number.isNaN(wider.mesh.positions[7299 * 3])).toBe(true);
  });
});

describe('readHeadGlb on generated files', () => {
  it('folds seam duplicates and reads compressed and raw views', async () => {
    for (const compress of [true, false]) {
      const head = await readHeadGlb(await tinyHeadGlb({ compress }));
      expect(head.mesh.vertexCount).toBe(4);
      expect([...head.mesh.triangles]).toEqual([0, 1, 2, 0, 2, 3]);
      expect([...head.gltfToModel]).toEqual([0, 1, 2, 0, 2, 3]);
      expect(head.lodCount).toBe(2);
      expect(head.screenCoverage).toEqual([0.5, 0]);
      expect(head.sceneExtras.fidelity).toBe('reference');
      expect(head.mesh.normals[2]).toBeCloseTo(1);
    }
  });

  it('reads integer model vertex indices and non-indexed primitives', async () => {
    const head = await readHeadGlb(
      await tinyHeadGlb({ compress: false, modelVertexType: 'ushort', indices: false }),
    );
    expect(head.mesh.vertexCount).toBe(4);
    expect(head.mesh.triangles.length).toBe(6);
  });

  it('falls back to defaults when optional metadata is absent', async () => {
    const head = await readHeadGlb(
      await tinyHeadGlb({
        json: (j) => {
          const nodes = j.nodes as Record<string, unknown>[];
          delete nodes[1]!.extensions;
          delete nodes[1]!.extras;
          delete (j.scenes as Record<string, unknown>[])[0]!.extras;
          delete j.scene;
          delete (j.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!.mode;
        },
      }),
    );
    expect(head.lodCount).toBe(1);
    expect(head.screenCoverage).toBeNull();
    expect(head.sceneExtras).toEqual({});
  });

  it('ignores a non-numeric screen coverage and accepts identity transforms', async () => {
    const head = await readHeadGlb(
      await tinyHeadGlb({
        json: (j) => {
          const node = (j.nodes as Record<string, unknown>[])[1]!;
          node.extras = { MSFT_screencoverage: ['a'] };
          node.matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
          node.translation = [0, 0, 0];
          node.rotation = [0, 0, 0, 1];
          node.scale = [1, 1, 1];
        },
      }),
    );
    expect(head.screenCoverage).toBeNull();
  });

  const variants: [string, GlbErrorCode, (j: Record<string, unknown>) => void][] = [
    [
      'an unsupported required extension',
      'unsupported_extension',
      (j) => (j.extensionsRequired = ['KHR_draco_mesh_compression']),
    ],
    [
      'no _MODEL_VERTEX',
      'missing_lod0',
      (j) =>
        delete (j.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0]!.primitives[0]!
          .attributes._MODEL_VERTEX,
    ],
    ['a missing node', 'missing_lod0', (j) => ((j.nodes as Record<string, unknown>[])[0]!.children = [9])],
    ['no scenes', 'missing_lod0', (j) => delete j.scenes],
    [
      'a node cycle without the head',
      'missing_lod0',
      (j) => (j.nodes = [{ children: [1] }, { children: [0] }]),
    ],
    [
      'a translation',
      'unsupported_transform',
      (j) => ((j.nodes as Record<string, unknown>[])[1]!.translation = [0, 1, 0]),
    ],
    [
      'a matrix',
      'unsupported_transform',
      (j) =>
        ((j.nodes as Record<string, unknown>[])[1]!.matrix = [
          2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        ]),
    ],
    [
      'a rotation',
      'unsupported_transform',
      (j) => ((j.nodes as Record<string, unknown>[])[1]!.rotation = [0, 1, 0, 0]),
    ],
    [
      'a scale',
      'unsupported_transform',
      (j) => ((j.nodes as Record<string, unknown>[])[1]!.scale = [1, 2, 1]),
    ],
    [
      'two primitives',
      'unsupported_primitive',
      (j) => {
        const mesh = (j.meshes as { primitives: unknown[] }[])[0]!;
        mesh.primitives.push(mesh.primitives[0]);
      },
    ],
    [
      'lines',
      'unsupported_primitive',
      (j) => ((j.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!.mode = 1),
    ],
    [
      'no POSITION',
      'bad_accessor',
      (j) =>
        delete (j.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0]!.primitives[0]!
          .attributes.POSITION,
    ],
    [
      'a VEC2 POSITION',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[0]!.type = 'VEC2'),
    ],
    [
      'a VEC3 _MODEL_VERTEX',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[1]!.type = 'VEC3'),
    ],
    [
      'float indices',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[2]!.componentType = 5126),
    ],
    ['VEC2 indices', 'bad_accessor', (j) => ((j.accessors as Record<string, unknown>[])[2]!.type = 'VEC2')],
    [
      'a short _MODEL_VERTEX',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[1]!.count = 5),
    ],
    [
      'a sparse accessor',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[0]!.sparse = {}),
    ],
    [
      'a normalised accessor',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[0]!.normalized = true),
    ],
    [
      'an accessor without view',
      'bad_accessor',
      (j) => delete (j.accessors as Record<string, unknown>[])[0]!.bufferView,
    ],
    [
      'an unknown component type',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[2]!.componentType = 5130),
    ],
    ['a negative count', 'bad_accessor', (j) => ((j.accessors as Record<string, unknown>[])[0]!.count = -1)],
    [
      'a missing buffer view',
      'bad_buffer_view',
      (j) => ((j.accessors as Record<string, unknown>[])[0]!.bufferView = 7),
    ],
    [
      'a too small stride',
      'bad_buffer_view',
      (j) => ((j.bufferViews as Record<string, unknown>[])[0]!.byteStride = 4),
    ],
    [
      'an accessor past its view',
      'bad_accessor',
      (j) => ((j.accessors as Record<string, unknown>[])[0]!.byteOffset = 12),
    ],
    [
      'a mismatched compressed length',
      'bad_buffer_view',
      (j) => ((j.bufferViews as Record<string, unknown>[])[0]!.byteLength = 60),
    ],
    [
      'a corrupt compressed stream',
      'bad_buffer_view',
      (j) => {
        const ext = (
          j.bufferViews as { extensions: { EXT_meshopt_compression: Record<string, unknown> } }[]
        )[0]!.extensions.EXT_meshopt_compression;
        ext.byteLength = 3;
      },
    ],
    [
      'an external buffer',
      'bad_buffer_view',
      (j) => ((j.buffers as Record<string, unknown>[])[0]!.uri = 'head.bin'),
    ],
    [
      'a view past the binary chunk',
      'bad_buffer_view',
      (j) => {
        const ext = (
          j.bufferViews as { extensions: { EXT_meshopt_compression: Record<string, unknown> } }[]
        )[0]!.extensions.EXT_meshopt_compression;
        ext.byteOffset = 100000;
      },
    ],
    [
      'a reference to the fallback buffer',
      'bad_buffer_view',
      (j) => {
        delete (j.bufferViews as Record<string, unknown>[])[0]!.extensions;
      },
    ],
  ];

  for (const [name, code, patch] of variants) {
    it(`rejects ${name}`, async () => {
      await expectCode(readHeadGlb(await tinyHeadGlb({ json: patch })), code);
    });
  }

  it('rejects invalid model vertex values', async () => {
    const make = async (values: number[]) =>
      buildGlb(
        {
          scenes: [{ nodes: [0] }],
          nodes: [{ mesh: 0 }],
          meshes: [{ primitives: [{ attributes: { POSITION: 0, _MODEL_VERTEX: 1 } }] }],
          accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
            { bufferView: 1, componentType: 5126, count: 3, type: 'SCALAR' },
          ],
        },
        [{ bytes: bytesOf(new Float32Array(9)) }, { bytes: bytesOf(Float32Array.from(values)) }],
      );
    await expectCode(readHeadGlb(await make([0, 0.5, 1])), 'bad_model_vertex');
    await expectCode(readHeadGlb(await make([0, -1, 1])), 'bad_model_vertex');
    // Index out of range of the triangle list is reported as an accessor problem.
    const badIndex = await buildGlb(
      {
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, _MODEL_VERTEX: 1 }, indices: 2 }] }],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 1, componentType: 5126, count: 3, type: 'SCALAR' },
          { bufferView: 2, componentType: 5121, count: 3, type: 'SCALAR' },
        ],
      },
      [
        { bytes: bytesOf(new Float32Array(9)) },
        { bytes: bytesOf(Float32Array.from([0, 1, 2])) },
        { bytes: Uint8Array.from([0, 1, 7]) },
      ],
    );
    await expectCode(readHeadGlb(badIndex), 'bad_accessor');
  });
});

describe('AccessorReader', () => {
  it('reads every component type, with strides and offsets', async () => {
    const data = new Uint8Array(16);
    const dv = new DataView(data.buffer);
    dv.setInt8(0, -3);
    dv.setUint8(1, 200);
    dv.setInt16(2, -300, true);
    dv.setUint16(4, 60000, true);
    dv.setUint32(8, 4000000000, true);
    dv.setFloat32(12, 1.5, true);
    const glb = await buildGlb(
      {
        accessors: [
          { bufferView: 0, componentType: 5120, count: 1, type: 'SCALAR' },
          { bufferView: 0, byteOffset: 1, componentType: 5121, count: 1, type: 'SCALAR' },
          { bufferView: 0, byteOffset: 2, componentType: 5122, count: 1, type: 'SCALAR' },
          { bufferView: 0, byteOffset: 4, componentType: 5123, count: 1, type: 'SCALAR' },
          { bufferView: 0, byteOffset: 8, componentType: 5125, count: 1, type: 'SCALAR' },
          { bufferView: 0, byteOffset: 12, componentType: 5126, count: 1, type: 'SCALAR' },
          { bufferView: 1, componentType: 5123, count: 2, type: 'VEC2' },
          { bufferView: 0, componentType: 5126, count: 0, type: 'VEC4' },
          { componentType: 5126, count: 0, type: 'MAT4', bufferView: 0 },
        ],
      },
      [{ bytes: data }, { bytes: bytesOf(Uint16Array.from([1, 2, 9, 9, 3, 4, 9, 9])), stride: 8 }],
    );
    const reader = new AccessorReader(parseGlb(glb));
    expect([...reader.read(0)]).toEqual([-3]);
    expect([...reader.read(1)]).toEqual([200]);
    expect([...reader.read(2)]).toEqual([-300]);
    expect([...reader.read(3)]).toEqual([60000]);
    expect([...reader.read(4)]).toEqual([4000000000]);
    expect([...reader.read(5)]).toEqual([1.5]);
    expect([...reader.read(6)]).toEqual([1, 2, 3, 4]);
    expect(reader.read(7).length).toBe(0);
    expectSyncCode(() => reader.read(8), 'bad_accessor');
    expectSyncCode(() => reader.read(42), 'bad_accessor');
    // Views are decoded once and cached.
    expect([...reader.read(6)]).toEqual([1, 2, 3, 4]);
  });

  it('refuses to read without a binary chunk or accessors', () => {
    const doc = parseGlb(
      glbFromParts(
        enc({
          asset: { version: '2.0' },
          bufferViews: [{ buffer: 0, byteLength: 4 }],
          accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'SCALAR' }],
        }),
        null,
      ),
    );
    expectSyncCode(() => new AccessorReader(doc).read(0), 'bad_buffer_view');
    const bare = parseGlb(glbFromParts(enc({ asset: { version: '2.0' } }), null));
    expectSyncCode(() => new AccessorReader(bare).read(0), 'bad_accessor');
    const noViews = parseGlb(
      glbFromParts(
        enc({
          asset: { version: '2.0' },
          accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'SCALAR' }],
        }),
        null,
      ),
    );
    expectSyncCode(() => new AccessorReader(noViews).read(0), 'bad_buffer_view');
  });
});

describe('parseGlb', () => {
  const valid = () => glbFromParts(enc({ asset: { version: '2.0' } }), new Uint8Array(4));

  it('splits the chunks and skips unknown ones', () => {
    const doc = parseGlb(
      glbFromParts(enc({ asset: { version: '2.0' } }), Uint8Array.from([1, 2, 3, 4]), [
        { type: 0x12345678, bytes: new Uint8Array(4) },
      ]),
    );
    expect(doc.json.asset.version).toBe('2.0');
    expect([...doc.bin!]).toEqual([1, 2, 3, 4]);
    expect(parseGlb(glbFromParts(enc({ asset: { version: '2.0' } }), null)).bin).toBeNull();
  });

  it('rejects malformed containers', () => {
    expectSyncCode(() => parseGlb(new Uint8Array(8)), 'not_glb');
    const badMagic = valid();
    badMagic[0] = 0;
    expectSyncCode(() => parseGlb(badMagic), 'not_glb');
    const v1 = valid();
    new DataView(v1.buffer).setUint32(4, 1, true);
    expectSyncCode(() => parseGlb(v1), 'unsupported_version');
    const long = valid();
    new DataView(long.buffer).setUint32(8, long.byteLength + 4, true);
    expectSyncCode(() => parseGlb(long), 'truncated');
    // A total length that cuts a chunk header.
    const cutHeader = valid();
    new DataView(cutHeader.buffer).setUint32(8, 16, true);
    expectSyncCode(() => parseGlb(cutHeader), 'truncated');
    const cutBody = valid();
    new DataView(cutBody.buffer).setUint32(12, 4096, true);
    expectSyncCode(() => parseGlb(cutBody), 'truncated');
    const binFirst = valid();
    new DataView(binFirst.buffer).setUint32(16, 0x004e4942, true);
    expectSyncCode(() => parseGlb(binFirst), 'bad_chunk');
    const twoBins = glbFromParts(enc({ asset: { version: '2.0' } }), new Uint8Array(4), [
      { type: 0x004e4942, bytes: new Uint8Array(4) },
    ]);
    expectSyncCode(() => parseGlb(twoBins), 'bad_chunk');
    const headerOnly = new Uint8Array(20);
    const hv = new DataView(headerOnly.buffer);
    hv.setUint32(0, 0x46546c67, true);
    hv.setUint32(4, 2, true);
    hv.setUint32(8, 12, true);
    expectSyncCode(() => parseGlb(headerOnly), 'bad_chunk');
  });

  it('rejects bad JSON', () => {
    expectSyncCode(() => parseGlb(glbFromParts(new TextEncoder().encode('{nope'), null)), 'bad_json');
    expectSyncCode(() => parseGlb(glbFromParts(Uint8Array.from([0xff, 0xfe, 0x7b, 0x7d]), null)), 'bad_json');
    expectSyncCode(() => parseGlb(glbFromParts(enc([1, 2]), null)), 'bad_json');
    expectSyncCode(() => parseGlb(glbFromParts(enc(null), null)), 'bad_json');
    expectSyncCode(
      () => parseGlb(glbFromParts(enc({ asset: { version: '1.0' } }), null)),
      'unsupported_version',
    );
    expectSyncCode(() => parseGlb(glbFromParts(enc({ asset: null }), null)), 'unsupported_version');
    expectSyncCode(() => parseGlb(glbFromParts(enc({}), null)), 'unsupported_version');
  });
});
