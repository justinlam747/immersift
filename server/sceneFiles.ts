import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat, unlink } from 'node:fs/promises';
import { z } from 'zod';
import { parseProject, uid, validId, type Project } from '../src/core/project';
import { MAX_SCENE_FILE_BYTES, MAX_SCENE_JSON_BYTES, importedScene, portableScene, sceneAssetReferences, sceneFileName } from '../src/core/sceneFile';
import { AppError, FileStore } from './storage';

const magic = Buffer.from('IMMERSIFT\x01');
const id = z.string().refine(validId);
const assetSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/vnd.radiance', 'image/x-exr', 'image/exr', 'application/octet-stream', 'application/x-spz', 'application/x-ply', 'application/x-splat', 'model/gltf-binary', 'video/mp4']),
  role: z.enum(['reference', 'scene-video', 'guide', 'output', 'skybox', 'model', 'character', 'texture', 'environment', 'collider', 'environment-mesh']),
  size: z.number().int().min(1).max(MAX_SCENE_FILE_BYTES), createdAt: z.string().max(100),
  duration: z.number().finite().positive().optional(), width: z.number().int().positive().optional(), height: z.number().int().positive().optional(),
  firstFrameAssetId: id.optional(), lastFrameAssetId: id.optional(),
}).strict();
const manifestSchema = z.object({ format: z.literal('immersift-scene'), version: z.literal(1), project: z.unknown(), assets: z.array(assetSchema).max(2048) }).strict();
const invalid = () => new AppError(400, 'INVALID_SCENE_FILE', 'This scene package is invalid, incomplete, or damaged.');

export async function exportSceneFile(store: FileStore, input: Project) {
  const project = portableScene(input);
  const assets: z.infer<typeof assetSchema>[] = [];
  const references = new Map(sceneAssetReferences(project).map(ref => [ref.id, ref.role]));
  for (const [assetId, role] of references) {
    const asset = assetSchema.parse(await store.requireAsset(assetId, role));
    if (asset.id !== assetId) throw invalid();
    if ((await stat(store.file('assets', asset.id, 'bin'))).size !== asset.size) throw invalid();
    assets.push(asset);
    for (const frame of [asset.firstFrameAssetId, asset.lastFrameAssetId]) {
      if (!frame) continue;
      if (references.has(frame) && references.get(frame) !== 'reference') throw invalid();
      references.set(frame, 'reference');
    }
    if (references.size > 2048) throw new AppError(413, 'TOO_LARGE', 'This scene has too many assets to package.');
  }
  const manifest = Buffer.from(JSON.stringify({ format: 'immersift-scene', version: 1, project, assets }));
  const size = magic.length + 4 + manifest.length + assets.reduce((sum, asset) => sum + asset.size, 0);
  if (manifest.length > MAX_SCENE_JSON_BYTES || size > MAX_SCENE_FILE_BYTES) throw new AppError(413, 'TOO_LARGE', 'Scene packages must be 1 GB or smaller.');
  const file = store.file('tmp', uid(), 'immersift');
  const handle = await open(file, 'wx');
  try {
    const header = Buffer.alloc(magic.length + 4); magic.copy(header); header.writeUInt32LE(manifest.length, magic.length);
    await handle.writeFile(header); await handle.writeFile(manifest);
    for (const asset of assets) {
      const hash = createHash('sha256').update(asset.role);
      for await (const chunk of createReadStream(store.file('assets', asset.id, 'bin'))) { hash.update(chunk); await handle.writeFile(chunk); }
      if (hash.digest('hex') !== asset.id) throw invalid();
    }
  } catch (error) {
    await handle.close(); await unlink(file); throw error;
  }
  await handle.close();
  return { file, name: sceneFileName(project.name) };
}

export async function importSceneFile(store: FileStore, bytes: Buffer): Promise<Project> {
  if (bytes.length > MAX_SCENE_FILE_BYTES) throw new AppError(413, 'TOO_LARGE', 'Scene packages must be 1 GB or smaller.');
  if (bytes.length < magic.length + 4 || !bytes.subarray(0, magic.length).equals(magic)) throw invalid();
  const length = bytes.readUInt32LE(magic.length), start = magic.length + 4;
  if (!length || length > MAX_SCENE_JSON_BYTES || start + length > bytes.length) throw invalid();
  const manifest = manifestSchema.parse(JSON.parse(bytes.subarray(start, start + length).toString('utf8')));
  const project = importedScene(parseProject(JSON.stringify(manifest.project)));
  const assets = new Map(manifest.assets.map(asset => [asset.id, asset]));
  if (assets.size !== manifest.assets.length) throw invalid();
  // Check every byte and dependency before adding anything to the workspace.
  let offset = start + length;
  for (const asset of manifest.assets) {
    const end = offset + asset.size;
    if (end > bytes.length || createHash('sha256').update(asset.role).update(bytes.subarray(offset, end)).digest('hex') !== asset.id) throw invalid();
    for (const frame of [asset.firstFrameAssetId, asset.lastFrameAssetId]) if (frame && assets.get(frame)?.role !== 'reference') throw invalid();
    offset = end;
  }
  if (offset !== bytes.length) throw invalid();
  for (const ref of sceneAssetReferences(project)) if (assets.get(ref.id)?.role !== ref.role) throw invalid();
  offset = start + length;
  for (const asset of manifest.assets) {
    const restored = await store.asset(bytes.subarray(offset, offset + asset.size), asset.mimeType, asset.role,
      { duration: asset.duration, width: asset.width, height: asset.height });
    // Content-addressed assets retain their IDs, including frame-cache links.
    if (asset.firstFrameAssetId || asset.lastFrameAssetId) await store.put('assets', restored.id, { ...restored,
      firstFrameAssetId: asset.firstFrameAssetId, lastFrameAssetId: asset.lastFrameAssetId });
    offset += asset.size;
  }
  await store.put('projects', project.id, { project, updatedAt: new Date().toISOString() });
  return project;
}
