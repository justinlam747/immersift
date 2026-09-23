import { Color, Float32BufferAttribute, MeshStandardMaterial, SRGBColorSpace, TextureLoader, type Bone, type SkinnedMesh, type Texture } from 'three';
import { assetUrl } from '../core/api';
import { skinColors, skinSettings, type HumanoidAppearance } from '../core/humanoidAppearance';

export function createHumanoidAppearance(meshes: SkinnedMesh[], resolveJoint: (bone: Bone) => string | undefined,
  loadTexture: (id: string) => Promise<Texture> = id => new TextureLoader().loadAsync(assetUrl(id))) {
  const materials = [...new Set(meshes.flatMap(mesh => Array.isArray(mesh.material) ? mesh.material : [mesh.material]))]
    .filter((material): material is MeshStandardMaterial => material instanceof MeshStandardMaterial)
    .map(material => ({ material, color: material.color.clone(), map: material.map, vertexColors: material.vertexColors }));
  const blueParts = new Set(['hips', 'thigh.L', 'thigh.R', 'arm.L', 'arm.R']);
  const entries = meshes.map(mesh => ({ mesh, original: mesh.geometry.getAttribute('color')?.array.slice() }));
  let settings = skinSettings(), key = '', textureId: string | undefined, texture: Texture | undefined;
  let pending = Promise.resolve(), loading = false, error = '', revision = 0, disposed = false;
  function apply() {
    const colors = skinColors(settings), hero = settings.preset === 'spider';
    for (const { mesh, original } of entries) {
      if (hero) {
        const skin = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
        let attribute = mesh.geometry.getAttribute('color');
        if (!attribute) { attribute = new Float32BufferAttribute(new Float32Array(skin.count * 3), 3); mesh.geometry.setAttribute('color', attribute); }
        const color = new Color(), body = new Color(colors.body), accent = new Color(colors.accent);
        for (let vertex = 0; vertex < skin.count; vertex++) {
          let blueWeight = 0;
          for (let slot = 0; slot < 4; slot++) if (blueParts.has(resolveJoint(mesh.skeleton.bones[skin.getComponent(vertex, slot)]) ?? '')) blueWeight += weights.getComponent(vertex, slot);
          color.copy(body).lerp(accent, Math.min(1, blueWeight)); attribute.setXYZ(vertex, color.r, color.g, color.b);
        }
        attribute.needsUpdate = true;
      } else if (original) { const attribute = mesh.geometry.getAttribute('color'); attribute.array.set(original); attribute.needsUpdate = true; }
      // Keep the owned attribute attached for reuse and eventual GPU disposal.
    }
    for (const entry of materials) {
      const accent = entry.material.name === 'M_Joints';
      const override = accent ? settings.accentColor : settings.bodyColor;
      entry.material.color.copy(hero ? new Color('white') : settings.preset === 'mannequin' && !override ? entry.color : new Color(accent ? colors.accent : colors.body));
      entry.material.map = !accent && texture ? texture : entry.map;
      entry.material.vertexColors = hero || entry.vertexColors;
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
