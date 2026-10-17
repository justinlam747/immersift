import { LoadingManager, Mesh, Texture, type Object3D, type Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assetUrl } from '../core/api';
import { inspectModel, MAX_MODEL_BYTES } from '../core/modelAsset';
import { inspectCharacter } from '../core/characterAsset';

export const MODEL_CACHE_BYTES = 16 * 1024 * 1024;
const downloads = new Map<string, Promise<ArrayBuffer>>();
const cached = new Map<string, ArrayBuffer>();
let cachedBytes = 0;
async function modelBytes(id: string, character: boolean, maxBytes: number) {
  const key = `${character ? 'character' : 'prop'}:${maxBytes}:${id}`;
  const hit = cached.get(key);
  if (hit) { cached.delete(key); cached.set(key, hit); return hit; }
  let pending = downloads.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(assetUrl(id), { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error('The model asset could not be loaded.');
      const reader = response.body!.getReader(), chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read(); if (done) break;
          size += value.length; if (size > maxBytes) throw new Error('The model is too large.'); chunks.push(value);
        }
      } finally { await reader.cancel(); }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (character) inspectCharacter(bytes); else inspectModel(bytes, false, maxBytes);
      return bytes.buffer;
    })();
    downloads.set(key, pending);
    const remove = () => { if (downloads.get(key) === pending) downloads.delete(key); };
    void pending.then(bytes => {
      remove();
      // Share all in-flight loads, but retain at most two small ordinary models.
      // Large world meshes and large GLBs release their encoded copy after use.
      if (maxBytes > MAX_MODEL_BYTES || bytes.byteLength > MODEL_CACHE_BYTES) return;
      cached.set(key, bytes); cachedBytes += bytes.byteLength;
      while (cached.size > 2 || cachedBytes > MODEL_CACHE_BYTES) {
        const oldest = cached.keys().next().value!;
        cachedBytes -= cached.get(oldest)!.byteLength; cached.delete(oldest);
      }
    }, remove);
  }
  return pending;
}
export function disposeModel(root: Object3D) {
  const materials = new Set<Material>(), textures = new Set<Texture>();
  root.traverse(child => {
    if (!(child instanceof Mesh)) return;
    child.geometry.dispose();
    (Array.isArray(child.material) ? child.material : [child.material]).forEach(material => materials.add(material));
  });
  materials.forEach(material => {
    Object.values(material).forEach(value => { if (value instanceof Texture) textures.add(value); }); material.dispose();
  });
  textures.forEach(texture => { texture.dispose(); const data = texture.source.data; if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) data.close(); });
}
export async function loadModel(id: string, character = false, maxBytes = MAX_MODEL_BYTES) {
  const manager = new LoadingManager(); let failed = false;
  manager.onError = () => { failed = true; };
  const model = await new GLTFLoader(manager).parseAsync(await modelBytes(id, character, maxBytes), '');
  if (failed) { disposeModel(model.scene); throw new Error('A model texture could not be loaded.'); }
  return model.scene;
}
