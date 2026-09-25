import { inspectModel } from '../src/core/modelAsset';
import { AppError } from './storage';

function readModel(bytes: Buffer, rigged = false) {
  try { return inspectModel(bytes, rigged); }
  catch (error) { throw new AppError(502, 'UNSUPPORTED_CHARACTER', (error as Error).message); }
}

function rewriteModel(bytes: Buffer, model: ReturnType<typeof inspectModel>): Buffer {
  const json = Buffer.from(JSON.stringify(model)), padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32); json.copy(padded);
  const header = Buffer.from(bytes.subarray(0, 20)), binary = bytes.subarray(20 + bytes.readUInt32LE(12));
  header.writeUInt32LE(20 + padded.length + binary.length, 8); header.writeUInt32LE(padded.length, 12);
  return Buffer.concat([header, padded, binary]);
}

// Tripo exports X-forward; Meshy's pose estimator requires glTF +Z-forward.
// Preserve all mesh/material data and existing node transforms under a new root.
export function prepareTripoCharacter(bytes: Buffer): Buffer {
  const model = readModel(bytes), scene = model.scenes[model.scene ?? 0];
  const root = model.nodes.length;
  model.nodes.push({ name: 'Meshy forward orientation', rotation: [0, -Math.SQRT1_2, 0, Math.SQRT1_2], children: scene.nodes });
  scene.nodes = [root];
  return rewriteModel(bytes, model);
}

// Meshy's rigged_character_glb can include a default clip with animation disabled.
// Keep bind transforms and skinning; motion comes from the editor's tracks.
export function prepareMeshyCharacter(bytes: Buffer): Buffer {
  const model = readModel(bytes, true);
  // Meshy's spine chain runs Spine02 -> Spine01 -> Spine (chest), which is
  // reversed relative to Mixamo's names. Rename nodes only, never reparent bones.
  const names = new Set(model.nodes.map((node: { name?: string }) => node.name));
  const meshySpine = names.has('Spine02') && names.has('Spine01') && names.has('Spine') && !names.has('Spine2');
  if (!model.animations?.length && !meshySpine) return bytes;
  if (meshySpine) for (const node of model.nodes) {
    if (node.name === 'Spine02') node.name = 'Spine';
    else if (node.name === 'Spine01') node.name = 'Spine1';
    else if (node.name === 'Spine') node.name = 'Spine2';
  }
  delete model.animations;
  return rewriteModel(bytes, model);
}
