import { MeshoptDecoder } from 'meshoptimizer/decoder';
import { Group, type Object3D } from 'three';
import {
  GLTFLoader,
  type GLTF,
  type GLTFLoaderPlugin,
  type GLTFParser,
} from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * glTF loading for the Studio: three's GLTFLoader with the official meshoptimizer decoder
 * (EXT_meshopt_compression), its built-in EXT_texture_webp support, and a plugin for MSFT_lod.
 */

/** userData of the group that holds the levels of a MSFT_lod node. */
export interface LodGroupData {
  readonly msftLod: true;
  /** Minimum screen coverage of each level (MSFT_screencoverage), or null. */
  readonly screenCoverage: readonly number[] | null;
}

/**
 * MSFT_lod: the node carrying the extension is LOD0 and `ids` lists the lighter levels (nodes that are not in
 * the scene). After the scene is built, every such node is replaced by a group whose children are the levels in
 * order; the viewer shows one of them according to the projected size.
 */
export class MsftLodPlugin implements GLTFLoaderPlugin {
  readonly name = 'MSFT_lod';
  constructor(private readonly parser: GLTFParser) {}

  async afterRoot(result: GLTF): Promise<void> {
    const json = this.parser.json as {
      nodes?: {
        extensions?: { MSFT_lod?: { ids?: number[] } };
        extras?: { MSFT_screencoverage?: unknown };
      }[];
    };
    const targets: { object: Object3D; ids: number[]; coverage: readonly number[] | null }[] = [];
    result.scene.traverse((object) => {
      const index = this.parser.associations.get(object)?.nodes;
      if (index === undefined) return;
      const def = json.nodes?.[index];
      const ids = def?.extensions?.MSFT_lod?.ids;
      if (!ids || ids.length === 0) return;
      const raw = def.extras?.MSFT_screencoverage;
      const coverage = Array.isArray(raw) && raw.every((v) => typeof v === 'number') ? raw : null;
      targets.push({ object, ids, coverage });
    });
    for (const target of targets) {
      const levels = await Promise.all(
        target.ids.map((id): Promise<Object3D> => this.parser.getDependency('node', id)),
      );
      const group = new Group();
      group.name = `${target.object.name}_lod`;
      const data: LodGroupData = { msftLod: true, screenCoverage: target.coverage };
      Object.assign(group.userData, data);
      const parent = target.object.parent;
      parent?.add(group);
      parent?.remove(target.object);
      group.add(target.object);
      for (const level of levels) group.add(level);
    }
  }
}

let loader: GLTFLoader | null = null;

/** One shared loader (the decoder is initialised once). */
export function gltfLoader(): GLTFLoader {
  if (!loader) {
    loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.register((parser) => new MsftLodPlugin(parser));
  }
  return loader;
}

export async function parseGltf(data: ArrayBuffer): Promise<GLTF> {
  await MeshoptDecoder.ready;
  return gltfLoader().parseAsync(data, '');
}

/** Fetches a binary file (signed URLs are short-lived: no caching beyond the browser's own). */
export async function fetchBinary(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal, credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url, location.href).pathname}`);
  return response.arrayBuffer();
}

export async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url, location.href).pathname}`);
  return response.json() as Promise<unknown>;
}
