import { BoxGeometry } from 'three';
import { panoramaPng } from './skybox';

export function modelFixture(textured = false, dimensions: [number, number, number] = [2, 4, 1]) {
  const geometry = new BoxGeometry(...dimensions), chunks: Buffer[] = [], bufferViews: object[] = [], accessors: object[] = [];
  let offset = 0;
  function append(bytes: Buffer) {
    const index = bufferViews.length; bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4); bytes.copy(padded); chunks.push(padded); offset += padded.length; return index;
  }
  for (const [name, type] of [['position', 'VEC3'], ['normal', 'VEC3'], ['uv', 'VEC2']]) {
    const attribute = geometry.getAttribute(name), array = attribute.array;
    accessors.push({ bufferView: append(Buffer.from(array.buffer, array.byteOffset, array.byteLength)), componentType: 5126, count: attribute.count, type, ...(name === 'position' ? { min: dimensions.map(value => -value / 2), max: dimensions.map(value => value / 2) } : {}) });
  }
  const indices = geometry.index!;
  accessors.push({ bufferView: append(Buffer.from(indices.array.buffer)), componentType: 5123, count: indices.count, type: 'SCALAR' });
  const image = textured ? append(panoramaPng(2, 2)) : undefined;
  const document = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, ...(textured ? { baseColorTexture: { index: 0 } } : {}) } }],
    ...(textured ? { textures: [{ source: 0 }], images: [{ bufferView: image, mimeType: 'image/png' }] } : {}),
    buffers: [{ byteLength: offset }], bufferViews, accessors };
  const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32); json.copy(padded);
  const header = Buffer.alloc(20); header.writeUInt32LE(0x46546c67); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + padded.length + offset, 8); header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8); binHeader.writeUInt32LE(offset); binHeader.writeUInt32LE(0x004e4942, 4); geometry.dispose();
  return Buffer.concat([header, padded, binHeader, ...chunks]);
}
