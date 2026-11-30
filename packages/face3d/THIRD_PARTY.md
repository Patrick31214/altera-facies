# Third-party components used by `@af/face3d`

Every item below allows commercial use. Versions are the ones pinned in `package.json`.

## Runtime

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `meshoptimizer` (decoder) | 1.3.0 | MIT | Decodes `EXT_meshopt_compression` buffer views of the face engine's head files |

## Development and tests only

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `meshoptimizer` (encoder) | 1.3.0 | MIT | Builds compressed GLB files for the reader's tests |
| `vitest`, `@vitest/coverage-v8` | 5.1.2 | MIT | Unit tests and branch coverage |

## Algorithms (no code copied)

- Horn, B. K. P. (1987), "Closed-form solution of absolute orientation using unit quaternions" — rigid alignment.
- Möller, T. and Trumbore, B. (1997), ray–triangle intersection — BVH ray casts.
- Ericson, C. (2005), *Real-Time Collision Detection* §5.1.5 — closest point on a triangle.
- Ottosson, B. (2020), OKLab colour space — heat-map interpolation.

## Data

The test fixture `apps/web/e2e/fixtures/face3d/synthetic_head.glb` is produced by the face engine from its own
synthetic development model (no person, no third-party data).
