// Generated models are self-contained GLB 2 files. Never resolve provider URLs
// or external image/buffer paths from a model inside the application.
export const MAX_MODEL_BYTES = 50_000_000;
export function inspectModel(bytes: Uint8Array, rigged = false, maxBytes = MAX_MODEL_BYTES) {
  const invalid = () => { throw new Error('Invalid model: expected a complete, self-contained GLB 2 mesh.'); };
  if (bytes.length < 28 || bytes.length > maxBytes) return invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) return invalid();
  let offset = 12, document: any, binaryLength = 0, binaryStart = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return invalid();
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    if (length % 4 || offset + 8 + length > bytes.length) return invalid();
    if (offset === 12) {
      if (type !== 0x4e4f534a) return invalid();
      try { document = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + length))); } catch { return invalid(); }
    } else if (type === 0x004e4942 && !binaryLength) { binaryLength = length; binaryStart = offset + 8; }
    else return invalid();
    offset += 8 + length;
  }
  if (document?.asset?.version !== '2.0' || !document.meshes?.length || !document.scenes?.length || !binaryLength) return invalid();
  // URI-bearing extensions are rejected too, rather than trusted implicitly.
  const external = (value: any): boolean => !!value && typeof value === 'object' && Object.entries(value).some(([key, item]) => key === 'uri' || external(item));
  if (external(document) || !rigged && (document.skins?.length || document.animations?.length) || document.buffers?.length !== 1) return invalid();
  const length = document.buffers[0].byteLength;
  if (!Number.isInteger(length) || length < 1 || length > binaryLength || binaryLength - length > 3) return invalid();
  for (const buffer of document.bufferViews ?? []) {
    if (buffer.buffer !== 0 || !Number.isInteger(buffer.byteLength) || buffer.byteLength < 1 || !Number.isInteger(buffer.byteOffset ?? 0) || (buffer.byteOffset ?? 0) < 0 || (buffer.byteOffset ?? 0) + buffer.byteLength > length) return invalid();
  }
  const index = (value: unknown, array: any[]) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < array.length;
  const nodes = document.nodes ?? [], meshes = document.meshes, views = document.bufferViews ?? [], accessors = document.accessors ?? [];
  for (const accessor of accessors) {
    const components = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, ...(rigged ? { MAT4: 16 } : {}) } as Record<string, number>)[accessor.type];
    const width = ({ 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 } as Record<number, number>)[accessor.componentType];
    if (!components || !width || accessor.sparse || !index(accessor.bufferView, views) || !Number.isInteger(accessor.count) || accessor.count < 1) return invalid();
    const buffer = views[accessor.bufferView], start = accessor.byteOffset ?? 0, stride = buffer.byteStride ?? components * width;
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(stride) || stride < components * width || start + (accessor.count - 1) * stride + components * width > buffer.byteLength) return invalid();
  }
  for (const mesh of meshes) {
    if (!Array.isArray(mesh.primitives) || !mesh.primitives.length) return invalid();
    for (const primitive of mesh.primitives) {
      if ((primitive.mode ?? 4) !== 4 || !index(primitive.attributes?.POSITION, accessors)) return invalid();
      const position = accessors[primitive.attributes.POSITION];
      if (position.type !== 'VEC3' || position.componentType !== 5126) return invalid();
      if (primitive.indices !== undefined && (!index(primitive.indices, accessors) || accessors[primitive.indices].type !== 'SCALAR' || ![5121, 5123, 5125].includes(accessors[primitive.indices].componentType))) return invalid();
      const indices = primitive.indices !== undefined ? accessors[primitive.indices] : undefined;
      if ((indices?.count ?? position.count) % 3) return invalid();
      if (indices) {
        const buffer = views[indices.bufferView], width = indices.componentType === 5121 ? 1 : indices.componentType === 5123 ? 2 : 4;
        const start = binaryStart + (buffer.byteOffset ?? 0) + (indices.byteOffset ?? 0), stride = buffer.byteStride ?? width;
        for (let i = 0; i < indices.count; i++) {
          const offset = start + i * stride, value = width === 1 ? view.getUint8(offset) : width === 2 ? view.getUint16(offset, true) : view.getUint32(offset, true);
          if (value >= position.count) return invalid();
        }
      }
      for (const value of Object.values(primitive.attributes)) if (!index(value, accessors)) return invalid();
    }
  }
  const sceneIndex = document.scene ?? 0;
  if (!index(sceneIndex, document.scenes)) return invalid();
  const seen = new Set<number>(); let reachable = 0;
  function visit(value: number) {
    if (!index(value, nodes) || seen.has(value) || seen.size > 4096) return invalid();
    seen.add(value); const node = nodes[value];
    for (const [key, count] of [['translation', 3], ['rotation', 4], ['scale', 3], ['matrix', 16]] as const) {
      if (node[key] !== undefined && (!Array.isArray(node[key]) || node[key].length !== count || !node[key].every(Number.isFinite))) return invalid();
    }
    if (node.mesh !== undefined) { if (!index(node.mesh, meshes)) return invalid(); reachable++; }
    for (const child of node.children ?? []) visit(child);
  }
  for (const node of document.scenes[sceneIndex].nodes ?? []) visit(node);
  if (!reachable) return invalid();
  return document;
}
