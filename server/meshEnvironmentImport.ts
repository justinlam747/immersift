import { inspectModel } from '../src/core/modelAsset';
import { MAX_ENVIRONMENT_MESH_BYTES, environmentSchema } from '../src/core/environment';
import { AppError, type FileStore } from './storage';

export async function importMeshEnvironment(store: FileStore, bytes: Buffer, filename: unknown) {
  if (typeof filename !== 'string' || !filename.toLowerCase().endsWith('.glb')) throw new AppError(400, 'MESH_FORMAT', 'Import a self-contained GLB environment exported in meters with Y up.');
  try { inspectModel(bytes, false, MAX_ENVIRONMENT_MESH_BYTES); }
  catch { throw new AppError(400, 'INVALID_MESH', 'Use a complete static GLB environment with embedded meshes and textures.'); }
  const asset = await store.asset(bytes, 'model/gltf-binary', 'environment-mesh');
  return environmentSchema.parse({ assetId: asset.id, meshAssetId: asset.id, format: 'glb', renderMode: 'mesh',
    name: filename.replace(/\.glb$/i, '').slice(0, 120) || 'Imported environment', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1,
    metricScale: 1, groundOffset: 0, provenance: { source: 'imported', filename: filename.slice(0, 255), model: 'glb', name: filename.slice(0, 120), prompt: '', quality: 'standard' } });
}
