import {
  BackSide,
  Color,
  DoubleSide,
  FrontSide,
  MeshBasicMaterial,
  MeshStandardMaterial,
  ShaderMaterial,
  type Material,
} from 'three';
import { LAYER_COLORS, type LayerId } from '../model';

/**
 * Shared materials of the Studio. One instance per role (and per layer), created once per viewer and disposed with
 * it; layers update opacity in place instead of allocating new materials.
 */

/** Draw order from deep to superficial, so translucent layers composite in anatomical order. */
export const LAYER_RENDER_ORDER: Record<LayerId, number> = {
  bone: 1,
  muscles: 2,
  smas_ligaments: 3,
  arteries: 4,
  veins: 4,
  nerves: 4,
  fat: 5,
  risk_zones: 6,
  skin: 7,
  planned_points: 9,
};

export const WIREFRAME_ORDER = 8;
export const OUTLINE_ORDER = 8;

/** Opacity at or above which a layer is drawn opaque (depth-writing, no blending cost). */
export const OPAQUE_THRESHOLD = 0.995;

/** Applies an opacity (0–1) to a material, switching between the opaque and the blended paths. */
export function applyOpacity(material: Material, opacity: number) {
  const transparent = opacity < OPAQUE_THRESHOLD;
  if (material.transparent !== transparent) {
    material.transparent = transparent;
    material.needsUpdate = true;
  }
  material.opacity = opacity;
  // Translucent anatomy must not hide what lies behind it; the skin keeps writing depth so only its nearest
  // surface shows (no double blending of the far side of the face).
  material.depthWrite = !transparent || material.userData.keepDepthWrite === true;
}

export function createLayerMaterial(id: LayerId): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: new Color(LAYER_COLORS[id]),
    roughness: id === 'bone' ? 0.85 : id === 'arteries' || id === 'veins' ? 0.35 : 0.6,
    metalness: 0,
    side: DoubleSide,
  });
  material.name = `layer:${id}`;
  return material;
}

/** Translucent red with diagonal hatching in screen space (danger zones; readable without colour). */
export function createHatchMaterial(pixelRatio: number): ShaderMaterial {
  return new ShaderMaterial({
    name: 'layer:risk_zones',
    uniforms: {
      uColor: { value: new Color(LAYER_COLORS.risk_zones) },
      uOpacity: { value: 1 },
      uSpacing: { value: 9 * pixelRatio },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uSpacing;
      varying vec3 vNormal;
      void main() {
        float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / uSpacing));
        float light = 0.55 + 0.45 * abs(vNormal.z);
        float alpha = uOpacity * mix(0.22, 0.7, stripe);
        gl_FragColor = vec4(uColor * light, alpha);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
}

/** Skin used while a heat map is shown: per-vertex colours, no albedo (the map must read clearly). */
export function createHeatMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.75,
    metalness: 0,
    side: FrontSide,
  });
  material.name = 'skin:heat';
  return material;
}

/** "Malha do escaneamento": the scan's triangles as a light wireframe over the skin. */
export function createWireframeMaterial(): MeshBasicMaterial {
  const material = new MeshBasicMaterial({
    color: new Color('#C9C0EA'),
    wireframe: true,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  material.name = 'scan:wireframe';
  return material;
}

/** Planned points: small spheres coloured per instance (product colour). */
export function createPointMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    roughness: 0.35,
    metalness: 0,
    emissive: new Color('#1b1824'),
  });
  material.name = 'points';
  return material;
}

/** The halo around each point: a larger translucent sphere in the product colour. */
export function createHaloMaterial(): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false });
  material.name = 'points:halo';
  return material;
}

/** Selection outline (inverted hull): back faces pushed out along the normals. */
export function createOutlineMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    name: 'selection:outline',
    uniforms: { uColor: { value: new Color('#ECE9F3') }, uWidth: { value: 0.0007 } },
    vertexShader: /* glsl */ `
      uniform float uWidth;
      void main() {
        vec3 p = position + normalize(normal) * uWidth;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 0.95);
        #include <colorspace_fragment>
      }
    `,
    side: BackSide,
    transparent: true,
    depthWrite: false,
  });
}
