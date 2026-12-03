# Third-party components used by the web 3D features (`apps/web/src/features/face3d`)

Every item below allows commercial use. Versions are the ones pinned in `apps/web/package.json`.

## Runtime (shipped to users, loaded lazily with the 3D engine)

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `three` (core and `examples/jsm/loaders/GLTFLoader`) | 0.187.0 | MIT | WebGL 2 rendering, glTF 2.0 loading (built-in `EXT_texture_webp`), ray casting against anatomy layers |
| `meshoptimizer` (decoder) | 1.3.0 | MIT | `EXT_meshopt_compression` decoding for GLTFLoader (also used by `@af/face3d`) |
| `@af/face3d` | workspace | internal | Model topology, BVH picking and occlusion, anchors, heat-map colours, volume simulation |

## Development and tests only

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `@types/three` | 0.187.0 | MIT | TypeScript types for three.js |

## Models, data and assets

- No third-party 3D model, texture, dataset or font is bundled here.
- Anatomy layers come only from a licensed anatomy pack installed on the face engine (see
  `services/face-engine/THIRD_PARTY.md`); while none is installed the layers show "Em breve" and nothing is
  synthesised in their place.
- The development preview (`/dev/estudio`, 404 in production) uses `apps/web/e2e/fixtures/face3d/synthetic_head.glb`,
  produced by the face engine from its own synthetic development model (no person).
- The `MSFT_lod` support is our own GLTFLoader plugin (`viewer/loaders.ts`), written from the Khronos extension
  specification; no third-party code.
