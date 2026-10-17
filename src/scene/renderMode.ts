import { Color, DoubleSide, MeshBasicMaterial, MeshStandardMaterial, type Material, type Mesh, type Scene } from 'three';
import { NEUTRAL_CLAY_COLOR, NEUTRAL_CLAY_ROUGHNESS } from '../core/humanoidAppearance';

export type RenderMode = 'solid' | 'wireframe' | 'rendered';

// Editor shading is scoped to a single draw. Captures, exports and other views
// keep the authored materials, including material arrays and skinned geometry.
export function createViewportShading() {
  const cache = new Map<Material, { solid?: Material; wireframe?: Material; dispose: () => void }>();
  const background = new Color('#e8e7e3');

  function release(source: Material) {
    const entry = cache.get(source);
    if (!entry) return;
    cache.delete(source);
    source.removeEventListener('dispose', entry.dispose);
    entry.solid?.dispose();
    entry.wireframe?.dispose();
  }

  function replacement(source: Material, mode: 'solid' | 'wireframe') {
    let entry = cache.get(source);
    if (!entry) {
      entry = { dispose: () => release(source) };
      cache.set(source, entry);
      source.addEventListener('dispose', entry.dispose);
    }
    let material = entry[mode];
    if (!material) {
      material = mode === 'solid'
        ? new MeshStandardMaterial({ color: NEUTRAL_CLAY_COLOR, roughness: NEUTRAL_CLAY_ROUGHNESS, metalness: 0, side: DoubleSide })
        : new MeshBasicMaterial({ color: '#444b52', wireframe: true, side: DoubleSide });
      // The existing joint shader only adds a tint from a geometry attribute;
      // retaining it keeps joint selection visible without retaining textures.
      if (source.customProgramCacheKey() === 'composition-part-highlight-v1') {
        material.onBeforeCompile = source.onBeforeCompile;
        material.customProgramCacheKey = source.customProgramCacheKey;
      }
      entry[mode] = material;
    }
    return material;
  }

  return {
    render(mode: RenderMode, scene: Scene, meshes: Iterable<Mesh>, draw: () => void) {
      if (mode === 'rendered') { draw(); return; }
      const materials = new Map<Mesh, Material | Material[]>();
      const previous = { background: scene.background, environment: scene.environment, overrideMaterial: scene.overrideMaterial };
      try {
        for (const mesh of meshes) {
          if (materials.has(mesh)) continue;
          const original = mesh.material;
          materials.set(mesh, original);
          mesh.material = Array.isArray(original) ? original.map(material => replacement(material, mode)) : replacement(original, mode);
        }
        scene.background = background;
        scene.environment = null;
        scene.overrideMaterial = null;
        draw();
      } finally {
        for (const [mesh, material] of materials) mesh.material = material;
        scene.background = previous.background;
        scene.environment = previous.environment;
        scene.overrideMaterial = previous.overrideMaterial;
      }
    },
    dispose() { for (const source of cache.keys()) release(source); },
  };
}
