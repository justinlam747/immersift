import { decodeRasterImage } from './rasterImage';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { inspectSkybox } from '../src/core/skybox';
import { AppError, type FileStore } from './storage';

export async function saveSkybox(store: FileStore, bytes: Buffer) {
  let metadata: ReturnType<typeof inspectSkybox>;
  try {
    metadata = inspectSkybox(bytes);
    if (metadata.format === 'hdr' || metadata.format === 'exr') {
      const buffer = Uint8Array.from(bytes).buffer;
      const decoded = metadata.format === 'hdr' ? new HDRLoader().parse(buffer) : new EXRLoader().parse(buffer);
      if (!decoded || decoded.width !== metadata.width || decoded.height !== metadata.height) throw new Error('Invalid panorama pixels.');
    } else {
      await decodeRasterImage(bytes);
    }
  } catch (error) { throw new AppError(400, 'INVALID_SKYBOX', error instanceof Error ? error.message : 'Invalid panorama.'); }
  return store.asset(bytes, metadata.mimeType, 'skybox', { width: metadata.width, height: metadata.height });
}
