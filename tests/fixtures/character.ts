import { readFile } from 'node:fs/promises';
import { CHARACTER_BONES } from '../../src/core/characterRig';

// Reuse the repository's licensed humanoid geometry, with Mixamo bone names and
// distinct materials, to exercise imported rigs without paid provider calls.
export async function characterFixture(edit?: (document: any) => void) {
  const source = await readFile('public/models/humanoid.glb'), length = source.readUInt32LE(12);
  const document = JSON.parse(source.toString('utf8', 20, 20 + length));
  for (const node of document.nodes) {
    const match = Object.values(CHARACTER_BONES).find(([original]) => original === node.name);
    if (match) node.name = `mixamorig:${match[1]}`;
  }
  for (const material of document.materials) material.pbrMetallicRoughness.baseColorFactor = [.75, .025, .015, 1];
  edit?.(document);
  const json = Buffer.from(JSON.stringify(document)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32); json.copy(padded);
  const header = Buffer.from(source.subarray(0, 20)), binary = source.subarray(20 + length);
  header.writeUInt32LE(20 + padded.length + binary.length, 8); header.writeUInt32LE(padded.length, 12);
  return Buffer.concat([header, padded, binary]);
}
