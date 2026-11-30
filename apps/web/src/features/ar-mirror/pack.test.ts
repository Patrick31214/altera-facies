import { createHash } from 'node:crypto';
import { zipSync, type Zippable } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PackError, parseArPack, UV_LAYOUT, type Digest } from './pack';
import { encodePng } from './png';

const digest: Digest = (data) => Promise.resolve(createHash('sha256').update(data).digest('hex'));
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const texture = encodePng(8, 8, 4, new Uint8Array(8 * 8 * 4).fill(200));
const idsData = new Uint8Array(64).map((_, i) => (i < 16 ? 1 : i < 32 ? 2 : 0));
const ids = encodePng(8, 8, 1, idsData);

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    layerId: 'muscles',
    version: '2026.11.1',
    uvLayout: UV_LAYOUT,
    texture: 'texture.png',
    textureSHA256: sha(texture),
    licence: 'Licensed atlas — commercial use',
    structures: [
      {
        id: 'corrugator_left',
        label: { 'pt-BR': 'Corrugador esquerdo', en: 'Left corrugator', es: 'Corrugador izquierdo' },
        index: 1,
      },
      { id: 'procerus', label: { 'pt-BR': 'Prócero' }, index: 2 },
    ],
    idMap: 'ids.png',
    idMapSHA256: sha(ids),
    ...overrides,
  };
}

function zip(m: unknown, files: Zippable = { 'texture.png': texture, 'ids.png': ids }): Uint8Array {
  return zipSync({ 'pack.json': new TextEncoder().encode(JSON.stringify(m)), ...files });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof PackError ? e.code : 'other';
  }
}

describe('AR layer packs', () => {
  it('parses and verifies a muscles pack, decoding the id map exactly', async () => {
    const pack = await parseArPack(zip(manifest()), 'muscles', digest);
    expect(pack.layerId).toBe('muscles');
    expect(pack.version).toBe('2026.11.1');
    expect(pack.texturePng).toEqual(texture);
    expect(pack.idMap?.data).toEqual(idsData);
    expect(pack.structures.map((s) => s.id)).toEqual(['corrugator_left', 'procerus']);
    expect(pack.structures[1]!.label).toEqual({ 'pt-BR': 'Prócero' });
  });

  it('accepts a vessels pack without structures or id map', async () => {
    const m = manifest({
      layerId: 'arteries',
      structures: undefined,
      idMap: undefined,
      idMapSHA256: undefined,
    });
    const pack = await parseArPack(zip(m, { 'texture.png': texture }), 'arteries', digest);
    expect(pack.idMap).toBeNull();
    expect(pack.structures).toEqual([]);
  });

  it('refuses another UV layout', async () => {
    expect(await code(parseArPack(zip(manifest({ uvLayout: 'arkit_face_v1' })), 'muscles', digest))).toBe(
      'wrong_uv_layout',
    );
  });

  it('refuses files whose SHA-256 does not match', async () => {
    expect(await code(parseArPack(zip(manifest({ textureSHA256: sha(ids) })), 'muscles', digest))).toBe(
      'checksum_mismatch',
    );
    expect(await code(parseArPack(zip(manifest({ idMapSHA256: sha(texture) })), 'muscles', digest))).toBe(
      'checksum_mismatch',
    );
  });

  it('refuses a pack for another layer', async () => {
    expect(await code(parseArPack(zip(manifest()), 'nerves', digest))).toBe('wrong_layer');
  });

  it('requires structures and an id map for muscles', async () => {
    expect(await code(parseArPack(zip(manifest({ structures: [] })), 'muscles', digest))).toBe(
      'bad_manifest',
    );
    expect(await code(parseArPack(zip(manifest({ idMap: undefined })), 'muscles', digest))).toBe(
      'bad_manifest',
    );
  });

  it('validates the manifest strictly', async () => {
    const bad = [
      { licence: '' },
      { version: 3 },
      { texture: '../texture.png' },
      { textureSHA256: 'abc' },
      { layerId: 'teeth' },
      { structures: [{ id: 'a', label: { en: 'x' }, index: 1 }] },
      { structures: [{ id: 'a', label: { 'pt-BR': 'a' }, index: 0 }] },
      { structures: [{ id: 'a', label: { 'pt-BR': 'a' }, index: 256 }] },
      {
        structures: [
          { id: 'a', label: { 'pt-BR': 'a' }, index: 1 },
          { id: 'b', label: { 'pt-BR': 'b' }, index: 1 },
        ],
      },
    ];
    for (const o of bad)
      expect(await code(parseArPack(zip(manifest(o)), 'muscles', digest))).toBe('bad_manifest');
  });

  it('reports missing files, broken archives and a broken id map', async () => {
    expect(await code(parseArPack(zip(manifest(), { 'texture.png': texture }), 'muscles', digest))).toBe(
      'missing_file',
    );
    expect(await code(parseArPack(zipSync({ 'readme.txt': new Uint8Array([1]) }), 'muscles', digest))).toBe(
      'missing_file',
    );
    expect(await code(parseArPack(new Uint8Array([1, 2, 3, 4]), 'muscles', digest))).toBe('not_zip');
    const notPng = new Uint8Array([9, 9, 9, 9]);
    expect(
      await code(
        parseArPack(
          zip(manifest({ idMapSHA256: sha(notPng) }), { 'texture.png': texture, 'ids.png': notPng }),
          'muscles',
          digest,
        ),
      ),
    ).toBe('bad_id_map');
    const json = zipSync({ 'pack.json': new TextEncoder().encode('{not json') });
    expect(await code(parseArPack(json, 'muscles', digest))).toBe('bad_manifest');
  });
});
