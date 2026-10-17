import { inspectModel } from './modelAsset';
import { mapCharacterBones } from './characterRig';
import { BONES } from './project';

export function inspectCharacter(bytes: Uint8Array) {
  const model = inspectModel(bytes, true);
  const fail = () => { throw new Error('Invalid character: use a self-contained GLB with a Mixamo humanoid skeleton and skin weights.'); };
  if (!model.skins?.length || model.animations?.length) fail();
  const nodes = model.nodes as { name?: string; mesh?: number; skin?: number; children?: number[] }[];
  const reachable = new Set<number>(), parents = new Map<number, number>();
  function visit(index: number) { reachable.add(index); for (const child of nodes[index].children ?? []) { parents.set(child, index); visit(child); } }
  for (const index of model.scenes[model.scene ?? 0].nodes) visit(index);
  const joints = new Set<number>();
  for (const skin of model.skins) {
    if (!Array.isArray(skin.joints) || !skin.joints.length || skin.joints.length > 256 || new Set(skin.joints).size !== skin.joints.length) fail();
    for (const joint of skin.joints) { if (!Number.isInteger(joint) || !nodes[joint] || !reachable.has(joint)) fail(); joints.add(joint); }
    if (skin.inverseBindMatrices !== undefined) {
      const accessor = model.accessors[skin.inverseBindMatrices];
      if (!accessor || accessor.type !== 'MAT4' || accessor.componentType !== 5126 || accessor.count !== skin.joints.length) fail();
    }
  }
  const mapped = mapCharacterBones([...joints].map(index => ({ name: nodes[index].name ?? '', value: index })));
  for (const definition of BONES) if (definition.parent) {
    let parent = parents.get(mapped.get(definition.id)!);
    while (parent !== undefined && parent !== mapped.get(definition.parent)) parent = parents.get(parent);
    if (parent === undefined) fail();
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), binaryStart = 28 + data.getUint32(12, true);
  function component(accessor: any, vertex: number, slot: number) {
    const view = model.bufferViews[accessor.bufferView], width = accessor.componentType === 5121 ? 1 : accessor.componentType === 5123 ? 2 : 4;
    const offset = binaryStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + vertex * (view.byteStride ?? 4 * width) + slot * width;
    const value = width === 1 ? data.getUint8(offset) : width === 2 ? data.getUint16(offset, true) : data.getFloat32(offset, true);
    return accessor.normalized ? value / (width === 1 ? 255 : 65535) : value;
  }
  let skinned = 0;
  for (const node of nodes) if (node.skin !== undefined) {
    const skin = model.skins[node.skin], mesh = model.meshes[node.mesh!];
    if (!Number.isInteger(node.skin) || !skin || !mesh) fail();
    for (const primitive of mesh.primitives) {
      const count = model.accessors[primitive.attributes.POSITION].count;
      const indices = model.accessors[primitive.attributes.JOINTS_0], weights = model.accessors[primitive.attributes.WEIGHTS_0];
      if (!indices || !weights || indices.type !== 'VEC4' || weights.type !== 'VEC4' || indices.count !== count || weights.count !== count || ![5121, 5123].includes(indices.componentType) || indices.normalized || ![5121, 5123, 5126].includes(weights.componentType) || weights.componentType !== 5126 && !weights.normalized) fail();
      for (let vertex = 0; vertex < count; vertex++) {
        let total = 0;
        for (let slot = 0; slot < 4; slot++) {
          const joint = component(indices, vertex, slot), weight = component(weights, vertex, slot);
          if (joint >= skin.joints.length || !Number.isFinite(weight) || weight < 0 || weight > 1) fail();
          total += weight;
        }
        if (total < .001) fail();
      }
    }
    skinned++;
  }
  if (!skinned) fail();
  return model;
}
