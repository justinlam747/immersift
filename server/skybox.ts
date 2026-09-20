import { spawn } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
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
      if (!ffmpeg) throw new Error('Image decoder is unavailable.');
      await new Promise<void>((resolve, reject) => {
        const process = spawn(ffmpeg!, ['-v', 'error', '-xerror', '-i', 'pipe:0', '-frames:v', '1', '-f', 'null', '-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        const timer = setTimeout(() => { process.kill(); reject(new Error('Image decoding timed out.')); }, 15000);
        process.on('error', error => { clearTimeout(timer); reject(error); });
        process.on('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('The panorama could not be decoded.')); });
        process.stdin.on('error', () => {}); process.stdin.end(bytes);
      });
    }
  } catch (error) { throw new AppError(400, 'INVALID_SKYBOX', error instanceof Error ? error.message : 'Invalid panorama.'); }
  return store.asset(bytes, metadata.mimeType, 'skybox', { width: metadata.width, height: metadata.height });
}
