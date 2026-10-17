import { Color, MeshStandardMaterial, SRGBColorSpace, TextureLoader, type SkinnedMesh, type Texture } from 'three';
import { assetUrl } from '../core/api';
import { NEUTRAL_CLAY_ROUGHNESS, skinColors, skinSettings, type HumanoidAppearance } from '../core/humanoidAppearance';

export function createHumanoidAppearance(meshes: SkinnedMesh[],
  loadTexture: (id: string) => Promise<Texture> = id => new TextureLoader().loadAsync(assetUrl(id)), preserveSource = false) {
  const materials = [...new Set(meshes.flatMap(mesh => Array.isArray(mesh.material) ? mesh.material : [mesh.material]))]
    .filter((material): material is MeshStandardMaterial => material instanceof MeshStandardMaterial)
    .map(material => ({ material, color: material.color.clone(), map: material.map, vertexColors: material.vertexColors, roughness: material.roughness, metalness: material.metalness }));
  let settings = skinSettings(), key = '', textureId: string | undefined, texture: Texture | undefined;
  let pending = Promise.resolve(), loading = false, error = '', revision = 0, disposed = false;
  function apply() {
    const colors = skinColors(settings);
    const neutral = settings.preset === 'mannequin' && !preserveSource;
    for (const entry of materials) {
      const accent = entry.material.name === 'M_Joints';
      const override = accent ? settings.accentColor : settings.bodyColor;
      entry.material.color.copy(preserveSource && settings.preset === 'mannequin' && !override ? entry.color : new Color(accent ? colors.accent : colors.body));
      entry.material.map = !accent && texture ? texture : neutral ? null : entry.map;
      entry.material.vertexColors = neutral ? false : entry.vertexColors;
      entry.material.roughness = neutral ? NEUTRAL_CLAY_ROUGHNESS : entry.roughness;
      entry.material.metalness = neutral ? 0 : entry.metalness;
      entry.material.needsUpdate = true;
    }
  }
  function update(value?: HumanoidAppearance) {
    if (disposed) return;
    const next = skinSettings(value), signature = JSON.stringify(next);
    if (signature === key) return;
    key = signature; settings = next;
    if (next.textureAssetId !== textureId) {
      const request = ++revision;
      texture?.dispose(); texture = undefined; textureId = next.textureAssetId; error = ''; loading = !!textureId;
      pending = textureId ? loadTexture(textureId).then(loaded => {
        if (disposed || request !== revision) { loaded.dispose(); return; }
        loaded.flipY = false; loaded.colorSpace = SRGBColorSpace; loaded.needsUpdate = true;
        texture = loaded; loading = false; apply();
      }, () => {
        if (disposed || request !== revision) return;
        loading = false; error = 'A humanoid texture could not load. Remove the texture and upload it again.';
      }) : Promise.resolve();
    }
    apply();
  }
  function assertReady() {
    if (error) throw new Error(error);
    if (disposed || loading) throw new Error('Wait for humanoid textures to load before capturing the scene.');
  }
  return {
    update, assertReady,
    async ready(value?: HumanoidAppearance) { update(value); await pending; assertReady(); },
    get loaded() { return !disposed && !loading && !error; },
    get error() { return error; },
    dispose() { disposed = true; revision++; texture?.dispose(); },
  };
}
